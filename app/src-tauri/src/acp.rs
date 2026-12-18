//! Client ACP (Agent Client Protocol, JSON-RPC 2.0 sur stdin/stdout) pour les
//! agents externes du mode Code (ex. Rovo Dev `acli rovodev acp`).
//!
//! Protocole : `initialize` (v1, nouvel essai en v2 si les paramètres sont
//! refusés), `session/new` (dossier de travail), `session/prompt` (demande),
//! notifications `session/update` (texte, réflexion, outils, plan) et requêtes
//! de l'agent `session/request_permission` relayées vers l'interface Confluo.
//! Annulation : notification `session/cancel`, puis arrêt du processus après
//! un délai de grâce. Un processus par conversation, fermé avec l'application.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use async_trait::async_trait;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;

use crate::agents::AgentDefinition;

const INIT_TIMEOUT: Duration = Duration::from_secs(20);
const SESSION_TIMEOUT: Duration = Duration::from_secs(20);
const CANCEL_GRACE: Duration = Duration::from_secs(3);
const STDERR_TAIL: usize = 40;

/// Informations renvoyées par `initialize`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AcpInfo {
    pub protocol_version: Option<u64>,
    pub agent_name: Option<String>,
    pub agent_title: Option<String>,
    pub agent_version: Option<String>,
    pub auth_methods: Vec<String>,
    pub capabilities: Value,
}

/// Réponse d'un agent à une demande de permission : `optionId` choisi.
pub type PermissionAnswer = Option<String>;

/// Gestionnaire des mises à jour et demandes de permission pendant un prompt.
#[async_trait]
pub trait AcpHandler: Send {
    async fn on_update(&mut self, update: &Value) -> Result<(), String>;
    /// `Some(option_id)` pour accepter/refuser selon l'option choisie, `None`
    /// pour annuler la demande.
    async fn on_permission(&mut self, params: &Value) -> PermissionAnswer;
}

/// Processus ACP connecté et son état JSON-RPC.
pub struct AcpConnection {
    stdin: tokio::sync::Mutex<Option<ChildStdin>>,
    pending: Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>,
    next_id: AtomicU64,
    child: tokio::sync::Mutex<Option<Child>>,
    closed: AtomicBool,
    updates: Mutex<Option<mpsc::UnboundedSender<Value>>>,
    stderr: Mutex<VecDeque<String>>,
    info: Mutex<AcpInfo>,
}

fn clip(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max).collect();
        out.push('…');
        out
    }
}

fn error_text(err: &Value) -> String {
    let code = err.get("code").and_then(Value::as_i64).unwrap_or(0);
    let message = err
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("erreur inconnue");
    let detail = err
        .get("data")
        .and_then(|d| {
            d.get("message")
                .and_then(Value::as_str)
                .or_else(|| d.as_str())
        })
        .map(|m| format!(" — {}", clip(m, 400)))
        .unwrap_or_default();
    format!("ACP {code}: {message}{detail}")
}

impl AcpConnection {
    /// `true` tant que le processus tourne et que la connexion est ouverte.
    pub fn is_alive(&self) -> bool {
        !self.closed.load(Ordering::SeqCst)
    }

    pub fn info(&self) -> AcpInfo {
        self.info
            .lock()
            .map(|i| i.clone())
            .unwrap_or_else(|_| AcpInfo::default())
    }

    /// Dernières lignes de stderr du processus (diagnostic).
    pub fn stderr_tail(&self) -> String {
        self.stderr
            .lock()
            .map(|s| s.iter().cloned().collect::<Vec<_>>().join("\n"))
            .unwrap_or_default()
    }

    async fn send_raw(&self, v: &Value) -> Result<(), String> {
        let line = serde_json::to_string(v).map_err(|e| e.to_string())?;
        let mut guard = self.stdin.lock().await;
        let Some(stdin) = guard.as_mut() else {
            return Err("processus de l'agent arrêté".into());
        };
        stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|e| format!("écriture vers l'agent impossible : {e}"))?;
        stdin
            .write_all(b"\n")
            .await
            .map_err(|e| format!("écriture vers l'agent impossible : {e}"))?;
        stdin
            .flush()
            .await
            .map_err(|e| format!("écriture vers l'agent impossible : {e}"))?;
        Ok(())
    }

    async fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        self.send_raw(&json!({"jsonrpc": "2.0", "method": method, "params": params}))
            .await
    }

    /// Envoie une requête et attend sa réponse (avec délai maximal).
    pub async fn request(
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
        if let Err(e) = self
            .send_raw(&json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}))
            .await
        {
            if let Ok(mut p) = self.pending.lock() {
                p.remove(&id);
            }
            return Err(e);
        }
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("le processus de l'agent s'est arrêté".into()),
            Err(_) => {
                if let Ok(mut p) = self.pending.lock() {
                    p.remove(&id);
                }
                Err(format!(
                    "délai dépassé ({} s) en attendant la réponse de l'agent à {method}",
                    timeout.as_secs()
                ))
            }
        }
    }

    /// Négocie la version du protocole et les capacités de l'agent.
    pub async fn initialize(&self) -> Result<AcpInfo, String> {
        let version = env!("CARGO_PKG_VERSION");
        let params_v1 = json!({
            "protocolVersion": 1,
            "clientCapabilities": {
                "fs": {"readTextFile": false, "writeTextFile": false},
                "terminal": false
            },
            "clientInfo": {"name": "confluo", "title": "Confluo", "version": version}
        });
        let result = match self.request("initialize", params_v1, INIT_TIMEOUT).await {
            Ok(v) => v,
            Err(first) => {
                // Agents plus récents (protocole v2) : noms de champs différents.
                let params_v2 = json!({
                    "protocolVersion": 2,
                    "capabilities": {},
                    "info": {"name": "confluo", "title": "Confluo", "version": version}
                });
                match self.request("initialize", params_v2, INIT_TIMEOUT).await {
                    Ok(v) => v,
                    Err(_) => return Err(first),
                }
            }
        };
        let info = parse_info(&result);
        if let Ok(mut slot) = self.info.lock() {
            *slot = info.clone();
        }
        Ok(info)
    }

    /// Crée une session ACP dans le dossier de travail donné.
    pub async fn new_session(&self, cwd: &Path) -> Result<String, String> {
        let params = json!({
            "cwd": cwd.display().to_string().trim_start_matches(r"\\?\"),
            "mcpServers": []
        });
        let result = self
            .request("session/new", params, SESSION_TIMEOUT)
            .await
            .map_err(|e| {
                if e.contains("-32000") || e.to_lowercase().contains("auth") {
                    format!(
                        "{e} — authentification requise : lancez la commande de connexion de l'agent puis réessayez"
                    )
                } else {
                    e
                }
            })?;
        result
            .get("sessionId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .ok_or_else(|| "réponse session/new sans sessionId".to_string())
    }

    /// Envoie un prompt et traite les mises à jour jusqu'à la réponse finale.
    pub async fn prompt(
        &self,
        session_id: &str,
        text: &str,
        handler: &mut dyn AcpHandler,
        cancel: CancellationToken,
    ) -> Result<String, String> {
        let (tx, mut rx) = mpsc::unbounded_channel::<Value>();
        if let Ok(mut slot) = self.updates.lock() {
            *slot = Some(tx);
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (done_tx, mut done_rx) = oneshot::channel();
        if let Ok(mut p) = self.pending.lock() {
            p.insert(id, done_tx);
        }
        if let Err(e) = self
            .send_raw(&json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "session/prompt",
                "params": {"sessionId": session_id, "prompt": [{"type": "text", "text": text}]}
            }))
            .await
        {
            if let Ok(mut p) = self.pending.lock() {
                p.remove(&id);
            }
            self.clear_updates();
            return Err(e);
        }
        let outcome = self
            .pump(handler, &mut rx, &mut done_rx, session_id, &cancel)
            .await;
        self.clear_updates();
        outcome
    }

    async fn pump(
        &self,
        handler: &mut dyn AcpHandler,
        rx: &mut mpsc::UnboundedReceiver<Value>,
        done_rx: &mut oneshot::Receiver<Result<Value, String>>,
        session_id: &str,
        cancel: &CancellationToken,
    ) -> Result<String, String> {
        loop {
            tokio::select! {
                biased;
                () = cancel.cancelled() => {
                    let _ = self.notify("session/cancel", json!({"sessionId": session_id})).await;
                    // Laisse à l'agent le temps de clore proprement le tour.
                    let stop = tokio::time::timeout(CANCEL_GRACE, &mut *done_rx).await;
                    return match stop {
                        Ok(Ok(Ok(_))) | Err(_) => Ok("cancelled".to_string()),
                        Ok(_) => Ok("cancelled".to_string()),
                    };
                }
                res = &mut *done_rx => {
                    // Toutes les mises à jour émises avant la réponse finale sont
                    // déjà dans le canal (même lecteur séquentiel) : on les vide
                    // avant de rendre la main.
                    while let Ok(msg) = rx.try_recv() {
                        if let Err(e) = self.handle_agent_message(msg, handler, session_id).await {
                            if res.is_ok() {
                                return Err(e);
                            }
                            break;
                        }
                    }
                    return match res {
                        Ok(Ok(result)) => Ok(result
                            .get("stopReason")
                            .and_then(Value::as_str)
                            .unwrap_or("end_turn")
                            .to_string()),
                        Ok(Err(e)) => Err(e),
                        Err(_) => Err("le processus de l'agent s'est arrêté".into()),
                    };
                }
                msg = rx.recv() => {
                    let Some(msg) = msg else {
                        return Err("connexion ACP fermée".into());
                    };
                    self.handle_agent_message(msg, handler, session_id).await?;
                }
            }
        }
    }

    async fn handle_agent_message(
        &self,
        msg: Value,
        handler: &mut dyn AcpHandler,
        _session_id: &str,
    ) -> Result<(), String> {
        let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
        if method == "__closed" {
            let tail = self.stderr_tail();
            return Err(if tail.is_empty() {
                "le processus de l'agent s'est arrêté".into()
            } else {
                format!(
                    "le processus de l'agent s'est arrêté : {}",
                    clip(&tail, 600)
                )
            });
        }
        let params = msg.get("params").cloned().unwrap_or(Value::Null);
        match method {
            "session/update" => {
                let update = params.get("update").cloned().unwrap_or(Value::Null);
                handler.on_update(&update).await?;
            }
            "session/request_permission" => {
                let answer = handler.on_permission(&params).await;
                let req_id = msg.get("id").cloned().unwrap_or(Value::Null);
                let result = match answer {
                    Some(option) => json!({
                        "outcome": {"outcome": "selected", "optionId": option}
                    }),
                    None => json!({"outcome": {"outcome": "cancelled"}}),
                };
                self.send_raw(&json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": result
                }))
                .await?;
            }
            _ => {
                if let Some(req_id) = msg.get("id").cloned().filter(|v| !v.is_null()) {
                    self.send_raw(&json!({
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "error": {"code": -32601, "message": format!("méthode non prise en charge par Confluo : {method}")}
                    }))
                    .await?;
                }
            }
        }
        Ok(())
    }

    fn clear_updates(&self) {
        if let Ok(mut slot) = self.updates.lock() {
            slot.take();
        }
    }

    /// Ferme la connexion : entrée standard fermée puis processus tué.
    pub async fn shutdown(&self) {
        self.closed.store(true, Ordering::SeqCst);
        if let Ok(mut guard) = self.stdin.try_lock() {
            guard.take();
        }
        if let Ok(mut child) = self.child.try_lock() {
            if let Some(mut c) = child.take() {
                let _ = c.kill().await;
            }
        }
        self.fail_pending();
    }

    async fn mark_closed(self: &Arc<Self>) {
        let was_closed = self.closed.swap(true, Ordering::SeqCst);
        if !was_closed {
            if let Some(tx) = self.updates.lock().ok().and_then(|mut g| g.take()) {
                let _ = tx.send(json!({"method": "__closed"}));
            }
        }
        self.fail_pending();
    }

    fn fail_pending(&self) {
        if let Ok(mut p) = self.pending.lock() {
            for (_, tx) in p.drain() {
                let _ = tx.send(Err("le processus de l'agent s'est arrêté".into()));
            }
        }
    }
}

fn parse_info(result: &Value) -> AcpInfo {
    let agent = result
        .get("agentInfo")
        .or_else(|| result.get("info"))
        .cloned()
        .unwrap_or(Value::Null);
    let auth_methods = result
        .get("authMethods")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|m| {
                    m.get("name")
                        .and_then(Value::as_str)
                        .or_else(|| m.get("id").and_then(Value::as_str))
                        .map(str::to_string)
                })
                .collect()
        })
        .unwrap_or_default();
    AcpInfo {
        protocol_version: result.get("protocolVersion").and_then(Value::as_u64),
        agent_name: agent
            .get("name")
            .and_then(Value::as_str)
            .map(str::to_string),
        agent_title: agent
            .get("title")
            .and_then(Value::as_str)
            .map(str::to_string),
        agent_version: agent
            .get("version")
            .and_then(Value::as_str)
            .map(str::to_string),
        auth_methods,
        capabilities: result
            .get("capabilities")
            .or_else(|| result.get("agentCapabilities"))
            .cloned()
            .unwrap_or(Value::Null),
    }
}

fn build_command(def: &AgentDefinition, env: &[(String, String)]) -> Command {
    let mut cmd = Command::new(def.command.trim());
    cmd.args(&def.args);
    for (k, v) in env {
        cmd.env(k, v);
    }
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    cmd
}

/// Lance le processus ACP, effectue le `initialize` et renvoie la connexion.
pub async fn connect(
    def: &AgentDefinition,
    env: &[(String, String)],
) -> Result<Arc<AcpConnection>, String> {
    let mut child = match build_command(def, env).spawn() {
        Ok(c) => c,
        Err(e) if cfg!(windows) && e.kind() == std::io::ErrorKind::NotFound => {
            // Scripts `.cmd`/`.bat` : passe par cmd.exe (arguments vérifiés).
            if !crate::agents::args_shell_safe(&def.args) {
                return Err(
                    "arguments incompatibles avec le lancement via cmd /C (opérateur shell)".into(),
                );
            }
            let mut cmd = Command::new("cmd");
            cmd.arg("/C").arg(def.command.trim()).args(&def.args);
            for (k, v) in env {
                cmd.env(k, v);
            }
            cmd.stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .kill_on_drop(true);
            cmd.spawn()
                .map_err(|e2| format!("lancement de l'agent impossible : {e2}"))?
        }
        Err(e) => return Err(format!("lancement de l'agent impossible : {e}")),
    };
    let stdin = child
        .stdin
        .take()
        .ok_or("entrée standard de l'agent indisponible")?;
    let stdout = child
        .stdout
        .take()
        .ok_or("sortie standard de l'agent indisponible")?;
    let stderr = child.stderr.take();
    let conn = Arc::new(AcpConnection {
        stdin: tokio::sync::Mutex::new(Some(stdin)),
        pending: Mutex::new(HashMap::new()),
        next_id: AtomicU64::new(1),
        child: tokio::sync::Mutex::new(Some(child)),
        closed: AtomicBool::new(false),
        updates: Mutex::new(None),
        stderr: Mutex::new(VecDeque::new()),
        info: Mutex::new(AcpInfo::default()),
    });
    tokio::spawn(reader(Arc::downgrade(&conn), stdout));
    if let Some(stderr) = stderr {
        tokio::spawn(stderr_reader(Arc::downgrade(&conn), stderr));
    }
    if let Err(e) = conn.initialize().await {
        let tail = conn.stderr_tail();
        conn.shutdown().await;
        return Err(if tail.is_empty() {
            e
        } else {
            format!("{e} — stderr : {}", clip(&tail, 600))
        });
    }
    Ok(conn)
}

async fn reader(weak: Weak<AcpConnection>, stdout: ChildStdout) {
    let mut lines = BufReader::new(stdout).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            tracing::debug!(line = %clip(line, 200), "message ACP non JSON ignoré");
            continue;
        };
        let Some(conn) = weak.upgrade() else { break };
        handle_incoming(&conn, v).await;
    }
    if let Some(conn) = weak.upgrade() {
        conn.mark_closed().await;
    }
}

async fn handle_incoming(conn: &Arc<AcpConnection>, v: Value) {
    if v.get("method").is_some() {
        let sender = conn.updates.lock().ok().and_then(|g| g.clone());
        let has_id = v.get("id").is_some_and(|id| !id.is_null());
        if let Some(tx) = sender {
            let _ = tx.send(v);
        } else if has_id {
            let id = v.get("id").cloned().unwrap_or(Value::Null);
            let _ = conn
                .send_raw(&json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": {"code": -32601, "message": "aucun tour d'agent actif"}
                }))
                .await;
        }
        return;
    }
    if let Some(idv) = v.get("id") {
        let id = idv
            .as_u64()
            .or_else(|| idv.as_str().and_then(|s| s.parse().ok()));
        if let Some(id) = id {
            let tx = conn.pending.lock().ok().and_then(|mut p| p.remove(&id));
            if let Some(tx) = tx {
                let res = if let Some(err) = v.get("error") {
                    Err(error_text(err))
                } else {
                    Ok(v.get("result").cloned().unwrap_or(Value::Null))
                };
                let _ = tx.send(res);
            }
        }
    }
}

async fn stderr_reader(weak: Weak<AcpConnection>, stderr: tokio::process::ChildStderr) {
    let mut lines = BufReader::new(stderr).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        tracing::debug!(line = %clip(&line, 300), "stderr agent ACP");
        if let Some(conn) = weak.upgrade()
            && let Ok(mut tail) = conn.stderr.lock()
        {
            if tail.len() >= STDERR_TAIL {
                tail.pop_front();
            }
            tail.push_back(clip(&line, 400));
        }
    }
}

/// Session ACP active d'une conversation (processus + sessionId).
pub struct AcpSession {
    pub agent_id: String,
    pub workspace: PathBuf,
    pub session_id: String,
    pub conn: Arc<AcpConnection>,
}
