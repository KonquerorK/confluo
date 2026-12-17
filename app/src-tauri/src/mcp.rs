//! Client MCP (Model Context Protocol) : serveurs locaux stdio (JSON-RPC 2.0
//! délimité par des sauts de ligne) et serveurs HTTP « streamable » (POST
//! JSON-RPC, réponse JSON ou SSE). Les serveurs configurés sont importables au
//! format `claude_desktop_config.json` (`mcpServers`). Leurs outils sont
//! exposés à l'agent du mode Code sous le nom `mcp__<serveur>__<outil>`.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdin, ChildStdout, Command};
use tokio::sync::oneshot;

use crate::error::{CmdError, CmdResult};

const INIT_TIMEOUT: Duration = Duration::from_secs(30);
const CALL_TIMEOUT: Duration = Duration::from_secs(180);
const MAX_RESULT_CHARS: usize = 64 * 1024;
const PROTOCOL_VERSION: &str = "2025-03-26";

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum McpKind {
    Stdio,
    Http,
}

/// Configuration d'un serveur MCP (forme stockée et envoyée par l'UI).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerConfig {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: McpKind,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolInfo {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

/// Serveur vu par l'UI : configuration + état de connexion + outils.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerView {
    #[serde(flatten)]
    pub config: McpServerConfig,
    pub connected: bool,
    pub error: Option<String>,
    pub tools: Vec<McpToolInfo>,
}

/// Outil MCP prêt pour l'agent (nom préfixé unique, serveur et outil d'origine).
#[derive(Debug, Clone)]
pub struct McpAgentTool {
    pub prefixed: String,
    pub server: String,
    pub tool: String,
    pub description: String,
    pub schema: Value,
}

// ---------- Noms et validation ----------

fn sanitize(s: &str) -> String {
    s.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn fnv8(s: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.as_bytes() {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{:08x}", (h >> 32) as u32)
}

/// Nom d'outil pour le modèle : `mcp__<serveur>__<outil>`, ≤ 64 caractères
/// (limite OpenAI) et uniquement `[A-Za-z0-9_-]`.
pub fn prefixed_name(server: &str, tool: &str) -> String {
    let raw = format!("mcp__{}__{}", sanitize(server), sanitize(tool));
    if raw.len() <= 64 {
        return raw;
    }
    let hash = fnv8(&raw);
    let keep = 64 - hash.len() - 2;
    let mut cut = keep.min(raw.len());
    while cut > 0 && !raw.is_char_boundary(cut) {
        cut -= 1;
    }
    format!("{}__{hash}", &raw[..cut])
}

pub fn valid_server_name(name: &str) -> bool {
    let n = name.trim();
    !n.is_empty()
        && n.len() <= 32
        && n.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Valide une configuration avant enregistrement (messages lisibles).
pub fn validate_config(cfg: &McpServerConfig) -> Result<(), String> {
    if !valid_server_name(&cfg.name) {
        return Err(
            "nom de serveur invalide (1 à 32 caractères : lettres, chiffres, - et _)".into(),
        );
    }
    match cfg.kind {
        McpKind::Stdio => {
            let cmd = cfg.command.as_deref().unwrap_or("").trim();
            if cmd.is_empty() {
                return Err("commande manquante pour un serveur stdio".into());
            }
            if cmd.len() > 1024 || cmd.contains('\n') || cmd.contains('\0') {
                return Err("commande invalide".into());
            }
            if cfg.args.len() > 64 || cfg.args.iter().any(|a| a.len() > 4096 || a.contains('\0')) {
                return Err("arguments invalides".into());
            }
            if cfg.env.iter().any(|(k, v)| {
                k.is_empty() || k.contains('=') || k.contains('\0') || v.contains('\0')
            }) {
                return Err("variables d'environnement invalides".into());
            }
        }
        McpKind::Http => {
            let url = cfg.url.as_deref().unwrap_or("").trim();
            if !(url.starts_with("http://") || url.starts_with("https://")) || url.len() > 2048 {
                return Err("URL invalide (http:// ou https:// attendu)".into());
            }
            if url.chars().any(|c| c.is_whitespace() || c.is_control()) {
                return Err("URL invalide".into());
            }
            if cfg.headers.iter().any(|(k, v)| {
                k.is_empty()
                    || k.chars()
                        .any(|c| c.is_control() || c == ':' || c.is_whitespace())
                    || v.chars().any(|c| c == '\r' || c == '\n' || c == '\0')
            }) {
                return Err("en-têtes HTTP invalides".into());
            }
        }
    }
    Ok(())
}

// ---------- Import du format claude_desktop_config.json ----------

/// Convertit `{"mcpServers": {"nom": {"command"| "url" ...}}}` en configurations.
pub fn parse_claude_config(text: &str) -> Result<Vec<McpServerConfig>, String> {
    let v: Value = serde_json::from_str(text).map_err(|e| format!("JSON illisible : {e}"))?;
    let servers = v
        .get("mcpServers")
        .and_then(Value::as_object)
        .ok_or("clé « mcpServers » absente (format claude_desktop_config.json attendu)")?;
    let mut out = Vec::new();
    for (raw_name, entry) in servers {
        let cleaned = sanitize(raw_name);
        let name: String = cleaned
            .trim_matches('_')
            .chars()
            .take(32)
            .collect::<String>()
            .trim_end_matches('_')
            .to_string();
        if !valid_server_name(&name) {
            continue;
        }
        let Some(obj) = entry.as_object() else {
            continue;
        };
        let command = obj.get("command").and_then(Value::as_str);
        let url = obj.get("url").and_then(Value::as_str);
        let args = obj
            .get("args")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        let env = string_map(obj.get("env"));
        let headers = string_map(obj.get("headers"));
        let enabled = !obj
            .get("disabled")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let cfg = if let Some(cmd) = command.filter(|c| !c.trim().is_empty()) {
            McpServerConfig {
                name,
                kind: McpKind::Stdio,
                command: Some(cmd.trim().to_string()),
                args,
                env,
                url: None,
                headers: BTreeMap::new(),
                enabled,
            }
        } else if let Some(u) = url.filter(|u| !u.trim().is_empty()) {
            McpServerConfig {
                name,
                kind: McpKind::Http,
                command: None,
                args: Vec::new(),
                env: BTreeMap::new(),
                url: Some(u.trim().to_string()),
                headers,
                enabled,
            }
        } else {
            continue;
        };
        if validate_config(&cfg).is_ok() {
            out.push(cfg);
        }
    }
    if out.is_empty() {
        return Err("aucun serveur exploitable dans mcpServers (command ou url attendu)".into());
    }
    Ok(out)
}

fn string_map(v: Option<&Value>) -> BTreeMap<String, String> {
    v.and_then(Value::as_object)
        .map(|m| {
            m.iter()
                .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                .collect()
        })
        .unwrap_or_default()
}

// ---------- Analyse des résultats ----------

pub fn parse_tools_result(v: &Value) -> Vec<McpToolInfo> {
    v.get("tools")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|t| {
            let name = t.get("name")?.as_str()?.trim();
            if name.is_empty() {
                return None;
            }
            let schema = t
                .get("inputSchema")
                .filter(|s| s.is_object())
                .cloned()
                .unwrap_or_else(|| json!({"type": "object", "properties": {}}));
            Some(McpToolInfo {
                name: name.to_string(),
                description: t
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                input_schema: schema,
            })
        })
        .collect()
}

fn clip(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max).collect();
    out.push_str("\n… (tronqué)");
    out
}

/// Texte d'un résultat `tools/call` MCP et drapeau d'erreur.
pub fn parse_call_result(v: &Value) -> (String, bool) {
    let is_error = v.get("isError").and_then(Value::as_bool).unwrap_or(false);
    let mut parts: Vec<String> = Vec::new();
    for item in v
        .get("content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        match item.get("type").and_then(Value::as_str) {
            Some("text") => parts.push(
                item.get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
            ),
            Some("image") => parts.push(format!(
                "[image {}]",
                item.get("mimeType").and_then(Value::as_str).unwrap_or("")
            )),
            Some("resource") => {
                let res = item.get("resource").cloned().unwrap_or(Value::Null);
                if let Some(text) = res.get("text").and_then(Value::as_str) {
                    parts.push(text.to_string());
                } else if let Some(uri) = res.get("uri").and_then(Value::as_str) {
                    parts.push(format!("[ressource {uri}]"));
                }
            }
            Some(other) => parts.push(format!("[{other}]")),
            None => {}
        }
    }
    if parts.is_empty() {
        if let Some(sc) = v.get("structuredContent").filter(|s| !s.is_null()) {
            parts.push(sc.to_string());
        }
    }
    let text = parts.join("\n");
    let text = if text.trim().is_empty() {
        "(résultat vide)".to_string()
    } else {
        clip(&text, MAX_RESULT_CHARS)
    };
    (text, is_error)
}

// ---------- Transport stdio ----------

struct StdioClient {
    stdin: tokio::sync::Mutex<ChildStdin>,
    pending: Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>,
    next_id: AtomicU64,
    child: Mutex<Option<tokio::process::Child>>,
}

impl StdioClient {
    async fn send_line(&self, msg: &Value) -> Result<(), String> {
        let mut line = msg.to_string();
        line.push('\n');
        let mut stdin = self.stdin.lock().await;
        stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|e| format!("écriture vers le serveur MCP impossible : {e}"))?;
        stdin
            .flush()
            .await
            .map_err(|e| format!("écriture vers le serveur MCP impossible : {e}"))
    }

    async fn request(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        if let Ok(mut p) = self.pending.lock() {
            p.insert(id, tx);
        }
        let msg = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        if let Err(e) = self.send_line(&msg).await {
            if let Ok(mut p) = self.pending.lock() {
                p.remove(&id);
            }
            return Err(e);
        }
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("serveur MCP arrêté".into()),
            Err(_) => {
                if let Ok(mut p) = self.pending.lock() {
                    p.remove(&id);
                }
                Err(format!("délai dépassé ({method})"))
            }
        }
    }

    async fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        let msg = json!({"jsonrpc": "2.0", "method": method, "params": params});
        self.send_line(&msg).await
    }

    fn close(&self) {
        if let Ok(mut c) = self.child.lock()
            && let Some(mut child) = c.take()
        {
            let _ = child.start_kill();
        }
        if let Ok(mut p) = self.pending.lock() {
            for (_, tx) in p.drain() {
                let _ = tx.send(Err("serveur MCP arrêté".into()));
            }
        }
    }
}

fn spawn_command(cfg: &McpServerConfig) -> Result<Command, String> {
    let command = cfg.command.as_deref().unwrap_or("").trim();
    let mut cmd = Command::new(command);
    cmd.args(&cfg.args);
    for (k, v) in &cfg.env {
        cmd.env(k, v);
    }
    pipe(&mut cmd);
    Ok(cmd)
}

fn pipe(cmd: &mut Command) {
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
}

async fn spawn_reader(weak: Weak<StdioClient>, stdout: ChildStdout) {
    let mut lines = BufReader::new(stdout).lines();
    loop {
        match lines.next_line().await {
            Ok(Some(line)) => {
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                let Ok(v) = serde_json::from_str::<Value>(line) else {
                    tracing::debug!(line = %clip(line, 200), "message MCP non JSON ignoré");
                    continue;
                };
                let id = v
                    .get("id")
                    .and_then(|i| i.as_u64().or_else(|| i.as_str()?.parse().ok()));
                let Some(id) = id else { continue };
                let Some(client) = weak.upgrade() else { break };
                let tx = client.pending.lock().ok().and_then(|mut p| p.remove(&id));
                if let Some(tx) = tx {
                    let res = if let Some(err) = v.get("error") {
                        Err(format!(
                            "erreur MCP : {}",
                            err.get("message")
                                .and_then(Value::as_str)
                                .unwrap_or("inconnue")
                        ))
                    } else {
                        Ok(v.get("result").cloned().unwrap_or(Value::Null))
                    };
                    let _ = tx.send(res);
                }
            }
            Ok(None) => break,
            Err(_) => break,
        }
    }
    if let Some(client) = weak.upgrade()
        && let Ok(mut p) = client.pending.lock()
    {
        for (_, tx) in p.drain() {
            let _ = tx.send(Err("serveur MCP arrêté".into()));
        }
    }
}

async fn spawn_stderr(stderr: tokio::process::ChildStderr, name: String) {
    let mut lines = BufReader::new(stderr).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        tracing::debug!(server = %name, "mcp stderr: {}", clip(&line, 300));
    }
}

async fn spawn_stdio(cfg: &McpServerConfig) -> Result<Arc<StdioClient>, String> {
    let child = match spawn_command(cfg)?.spawn() {
        Ok(c) => c,
        Err(e) if cfg!(windows) && e.kind() == std::io::ErrorKind::NotFound => {
            // Scripts `.cmd`/`.bat` (npx, uvx…) : passe par cmd.exe.
            let command = cfg.command.as_deref().unwrap_or("").trim();
            let mut cmd = Command::new("cmd");
            cmd.arg("/C").arg(command).args(&cfg.args);
            for (k, v) in &cfg.env {
                cmd.env(k, v);
            }
            pipe(&mut cmd);
            cmd.spawn()
                .map_err(|e2| format!("lancement du serveur MCP impossible : {e2}"))?
        }
        Err(e) => return Err(format!("lancement du serveur MCP impossible : {e}")),
    };
    let mut child = child;
    let stdin = child
        .stdin
        .take()
        .ok_or("entrée standard du serveur MCP indisponible")?;
    let stdout = child
        .stdout
        .take()
        .ok_or("sortie standard du serveur MCP indisponible")?;
    let stderr = child.stderr.take();
    let client = Arc::new(StdioClient {
        stdin: tokio::sync::Mutex::new(stdin),
        pending: Mutex::new(HashMap::new()),
        next_id: AtomicU64::new(1),
        child: Mutex::new(Some(child)),
    });
    tokio::spawn(spawn_reader(Arc::downgrade(&client), stdout));
    if let Some(stderr) = stderr {
        tokio::spawn(spawn_stderr(stderr, cfg.name.clone()));
    }
    Ok(client)
}

// ---------- Transport HTTP streamable ----------

struct HttpClient {
    client: reqwest::Client,
    url: String,
    headers: BTreeMap<String, String>,
    session: tokio::sync::Mutex<Option<String>>,
    next_id: AtomicU64,
}

impl HttpClient {
    fn new(cfg: &McpServerConfig) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .user_agent(concat!("Confluo/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| format!("client HTTP indisponible : {e}"))?;
        Ok(Self {
            client,
            url: cfg.url.clone().unwrap_or_default().trim().to_string(),
            headers: cfg.headers.clone(),
            session: tokio::sync::Mutex::new(None),
            next_id: AtomicU64::new(1),
        })
    }

    async fn post(
        &self,
        body: &Value,
        timeout: Duration,
    ) -> Result<(reqwest::StatusCode, Option<String>, String), String> {
        let mut req = self
            .client
            .post(&self.url)
            .timeout(timeout)
            .header("content-type", "application/json")
            .header("accept", "application/json, text/event-stream")
            .json(body);
        for (k, v) in &self.headers {
            req = req.header(k.as_str(), v.as_str());
        }
        if let Some(sid) = self.session.lock().await.clone() {
            req = req.header("mcp-session-id", sid);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| format!("requête MCP impossible : {e}"))?;
        let status = resp.status();
        let session = resp
            .headers()
            .get("mcp-session-id")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        if let Some(s) = &session {
            *self.session.lock().await = Some(s.clone());
        }
        let content_type = resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_string();
        let text = resp
            .text()
            .await
            .map_err(|e| format!("lecture de la réponse MCP impossible : {e}"))?;
        Ok((status, Some(content_type), text))
    }

    async fn request(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let body = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        let (status, content_type, text) = self.post(&body, timeout).await?;
        if !status.is_success() {
            return Err(format!(
                "serveur MCP HTTP {} : {}",
                status.as_u16(),
                clip(text.trim(), 200)
            ));
        }
        let message = if content_type
            .unwrap_or_default()
            .contains("text/event-stream")
        {
            find_sse_response(&text, id)
        } else {
            let v: Value =
                serde_json::from_str(&text).map_err(|e| format!("réponse MCP illisible : {e}"))?;
            find_response(&v, id)
        };
        let message =
            message.ok_or_else(|| format!("réponse MCP sans résultat pour la requête {method}"))?;
        if let Some(err) = message.get("error") {
            return Err(format!(
                "erreur MCP : {}",
                err.get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("inconnue")
            ));
        }
        Ok(message.get("result").cloned().unwrap_or(Value::Null))
    }

    async fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        let body = json!({"jsonrpc": "2.0", "method": method, "params": params});
        let (status, _ct, text) = self
            .post(&body, Duration::from_millis(5_000))
            .await
            .unwrap_or((reqwest::StatusCode::OK, None, String::new()));
        if status.is_client_error() || status.is_server_error() {
            tracing::debug!(status = status.as_u16(), body = %clip(text.trim(), 200), "notification MCP refusée");
        }
        Ok(())
    }
}

/// Extrait le message JSON-RPC d'id donné d'une réponse JSON (objet ou lot).
pub fn find_response(v: &Value, id: u64) -> Option<Value> {
    let matches = |m: &Value| m.get("id").and_then(Value::as_u64) == Some(id);
    if let Some(arr) = v.as_array() {
        return arr.iter().find(|m| matches(m)).cloned();
    }
    matches(v).then(|| v.clone())
}

/// Extrait le message JSON-RPC d'id donné d'un corps SSE (`data:` par ligne).
pub fn find_sse_response(text: &str, id: u64) -> Option<Value> {
    let mut data = String::new();
    let check = |data: &str| -> Option<Value> {
        let trimmed = data.trim();
        if trimmed.is_empty() {
            return None;
        }
        serde_json::from_str::<Value>(trimmed)
            .ok()
            .and_then(|v| find_response(&v, id))
    };
    for line in text.lines() {
        let line = line.trim_end();
        if let Some(rest) = line.strip_prefix("data:") {
            if !data.is_empty() {
                data.push('\n');
            }
            data.push_str(rest.trim_start());
        } else if line.is_empty() && !data.is_empty() {
            if let Some(found) = check(&data) {
                return Some(found);
            }
            data.clear();
        }
    }
    check(&data)
}

// ---------- Client unifié ----------

enum Client {
    Stdio(Arc<StdioClient>),
    Http(HttpClient),
}

impl Client {
    async fn request(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, String> {
        match self {
            Client::Stdio(c) => c.request(method, params, timeout).await,
            Client::Http(c) => c.request(method, params, timeout).await,
        }
    }

    async fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        match self {
            Client::Stdio(c) => c.notify(method, params).await,
            Client::Http(c) => c.notify(method, params).await,
        }
    }

    fn close(&self) {
        if let Client::Stdio(c) = self {
            c.close();
        }
    }
}

struct Conn {
    client: Client,
    tools: Vec<McpToolInfo>,
}

async fn list_all_tools(client: &Client) -> Result<Vec<McpToolInfo>, String> {
    let mut tools = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..10 {
        let params = match &cursor {
            Some(c) => json!({"cursor": c}),
            None => json!({}),
        };
        let result = client.request("tools/list", params, INIT_TIMEOUT).await?;
        tools.extend(parse_tools_result(&result));
        cursor = result
            .get("nextCursor")
            .and_then(Value::as_str)
            .filter(|c| !c.is_empty())
            .map(str::to_string);
        if cursor.is_none() {
            break;
        }
    }
    Ok(tools)
}

async fn connect_server(cfg: &McpServerConfig) -> Result<Conn, String> {
    let client = match cfg.kind {
        McpKind::Stdio => Client::Stdio(spawn_stdio(cfg).await?),
        McpKind::Http => Client::Http(HttpClient::new(cfg)?),
    };
    let init = client
        .request(
            "initialize",
            json!({
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {"name": "confluo", "version": env!("CARGO_PKG_VERSION")}
            }),
            INIT_TIMEOUT,
        )
        .await;
    if let Err(e) = init {
        client.close();
        return Err(e);
    }
    let _ = client.notify("notifications/initialized", json!({})).await;
    let tools = match list_all_tools(&client).await {
        Ok(t) => t,
        Err(e) => {
            tracing::debug!(server = %cfg.name, error = %e, "tools/list indisponible");
            Vec::new()
        }
    };
    Ok(Conn { client, tools })
}

// ---------- Gestionnaire ----------

pub struct McpManager {
    path: Option<PathBuf>,
    configs: Mutex<Vec<McpServerConfig>>,
    conns: tokio::sync::Mutex<HashMap<String, Result<Arc<Conn>, String>>>,
}

impl McpManager {
    /// Charge les configurations depuis `path` (aucune persistance si `None`).
    pub fn load(path: Option<PathBuf>) -> Self {
        let configs = path
            .as_ref()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|raw| serde_json::from_str::<Vec<McpServerConfig>>(&raw).ok())
            .unwrap_or_default();
        Self {
            path,
            configs: Mutex::new(configs),
            conns: tokio::sync::Mutex::new(HashMap::new()),
        }
    }

    fn persist(&self) -> Result<(), String> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("dossier MCP : {e}"))?;
        }
        let list = self
            .configs
            .lock()
            .map(|c| c.clone())
            .map_err(|_| "configurations MCP verrouillées".to_string())?;
        let raw =
            serde_json::to_string_pretty(&list).map_err(|e| format!("sérialisation MCP : {e}"))?;
        std::fs::write(path, raw).map_err(|e| format!("écriture de la config MCP : {e}"))
    }

    pub async fn list(&self) -> Vec<McpServerView> {
        let configs = self.configs.lock().map(|c| c.clone()).unwrap_or_default();
        let conns = self.conns.lock().await;
        configs
            .into_iter()
            .map(|config| match conns.get(&config.name) {
                Some(Ok(conn)) => McpServerView {
                    config,
                    connected: true,
                    error: None,
                    tools: conn.tools.clone(),
                },
                Some(Err(e)) => McpServerView {
                    config,
                    connected: false,
                    error: Some(e.clone()),
                    tools: Vec::new(),
                },
                None => McpServerView {
                    config,
                    connected: false,
                    error: None,
                    tools: Vec::new(),
                },
            })
            .collect()
    }

    /// Ajoute ou met à jour un serveur puis (re)connecte s'il est actif.
    pub async fn upsert(&self, cfg: McpServerConfig) -> Result<(), String> {
        validate_config(&cfg)?;
        let cfg = McpServerConfig {
            name: cfg.name.trim().to_string(),
            ..cfg
        };
        {
            let mut configs = self
                .configs
                .lock()
                .map_err(|_| "configurations MCP verrouillées".to_string())?;
            match configs.iter_mut().find(|c| c.name == cfg.name) {
                Some(existing) => *existing = cfg.clone(),
                None => configs.push(cfg.clone()),
            }
        }
        self.persist()?;
        self.drop_conn(&cfg.name).await;
        if cfg.enabled {
            let res = connect_server(&cfg).await.map(Arc::new);
            if let Err(e) = &res {
                tracing::warn!(server = %cfg.name, error = %e, "connexion MCP impossible");
            }
            self.conns.lock().await.insert(cfg.name.clone(), res);
        }
        Ok(())
    }

    pub async fn remove(&self, name: &str) -> Result<(), String> {
        {
            let mut configs = self
                .configs
                .lock()
                .map_err(|_| "configurations MCP verrouillées".to_string())?;
            configs.retain(|c| c.name != name);
        }
        self.persist()?;
        self.drop_conn(name).await;
        Ok(())
    }

    async fn drop_conn(&self, name: &str) {
        let old = self.conns.lock().await.remove(name);
        if let Some(Ok(conn)) = old {
            conn.client.close();
        }
    }

    /// (Re)connecte tous les serveurs actifs.
    pub async fn refresh(&self) {
        let names: Vec<String> = self.conns.lock().await.drain().map(|(k, _)| k).collect();
        for name in names {
            tracing::debug!(server = %name, "connexion MCP fermée");
        }
        let configs = self.configs.lock().map(|c| c.clone()).unwrap_or_default();
        for cfg in configs.into_iter().filter(|c| c.enabled) {
            let res = connect_server(&cfg).await.map(Arc::new);
            if let Err(e) = &res {
                tracing::warn!(server = %cfg.name, error = %e, "connexion MCP impossible");
            }
            self.conns.lock().await.insert(cfg.name.clone(), res);
        }
    }

    /// Connexion au démarrage des serveurs actifs pas encore tentés.
    pub async fn connect_enabled(&self) {
        let configs = self.configs.lock().map(|c| c.clone()).unwrap_or_default();
        for cfg in configs.into_iter().filter(|c| c.enabled) {
            if self.conns.lock().await.contains_key(&cfg.name) {
                continue;
            }
            let res = connect_server(&cfg).await.map(Arc::new);
            if let Err(e) = &res {
                tracing::warn!(server = %cfg.name, error = %e, "connexion MCP impossible");
            }
            self.conns.lock().await.insert(cfg.name.clone(), res);
        }
    }

    /// Importe un `claude_desktop_config.json`, enregistre et connecte.
    pub async fn import_claude_config(&self, text: &str) -> Result<(), String> {
        let parsed = parse_claude_config(text)?;
        for cfg in parsed {
            self.upsert(cfg).await?;
        }
        Ok(())
    }

    /// Outils des serveurs connectés, prêts pour l'agent.
    pub async fn tools_for_agent(&self) -> Vec<McpAgentTool> {
        let configs = self.configs.lock().map(|c| c.clone()).unwrap_or_default();
        let conns = self.conns.lock().await;
        let mut out = Vec::new();
        for cfg in configs.iter().filter(|c| c.enabled) {
            if let Some(Ok(conn)) = conns.get(&cfg.name) {
                for t in &conn.tools {
                    out.push(McpAgentTool {
                        prefixed: prefixed_name(&cfg.name, &t.name),
                        server: cfg.name.clone(),
                        tool: t.name.clone(),
                        description: t.description.clone(),
                        schema: t.input_schema.clone(),
                    });
                }
            }
        }
        out
    }

    pub async fn call_tool(
        &self,
        server: &str,
        tool: &str,
        arguments: Value,
    ) -> Result<(String, bool), String> {
        let conn = {
            let conns = self.conns.lock().await;
            match conns.get(server) {
                Some(Ok(c)) => Arc::clone(c),
                Some(Err(e)) => return Err(format!("serveur MCP « {server} » indisponible : {e}")),
                None => {
                    return Err(format!(
                        "serveur MCP « {server} » non connecté (Réglages → MCP)"
                    ));
                }
            }
        };
        let result = conn
            .client
            .request(
                "tools/call",
                json!({"name": tool, "arguments": arguments}),
                CALL_TIMEOUT,
            )
            .await?;
        Ok(parse_call_result(&result))
    }

    /// Arrêt propre des serveurs (fermeture de l'application).
    pub async fn shutdown(&self) {
        let entries: Vec<Arc<Conn>> = self
            .conns
            .lock()
            .await
            .drain()
            .filter_map(|(_, v)| v.ok())
            .collect();
        for conn in entries {
            conn.client.close();
        }
    }

    /// Nombre de serveurs configurés (tests).
    pub fn config_count(&self) -> usize {
        self.configs.lock().map(|c| c.len()).unwrap_or(0)
    }
}

// ---------- Commandes IPC ----------

pub async fn list(manager: &McpManager) -> CmdResult<Vec<McpServerView>> {
    Ok(manager.list().await)
}

pub async fn save(manager: &McpManager, cfg: McpServerConfig) -> CmdResult<Vec<McpServerView>> {
    manager.upsert(cfg).await.map_err(CmdError::invalid)?;
    Ok(manager.list().await)
}

pub async fn remove(manager: &McpManager, name: &str) -> CmdResult<Vec<McpServerView>> {
    manager.remove(name).await.map_err(CmdError::invalid)?;
    Ok(manager.list().await)
}

pub async fn import_config(manager: &McpManager, text: &str) -> CmdResult<Vec<McpServerView>> {
    manager
        .import_claude_config(text)
        .await
        .map_err(CmdError::invalid)?;
    Ok(manager.list().await)
}

pub async fn refresh(manager: &McpManager) -> CmdResult<Vec<McpServerView>> {
    manager.refresh().await;
    Ok(manager.list().await)
}

/// Utilitaire de test : chemin par défaut du fichier de configuration.
pub fn config_path(data_dir: &Path) -> PathBuf {
    data_dir.join("mcp_servers.json")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stdio_cfg(name: &str, command: &str) -> McpServerConfig {
        McpServerConfig {
            name: name.into(),
            kind: McpKind::Stdio,
            command: Some(command.into()),
            args: Vec::new(),
            env: BTreeMap::new(),
            url: None,
            headers: BTreeMap::new(),
            enabled: true,
        }
    }

    #[test]
    fn prefixed_names_are_safe_and_bounded() {
        assert_eq!(
            prefixed_name("ghidra", "decompile"),
            "mcp__ghidra__decompile"
        );
        assert_eq!(
            prefixed_name("my server", "list tools"),
            "mcp__my_server__list_tools"
        );
        let long = prefixed_name("serveur-tres-long", &"outil_".repeat(30));
        assert!(long.len() <= 64);
        assert!(
            long.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        );
        assert_ne!(
            long,
            prefixed_name("serveur-tres-long", &"autre".repeat(30))
        );
        assert!(valid_server_name("ida-pro"));
        assert!(!valid_server_name("nom trop long avec espaces"));
        assert!(!valid_server_name("../evasion"));
    }

    #[test]
    fn config_validation_is_strict() {
        assert!(validate_config(&stdio_cfg("ok", "npx")).is_ok());
        assert!(validate_config(&stdio_cfg("ok", "  ")).is_err());
        let mut bad = stdio_cfg("ok", "npx");
        bad.args = vec!["a\0b".into()];
        assert!(validate_config(&bad).is_err());
        let mut http = stdio_cfg("web", "x");
        http.kind = McpKind::Http;
        http.url = Some("file:///etc/passwd".into());
        assert!(validate_config(&http).is_err());
        http.url = Some("http://127.0.0.1:8000/mcp".into());
        assert!(validate_config(&http).is_ok());
        http.headers.insert("X-Bad".into(), "a\r\nb".into());
        assert!(validate_config(&http).is_err());
    }

    #[test]
    fn claude_desktop_config_import() {
        let text = r#"{
          "mcpServers": {
            "ghidra": {"command": "npx", "args": ["-y", "ghidra-mcp"], "env": {"GHIDRA_HOME": "C:/ghidra"}},
            "ida": {"url": "http://127.0.0.1:13337/mcp", "headers": {"Authorization": "Bearer x"}},
            "off": {"command": "tool", "disabled": true},
            "bad": {"args": ["seul"]},
            "nom invalide !": {"command": "x"}
          }
        }"#;
        let list = parse_claude_config(text).expect("import");
        assert_eq!(list.len(), 4);
        assert!(list.iter().any(|c| c.name == "nom_invalide"));
        let ghidra = list.iter().find(|c| c.name == "ghidra").expect("ghidra");
        assert_eq!(ghidra.kind, McpKind::Stdio);
        assert_eq!(ghidra.args, vec!["-y", "ghidra-mcp"]);
        assert_eq!(
            ghidra.env.get("GHIDRA_HOME").map(String::as_str),
            Some("C:/ghidra")
        );
        let ida = list.iter().find(|c| c.name == "ida").expect("ida");
        assert_eq!(ida.kind, McpKind::Http);
        assert_eq!(ida.url.as_deref(), Some("http://127.0.0.1:13337/mcp"));
        assert!(!list.iter().find(|c| c.name == "off").expect("off").enabled);
        assert!(parse_claude_config("{\"mcpServers\": {}}").is_err());
        assert!(parse_claude_config("[]").is_err());
    }

    #[test]
    fn tools_and_call_results_parse() {
        let tools = parse_tools_result(&json!({"tools": [
            {"name": "decompile", "description": "Décompile une fonction", "inputSchema": {"type": "object", "properties": {"addr": {"type": "string"}}}},
            {"name": "  "},
            {"description": "sans nom"}
        ]}));
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name, "decompile");
        assert_eq!(
            tools[0].input_schema["properties"]["addr"]["type"],
            "string"
        );
        let empty = parse_tools_result(&json!({}));
        assert!(empty.is_empty());

        let (text, err) = parse_call_result(&json!({
            "content": [{"type": "text", "text": "void main()"}, {"type": "image", "mimeType": "image/png"}]
        }));
        assert!(text.contains("void main()"));
        assert!(text.contains("[image image/png]"));
        assert!(!err);
        let (text, err) = parse_call_result(
            &json!({"content": [{"type": "text", "text": "boom"}], "isError": true}),
        );
        assert_eq!(text, "boom");
        assert!(err);
        let (text, _) =
            parse_call_result(&json!({"content": [], "structuredContent": {"ok": true}}));
        assert!(text.contains("\"ok\":true"));
    }

    #[test]
    fn sse_and_json_responses() {
        let sse = "event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\",\"params\":{}}\n\ndata: {\"jsonrpc\":\"2.0\",\"id\":7,\"result\":{\"tools\":[]}}\n\n";
        let found = find_sse_response(sse, 7).expect("réponse SSE");
        assert_eq!(found["result"]["tools"], json!([]));
        assert!(find_sse_response(sse, 8).is_none());
        let batch = json!([{"jsonrpc":"2.0","id":1,"result":{"a":1}},{"jsonrpc":"2.0","id":2,"result":{"b":2}}]);
        let found = find_response(&batch, 2).expect("lot");
        assert_eq!(found["result"]["b"], 2);
        assert!(find_response(&json!({"id":3,"result":{}}), 4).is_none());
    }

    #[tokio::test]
    async fn manager_manages_configs_without_spawning() {
        let manager = McpManager::load(None);
        let mut cfg = stdio_cfg("ghidra", "commande-inexistante-confluo-test");
        cfg.enabled = false;
        manager.upsert(cfg.clone()).await.expect("upsert");
        assert_eq!(manager.config_count(), 1);
        let views = manager.list().await;
        assert_eq!(views.len(), 1);
        assert!(!views[0].connected);
        let err = manager
            .upsert(stdio_cfg("x", ""))
            .await
            .expect_err("refusé");
        assert!(err.contains("commande"));
        manager.remove("ghidra").await.expect("remove");
        assert_eq!(manager.config_count(), 0);
        assert!(manager.tools_for_agent().await.is_empty());
        assert!(manager.call_tool("absent", "t", json!({})).await.is_err());
    }

    /// Vrai serveur MCP officiel (@modelcontextprotocol/server-filesystem) via npx.
    #[tokio::test]
    #[ignore = "lance un vrai serveur MCP via npx (réseau requis)"]
    async fn real_npx_filesystem_server_roundtrip() {
        let dir = std::env::temp_dir().join(format!("confluo-mcp-fs-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("dossier");
        std::fs::write(dir.join("bonjour.txt"), "salut confluo").expect("fichier");
        let manager = McpManager::load(None);
        let mut cfg = stdio_cfg("fs", "npx");
        cfg.args = vec![
            "-y".into(),
            "@modelcontextprotocol/server-filesystem".into(),
            dir.display().to_string(),
        ];
        manager.upsert(cfg).await.expect("connexion");
        let views = manager.list().await;
        assert!(views[0].connected, "erreur : {:?}", views[0].error);
        let tools = manager.tools_for_agent().await;
        assert!(
            tools.iter().any(|t| t.tool == "list_directory"),
            "outils : {:?}",
            tools.iter().map(|t| &t.tool).collect::<Vec<_>>()
        );
        let (text, is_err) = manager
            .call_tool(
                "fs",
                "list_directory",
                json!({"path": dir.display().to_string()}),
            )
            .await
            .expect("appel list_directory");
        assert!(!is_err, "{text}");
        assert!(text.contains("bonjour.txt"), "{text}");
        if tools.iter().any(|t| t.tool == "read_text_file") {
            let (text, is_err) = manager
                .call_tool(
                    "fs",
                    "read_text_file",
                    json!({"path": dir.join("bonjour.txt").display().to_string()}),
                )
                .await
                .expect("appel read_text_file");
            assert!(!is_err, "{text}");
            assert!(text.contains("salut confluo"), "{text}");
        }
        manager.shutdown().await;
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Serveur MCP stdio factice en Node (ignoré si node est absent).
    #[tokio::test]
    async fn stdio_roundtrip_with_fake_server() {
        let script = r#"
const rl = require('readline').createInterface({input: process.stdin});
rl.on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return;
  let result = {};
  if (m.method === 'initialize') result = {protocolVersion: '2025-03-26', capabilities: {tools: {}}, serverInfo: {name: 'fake', version: '1'}};
  else if (m.method === 'tools/list') result = {tools: [{name: 'echo', description: 'Répète', inputSchema: {type: 'object', properties: {text: {type: 'string'}}}}]};
  else if (m.method === 'tools/call') result = {content: [{type: 'text', text: 'echo:' + (m.params.arguments.text || '')}]};
  else if (m.method === 'tools/call_fail') result = {content: [{type: 'text', text: 'nope'}], isError: true};
  process.stdout.write(JSON.stringify({jsonrpc: '2.0', id: m.id, result}) + '\n');
});
"#;
        let probe = Command::new("node").arg("--version").output().await;
        if probe.is_err() {
            return; // node absent : test ignoré
        }
        let manager = McpManager::load(None);
        let mut cfg = stdio_cfg("fake", "node");
        cfg.args = vec!["-e".into(), script.into()];
        manager.upsert(cfg).await.expect("connexion");
        let views = manager.list().await;
        assert_eq!(views.len(), 1);
        assert!(views[0].connected, "erreur : {:?}", views[0].error);
        assert_eq!(views[0].tools.len(), 1);
        let tools = manager.tools_for_agent().await;
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].prefixed, "mcp__fake__echo");
        let (text, is_err) = manager
            .call_tool("fake", "echo", json!({"text": "bonjour"}))
            .await
            .expect("appel d'outil");
        assert_eq!(text, "echo:bonjour");
        assert!(!is_err);
        manager.shutdown().await;
        assert!(manager.call_tool("fake", "echo", json!({})).await.is_err());
    }
}
