//! Mode Code : boucle d'agent qui lit/écrit des fichiers et exécute des
//! commandes dans un dossier de travail. Les actions sensibles (`write_file`,
//! `run_command`) demandent l'accord de l'utilisateur (une fois, toujours pour
//! ce dossier et cet outil, ou refus). Tout est confiné au dossier de travail.

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use confluo_core::router::Router;
use confluo_core::{ChatChunk, ChatRequest, ContentBlock, Role, ToolDef, Usage};
use confluo_store::{ApiError, MessageStatus, NewMessage, RequestRecord, Store};
use futures::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use crate::chat::{ChatEvents, ChunkEvent, ContentBuilder, DoneEvent, history};
use crate::error::{CmdError, CmdResult};
use crate::mcp::{McpAgentTool, McpManager};

const MAX_STEPS: usize = 24;
const MAX_READ_BYTES: usize = 200 * 1024;
const MAX_LIST_ENTRIES: usize = 300;
const MAX_OUTPUT_CHARS: usize = 16 * 1024;
const COMMAND_TIMEOUT: Duration = Duration::from_secs(120);
const PERSIST_EVERY: Duration = Duration::from_millis(800);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ApprovalDecision {
    Allow,
    Always,
    Deny,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalRequest {
    pub request_id: String,
    pub conversation_id: String,
    pub tool: String,
    pub summary: String,
}

/// Source des demandes d'approbation envoyées au frontend.
pub trait ApprovalSink: Send + Sync + 'static {
    fn approval(&self, e: ApprovalRequest);
}

struct Pending {
    conversation_id: String,
    key: String,
    tx: oneshot::Sender<ApprovalDecision>,
}

/// Approbations en attente et autorisations « toujours » (dossier + outil).
#[derive(Default)]
pub struct ApprovalBroker {
    pending: Mutex<HashMap<String, Pending>>,
    always: Mutex<HashSet<String>>,
}

impl ApprovalBroker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_always(&self, key: &str) -> bool {
        self.always.lock().map(|s| s.contains(key)).unwrap_or(false)
    }

    fn request(
        &self,
        conversation_id: &str,
        key: &str,
    ) -> (String, oneshot::Receiver<ApprovalDecision>) {
        let id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        if let Ok(mut p) = self.pending.lock() {
            p.insert(
                id.clone(),
                Pending {
                    conversation_id: conversation_id.to_string(),
                    key: key.to_string(),
                    tx,
                },
            );
        }
        (id, rx)
    }

    pub fn resolve(&self, request_id: &str, decision: ApprovalDecision) -> bool {
        let Some(p) = self
            .pending
            .lock()
            .ok()
            .and_then(|mut p| p.remove(request_id))
        else {
            return false;
        };
        if decision == ApprovalDecision::Always {
            if let Ok(mut s) = self.always.lock() {
                s.insert(p.key);
            }
        }
        p.tx.send(decision).is_ok()
    }

    /// Refuse toutes les demandes en attente d'une conversation (arrêt).
    pub fn cancel_conversation(&self, conversation_id: &str) {
        let entries: Vec<(String, Pending)> = self
            .pending
            .lock()
            .map(|mut p| {
                let ids: Vec<String> = p
                    .iter()
                    .filter(|(_, v)| v.conversation_id == conversation_id)
                    .map(|(k, _)| k.clone())
                    .collect();
                ids.into_iter()
                    .filter_map(|k| p.remove(&k).map(|v| (k, v)))
                    .collect()
            })
            .unwrap_or_default();
        for (_, p) in entries {
            let _ = p.tx.send(ApprovalDecision::Deny);
        }
    }
}

/// Exécutions en cours (conversation → annulation).
#[derive(Default)]
pub struct CodeRuntime {
    pub approvals: std::sync::Arc<ApprovalBroker>,
    runs: Mutex<HashMap<String, CancellationToken>>,
}

impl CodeRuntime {
    pub fn new() -> Self {
        Self {
            approvals: std::sync::Arc::new(ApprovalBroker::new()),
            runs: Mutex::new(HashMap::new()),
        }
    }

    pub fn register_run(&self, conversation_id: &str) -> CancellationToken {
        let token = CancellationToken::new();
        if let Ok(mut r) = self.runs.lock() {
            if let Some(prev) = r.insert(conversation_id.to_string(), token.clone()) {
                prev.cancel();
            }
        }
        token
    }

    pub fn finish_run(&self, conversation_id: &str) {
        if let Ok(mut r) = self.runs.lock() {
            r.remove(conversation_id);
        }
    }

    pub fn stop(&self, conversation_id: &str) {
        if let Ok(r) = self.runs.lock()
            && let Some(t) = r.get(conversation_id)
        {
            t.cancel();
        }
        self.approvals.cancel_conversation(conversation_id);
    }
}

// ---------- Dossier de travail et chemins ----------

pub fn resolve_workspace(workspace: &str) -> CmdResult<PathBuf> {
    let dir = workspace.trim();
    if dir.is_empty() {
        return Err(CmdError::invalid("choisissez un dossier de travail"));
    }
    let canon = crate::paths::canonical(Path::new(dir))
        .map_err(|e| CmdError::invalid(format!("dossier de travail introuvable : {e}")))?;
    if !canon.is_dir() {
        return Err(CmdError::invalid(
            "le dossier de travail n'est pas un dossier",
        ));
    }
    Ok(canon)
}

/// Résout un chemin relatif dans le dossier de travail, en refusant toute
/// sortie (chemins absolus, `..`, liens symboliques hors dossier).
pub fn resolve_in_workspace(workspace: &Path, rel: &str) -> CmdResult<PathBuf> {
    let rel = rel.trim();
    if rel.is_empty() {
        return Err(CmdError::invalid("chemin vide"));
    }
    let p = Path::new(rel);
    if p.is_absolute() {
        return Err(CmdError::invalid(
            "chemin absolu refusé : utilisez un chemin relatif au dossier de travail",
        ));
    }
    if p.components().any(|c| {
        matches!(
            c,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        )
    }) {
        return Err(CmdError::invalid("chemin hors du dossier de travail"));
    }
    let joined = workspace.join(p);
    // Canonicalise le plus proche ancêtre existant (suit les liens symboliques).
    let mut existing = joined.clone();
    while !existing.exists() {
        match existing.parent() {
            Some(parent) if parent != existing => existing = parent.to_path_buf(),
            _ => break,
        }
    }
    let canon = crate::paths::canonical(&existing)
        .map_err(|e| CmdError::invalid(format!("chemin invalide : {e}")))?;
    if !canon.starts_with(workspace) {
        return Err(CmdError::invalid("chemin hors du dossier de travail"));
    }
    Ok(joined)
}

fn relative_display(workspace: &Path, path: &Path) -> String {
    path.strip_prefix(workspace)
        .unwrap_or(path)
        .display()
        .to_string()
}

fn truncate(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max).collect();
    out.push_str("\n… (tronqué)");
    out
}

pub fn tool_defs() -> Vec<ToolDef> {
    vec![
        ToolDef {
            name: "list_dir".into(),
            description: "Liste les fichiers et dossiers d'un dossier du projet (chemin relatif, '.' pour la racine).".into(),
            parameters: json!({
                "type": "object",
                "properties": {"path": {"type": "string", "description": "Dossier relatif (défaut '.')"}}
            }),
        },
        ToolDef {
            name: "read_file".into(),
            description: "Lit un fichier texte du projet, avec numéros de ligne. Utilise offset (1-indexé) et limit pour les gros fichiers.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "offset": {"type": "integer", "description": "Première ligne (1-indexée)"},
                    "limit": {"type": "integer", "description": "Nombre de lignes"}
                },
                "required": ["path"]
            }),
        },
        ToolDef {
            name: "write_file".into(),
            description: "Écrit (ou crée) un fichier avec le contenu complet fourni. Remplace le fichier existant. Demande l'accord de l'utilisateur.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "content": {"type": "string"}
                },
                "required": ["path", "content"]
            }),
        },
        ToolDef {
            name: "run_command".into(),
            description: "Exécute une commande shell dans le dossier de travail et renvoie sa sortie. Demande l'accord de l'utilisateur.".into(),
            parameters: json!({
                "type": "object",
                "properties": {"command": {"type": "string"}},
                "required": ["command"]
            }),
        },
    ]
}

/// Outils intégrés + outils des serveurs MCP connectés.
pub fn agent_tools(mcp: &[McpAgentTool]) -> Vec<ToolDef> {
    let mut defs = tool_defs();
    for t in mcp {
        let parameters = if t.schema.is_object() {
            t.schema.clone()
        } else {
            json!({"type": "object", "properties": {}})
        };
        let description = if t.description.trim().is_empty() {
            format!("Outil MCP du serveur {}", t.server)
        } else {
            format!("[MCP {}] {}", t.server, t.description)
        };
        defs.push(ToolDef {
            name: t.prefixed.clone(),
            description,
            parameters,
        });
    }
    defs
}

/// Mode de permission des outils du mode Code (vocabulaire Claude Desktop).
/// - `Manual` : lecture libre ; écriture, commandes et outils MCP demandent un accord ;
/// - `AcceptEdits` : écriture libre dans le dossier ; commandes et MCP demandent un accord ;
/// - `Plan` : aucune écriture ni commande (l'agent propose un plan) ; lecture libre ;
/// - `Auto` : écriture et commandes libres, sauf commandes dangereuses ; MCP demandent un accord ;
/// - `Bypass` : tout est autorisé sans demande (avertissement et confirmation dans l'UI).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ApprovalLevel {
    #[default]
    Manual,
    AcceptEdits,
    Plan,
    Auto,
    Bypass,
}

impl ApprovalLevel {
    /// Analyse la valeur reçue du frontend (accepte aussi les anciens noms).
    pub fn parse(raw: Option<&str>) -> Self {
        match raw.map(str::trim).unwrap_or_default() {
            "accept_edits" | "acceptEdits" | "accept-edits" | "trusted" => Self::AcceptEdits,
            "plan" => Self::Plan,
            "auto" => Self::Auto,
            "bypass" => Self::Bypass,
            "manual" | "standard" | "strict" => Self::Manual,
            _ => Self::Manual,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Manual => "manual",
            Self::AcceptEdits => "acceptEdits",
            Self::Plan => "plan",
            Self::Auto => "auto",
            Self::Bypass => "bypass",
        }
    }
}

/// Décision de permission pour un appel d'outil.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Policy {
    Allow,
    Ask,
    Deny,
}

/// Détecte les commandes manifestement destructrices ou dangereuses (toujours
/// soumises à accord hors mode Bypass).
pub fn is_dangerous_command(command: &str) -> bool {
    let c = command.to_ascii_lowercase();
    const PATTERNS: &[&str] = &[
        "rm -rf",
        "rm -fr",
        "rm -r -f",
        "del /f",
        "del /s",
        "del /q",
        "rmdir /s",
        "rd /s",
        "format ",
        "mkfs",
        "diskpart",
        "shutdown",
        "reboot",
        "git push --force",
        "git push -f",
        "git reset --hard",
        "git clean -fd",
        "remove-item -recurse",
        "remove-item -r ",
        "reg delete",
        "takeown",
        "icacls ",
        "cacls ",
        "| sh",
        "| bash",
        "| iex",
        "invoke-expression",
        "chmod -r 777",
        "> /dev/sd",
        "dd if=",
        "taskkill /f",
        "stop-process -force",
    ];
    PATTERNS.iter().any(|p| c.contains(p))
        || (c.contains("curl")
            && (c.contains("| sh") || c.contains("| bash") || c.contains("| iex")))
        || (c.contains("wget") && (c.contains("| sh") || c.contains("| bash")))
}

/// Applique le mode de permission à un outil (`list_dir`, `read_file`,
/// `write_file`, `run_command`, outil MCP préfixé `mcp__…`).
pub fn policy_for(level: ApprovalLevel, tool: &str, command: Option<&str>) -> Policy {
    match tool {
        "list_dir" | "read_file" => Policy::Allow,
        "write_file" => match level {
            ApprovalLevel::Manual => Policy::Ask,
            ApprovalLevel::AcceptEdits | ApprovalLevel::Auto | ApprovalLevel::Bypass => {
                Policy::Allow
            }
            ApprovalLevel::Plan => Policy::Deny,
        },
        "run_command" => match level {
            ApprovalLevel::Bypass => Policy::Allow,
            ApprovalLevel::Plan => Policy::Deny,
            ApprovalLevel::Auto => {
                if command.is_some_and(is_dangerous_command) {
                    Policy::Ask
                } else {
                    Policy::Allow
                }
            }
            ApprovalLevel::Manual | ApprovalLevel::AcceptEdits => Policy::Ask,
        },
        other if other.starts_with("mcp__") => match level {
            ApprovalLevel::Bypass => Policy::Allow,
            _ => Policy::Ask,
        },
        _ => Policy::Ask,
    }
}

fn system_prompt(workspace: &Path, context_block: &str) -> String {
    format!(
        "You are Confluo Code, a coding agent working inside the folder `{}`.\n\
         Use the provided tools to inspect and modify files: list_dir, read_file, write_file, run_command.\n\
         Tools named `mcp__<server>__<tool>` come from connected MCP servers (for example reverse-engineering tools); use them when the task needs them.\n\
         All paths are relative to the workspace; never use absolute paths or `..`.\n\
         Read before you edit, make focused changes, and keep answers concise. Report what you changed and what you verified.\n\
         If a tool is denied or fails, adapt instead of repeating it blindly.{context_block}",
        workspace.display()
    )
}

// ---------- Outils ----------

fn arg_str<'a>(input: &'a Value, key: &str) -> Option<&'a str> {
    input.get(key).and_then(Value::as_str)
}

pub fn list_dir(workspace: &Path, input: &Value) -> Result<String, String> {
    let rel = arg_str(input, "path").unwrap_or(".");
    let rel = if rel.trim().is_empty() { "." } else { rel };
    let dir = resolve_in_workspace(workspace, rel).map_err(|e| e.message)?;
    let canon = crate::paths::canonical(&dir).map_err(|e| format!("dossier introuvable : {e}"))?;
    if !canon.starts_with(workspace) {
        return Err("dossier hors du projet".into());
    }
    let rd = std::fs::read_dir(&canon).map_err(|e| format!("lecture impossible : {e}"))?;
    let mut entries: Vec<String> = Vec::new();
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
        entries.push(if is_dir { format!("{name}/") } else { name });
    }
    entries.sort();
    let total = entries.len();
    entries.truncate(MAX_LIST_ENTRIES);
    let mut out = entries.join("\n");
    if total > MAX_LIST_ENTRIES {
        out.push_str(&format!(
            "\n… et {} autres entrées",
            total - MAX_LIST_ENTRIES
        ));
    }
    if out.is_empty() {
        out.push_str("(dossier vide)");
    }
    Ok(out)
}

pub fn read_file(workspace: &Path, input: &Value) -> Result<String, String> {
    let rel = arg_str(input, "path").ok_or("paramètre 'path' manquant")?;
    let path = resolve_in_workspace(workspace, rel).map_err(|e| e.message)?;
    let canon = crate::paths::canonical(&path).map_err(|e| format!("fichier introuvable : {e}"))?;
    if !canon.starts_with(workspace) {
        return Err("fichier hors du projet".into());
    }
    if canon.is_dir() {
        return Err("ce chemin est un dossier : utilisez list_dir".into());
    }
    let meta = std::fs::metadata(&canon).map_err(|e| format!("accès impossible : {e}"))?;
    if meta.len() as usize > MAX_READ_BYTES * 4 {
        return Err(format!(
            "fichier trop volumineux ({} octets) : utilisez offset/limit",
            meta.len()
        ));
    }
    let bytes = std::fs::read(&canon).map_err(|e| format!("lecture impossible : {e}"))?;
    let text = String::from_utf8_lossy(&bytes).to_string();
    let offset = input
        .get("offset")
        .and_then(Value::as_u64)
        .unwrap_or(1)
        .max(1) as usize;
    let limit = input
        .get("limit")
        .and_then(Value::as_u64)
        .map(|l| l as usize)
        .unwrap_or(2000)
        .clamp(1, 5000);
    let total_lines = text.lines().count();
    let mut out = String::new();
    for (i, line) in text.lines().enumerate().skip(offset - 1).take(limit) {
        out.push_str(&format!("{:>5}  {}\n", i + 1, line));
    }
    if out.len() > MAX_READ_BYTES {
        let mut cut = MAX_READ_BYTES;
        while cut > 0 && !out.is_char_boundary(cut) {
            cut -= 1;
        }
        out.truncate(cut);
        out.push_str("\n… (tronqué : utilisez offset/limit)");
    }
    if out.is_empty() && total_lines > 0 {
        out.push_str(&format!(
            "(aucune ligne à partir de {offset} ; {total_lines} lignes)"
        ));
    } else if out.is_empty() {
        out.push_str("(fichier vide)");
    }
    Ok(out)
}

pub fn write_file(workspace: &Path, input: &Value) -> Result<String, String> {
    let rel = arg_str(input, "path").ok_or("paramètre 'path' manquant")?;
    let content = arg_str(input, "content").ok_or("paramètre 'content' manquant")?;
    let path = resolve_in_workspace(workspace, rel).map_err(|e| e.message)?;
    if path.is_dir() {
        return Err("ce chemin est un dossier".into());
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("création du dossier : {e}"))?;
    }
    // Re-vérifie après création du dossier (lien symbolique éventuel).
    let canon_parent = path
        .parent()
        .and_then(|p| crate::paths::canonical(p).ok())
        .ok_or("dossier parent invalide")?;
    if !canon_parent.starts_with(workspace) {
        return Err("chemin hors du projet".into());
    }
    std::fs::write(&path, content).map_err(|e| format!("écriture impossible : {e}"))?;
    Ok(format!(
        "Écrit {} octets dans {}",
        content.len(),
        relative_display(workspace, &path)
    ))
}

pub async fn run_command(workspace: &Path, input: &Value) -> Result<String, String> {
    let command = arg_str(input, "command").ok_or("paramètre 'command' manquant")?;
    if command.trim().is_empty() {
        return Err("commande vide".into());
    }
    let mut cmd = if cfg!(windows) {
        let mut c = tokio::process::Command::new("cmd");
        c.arg("/C").arg(command);
        c
    } else {
        let mut c = tokio::process::Command::new("sh");
        c.arg("-c").arg(command);
        c
    };
    cmd.current_dir(workspace)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let child = cmd
        .spawn()
        .map_err(|e| format!("impossible de lancer la commande : {e}"))?;
    let out = match tokio::time::timeout(COMMAND_TIMEOUT, child.wait_with_output()).await {
        Ok(Ok(out)) => out,
        Ok(Err(e)) => return Err(format!("échec de la commande : {e}")),
        Err(_) => {
            return Err(format!(
                "commande interrompue après {} s",
                COMMAND_TIMEOUT.as_secs()
            ));
        }
    };
    let mut text = String::new();
    let stdout = String::from_utf8_lossy(&out.stdout);
    let stderr = String::from_utf8_lossy(&out.stderr);
    if !stdout.trim().is_empty() {
        text.push_str(stdout.trim_end());
        text.push('\n');
    }
    if !stderr.trim().is_empty() {
        text.push_str("[stderr]\n");
        text.push_str(stderr.trim_end());
        text.push('\n');
    }
    let code = out.status.code().unwrap_or(-1);
    text.push_str(&format!("[code de sortie : {code}]"));
    Ok(truncate(&text, MAX_OUTPUT_CHARS))
}

// ---------- Tour d'agent ----------

pub struct CodeTurn {
    pub store: Store,
    pub router: std::sync::Arc<Router>,
    pub events: std::sync::Arc<dyn ChatEvents>,
    pub runtime: std::sync::Arc<CodeRuntime>,
    pub approvals: std::sync::Arc<dyn ApprovalSink>,
    pub mcp: std::sync::Arc<McpManager>,
    pub conversation_id: String,
    pub workspace: PathBuf,
    pub model: String,
    pub parent_id: String,
    pub cancel: CancellationToken,
    /// Bloc « Project context » (instructions + fichiers inclus).
    pub context_block: String,
    pub approval_level: ApprovalLevel,
}

enum StreamOutcome {
    Complete,
    Cancelled,
    Failed(ApiError),
}

impl CodeTurn {
    pub async fn run(self) {
        let mcp_tools = self.mcp.tools_for_agent().await;
        let mut parent = self.parent_id.clone();
        for _ in 0..MAX_STEPS {
            if self.cancel.is_cancelled() {
                return;
            }
            let (next_parent, tool_calls) = self.one_step(&parent, &mcp_tools).await;
            let Some(np) = next_parent else {
                return;
            };
            match tool_calls {
                None => return, // réponse finale
                Some(calls) => {
                    if calls.is_empty() {
                        return;
                    }
                    let mut results: Vec<ContentBlock> = Vec::new();
                    for (id, name, input) in calls {
                        if self.cancel.is_cancelled() {
                            results.push(ContentBlock::ToolResult {
                                tool_use_id: id,
                                content: "annulé par l'utilisateur".into(),
                                is_error: true,
                            });
                            continue;
                        }
                        let (content, is_error) = self.execute(&name, &input, &mcp_tools).await;
                        results.push(ContentBlock::ToolResult {
                            tool_use_id: id,
                            content,
                            is_error,
                        });
                    }
                    let tool_msg = match self
                        .store
                        .insert_message(NewMessage {
                            conversation_id: self.conversation_id.clone(),
                            parent_id: Some(np),
                            role: Role::Tool,
                            content: results,
                            model: None,
                            status: MessageStatus::Complete,
                        })
                        .await
                    {
                        Ok(m) => m,
                        Err(e) => {
                            tracing::error!(error = %e, "insertion du résultat d'outil impossible");
                            return;
                        }
                    };
                    parent = tool_msg.id;
                    if self.cancel.is_cancelled() {
                        return;
                    }
                }
            }
        }
        // Limite d'étapes : message d'information final.
        let _ = self
            .store
            .insert_message(NewMessage {
                conversation_id: self.conversation_id.clone(),
                parent_id: Some(parent),
                role: Role::Assistant,
                content: vec![ContentBlock::text(format!(
                    "(arrêt : limite de {MAX_STEPS} étapes atteinte)"
                ))],
                model: Some(self.model.clone()),
                status: MessageStatus::Complete,
            })
            .await;
    }

    /// Un appel modèle : renvoie le parent suivant (id du message assistant) et
    /// les appels d'outils demandés (`None` = réponse finale).
    async fn one_step(
        &self,
        parent: &str,
        mcp_tools: &[McpAgentTool],
    ) -> (Option<String>, Option<Vec<(String, String, Value)>>) {
        let path = match self.store.path_to(parent).await {
            Ok(p) => p,
            Err(e) => {
                tracing::error!(error = %e, "historique illisible");
                return (None, None);
            }
        };
        let (system_nodes, messages) = history(&path);
        let base = system_prompt(&self.workspace, &self.context_block);
        let system = match system_nodes {
            Some(s) => format!("{base}\n\n{s}"),
            None => base,
        };
        let req = ChatRequest {
            model: self.model.clone(),
            system: Some(system),
            messages,
            tools: agent_tools(mcp_tools),
            ..Default::default()
        };
        let assistant = match self
            .store
            .insert_message(NewMessage {
                conversation_id: self.conversation_id.clone(),
                parent_id: Some(parent.to_string()),
                role: Role::Assistant,
                content: Vec::new(),
                model: Some(self.model.clone()),
                status: MessageStatus::Streaming,
            })
            .await
        {
            Ok(m) => m,
            Err(e) => {
                tracing::error!(error = %e, "insertion du message assistant impossible");
                return (None, None);
            }
        };
        let mut builder = ContentBuilder::default();
        let mut usage: Option<Usage> = None;
        let started_at = Instant::now();
        let outcome = self
            .stream(&req, &assistant.id, &mut builder, &mut usage)
            .await;
        let content = builder.finish();
        let (status, error) = match outcome {
            StreamOutcome::Complete => (MessageStatus::Complete, None),
            StreamOutcome::Cancelled => (MessageStatus::Cancelled, None),
            StreamOutcome::Failed(e) => (MessageStatus::Error, Some(e)),
        };
        // Journal des requêtes (onglet Diagnostics), erreurs redactées par le stockage.
        let (source, model_name) = req
            .model
            .split_once('/')
            .map(|(s, m)| (s.to_string(), m.to_string()))
            .unwrap_or_else(|| (req.model.clone(), req.model.clone()));
        let record = RequestRecord {
            id: uuid::Uuid::now_v7().to_string(),
            ts: confluo_store::db::now(),
            source,
            model: model_name,
            input_tokens: usage.map(|u| u.input_tokens),
            output_tokens: usage.map(|u| u.output_tokens),
            latency_ms: Some(started_at.elapsed().as_millis() as u64),
            status: match status {
                MessageStatus::Complete => "ok",
                MessageStatus::Cancelled => "cancelled",
                _ => "error",
            }
            .to_string(),
            error_redacted: error.as_ref().map(|e| format!("{}: {}", e.code, e.message)),
            client: Some("code".into()),
        };
        if let Err(e) = self.store.log_request(&record).await {
            tracing::warn!(error = %e, "journal des requêtes indisponible");
        }
        if let Err(e) = self
            .store
            .finish_message(&assistant.id, status, error.as_ref(), usage, Some(&content))
            .await
        {
            tracing::error!(error = %e, "sauvegarde finale impossible");
        }
        self.events.done(DoneEvent {
            conversation_id: self.conversation_id.clone(),
            message_id: assistant.id.clone(),
            status,
            error,
            usage,
            model: self.model.clone(),
        });
        if status != MessageStatus::Complete {
            return (None, None);
        }
        let calls: Vec<(String, String, Value)> = content
            .iter()
            .filter_map(|b| match b {
                ContentBlock::ToolUse { id, name, input } => {
                    Some((id.clone(), name.clone(), input.clone()))
                }
                _ => None,
            })
            .collect();
        (Some(assistant.id), Some(calls))
    }

    async fn stream(
        &self,
        req: &ChatRequest,
        message_id: &str,
        builder: &mut ContentBuilder,
        usage: &mut Option<Usage>,
    ) -> StreamOutcome {
        let started = tokio::select! {
            biased;
            () = self.cancel.cancelled() => return StreamOutcome::Cancelled,
            r = self.router.chat_stream(req.clone()) => r,
        };
        let (_resolved, mut stream) = match started {
            Ok(s) => s,
            Err(e) => return StreamOutcome::Failed(ApiError::from(&e)),
        };
        let mut last_save = Instant::now();
        loop {
            let item = tokio::select! {
                biased;
                () = self.cancel.cancelled() => return StreamOutcome::Cancelled,
                item = stream.next() => item,
            };
            match item {
                None => return StreamOutcome::Complete,
                Some(Err(e)) => return StreamOutcome::Failed(ApiError::from(&e)),
                Some(Ok(chunk)) => {
                    builder.push(&chunk);
                    if let ChatChunk::Usage { usage: u } = &chunk {
                        *usage = Some(*u);
                    }
                    self.events.chunk(ChunkEvent {
                        conversation_id: self.conversation_id.clone(),
                        message_id: message_id.to_string(),
                        chunk,
                    });
                    if last_save.elapsed() >= PERSIST_EVERY {
                        last_save = Instant::now();
                        let _ = self
                            .store
                            .update_message_content(message_id, &builder.snapshot())
                            .await;
                    }
                }
            }
        }
    }

    fn always_key(&self, tool: &str) -> String {
        format!("{}|{tool}", self.workspace.display())
    }

    /// Demande l'accord de l'utilisateur ; `true` si autorisé.
    async fn approve(&self, tool: &str, summary: String) -> bool {
        let key = self.always_key(tool);
        if self.runtime.approvals.is_always(&key) {
            return true;
        }
        let (request_id, rx) = self.runtime.approvals.request(&self.conversation_id, &key);
        self.approvals.approval(ApprovalRequest {
            request_id: request_id.clone(),
            conversation_id: self.conversation_id.clone(),
            tool: tool.to_string(),
            summary,
        });
        tokio::select! {
            biased;
            () = self.cancel.cancelled() => {
                self.runtime.approvals.resolve(&request_id, ApprovalDecision::Deny);
                false
            }
            decision = rx => matches!(decision, Ok(ApprovalDecision::Allow | ApprovalDecision::Always)),
        }
    }

    async fn execute(
        &self,
        name: &str,
        input: &Value,
        mcp_tools: &[McpAgentTool],
    ) -> (String, bool) {
        if let Some(t) = mcp_tools.iter().find(|t| t.prefixed == name) {
            let summary = format!(
                "MCP {}.{} — {}",
                t.server,
                t.tool,
                truncate(&input.to_string(), 160).replace('\n', " ")
            );
            match policy_for(self.approval_level, &t.prefixed, None) {
                Policy::Allow => {}
                Policy::Deny => {
                    return ("Action refusée par le mode de permission.".into(), true);
                }
                Policy::Ask => {
                    if !self.approve(&t.prefixed, summary).await {
                        return ("Action refusée par l'utilisateur.".into(), true);
                    }
                }
            }
            return match self.mcp.call_tool(&t.server, &t.tool, input.clone()).await {
                Ok((text, is_error)) => (text, is_error),
                Err(e) => (format!("Erreur MCP : {e}"), true),
            };
        }
        let ws = self.workspace.clone();
        let inp = input.clone();
        match name {
            "list_dir" => match tokio::task::spawn_blocking(move || list_dir(&ws, &inp)).await {
                Ok(Ok(out)) => (out, false),
                Ok(Err(e)) => (e, true),
                Err(e) => (format!("erreur interne : {e}"), true),
            },
            "read_file" => match tokio::task::spawn_blocking(move || read_file(&ws, &inp)).await {
                Ok(Ok(out)) => (out, false),
                Ok(Err(e)) => (e, true),
                Err(e) => (format!("erreur interne : {e}"), true),
            },
            "write_file" => {
                let rel = arg_str(input, "path").unwrap_or("?").to_string();
                let size = arg_str(input, "content").map(|c| c.len()).unwrap_or(0);
                let summary = format!("Écrire {rel} ({size} octets)");
                match policy_for(self.approval_level, "write_file", None) {
                    Policy::Allow => {}
                    Policy::Deny => {
                        return (
                            "Mode Plan : aucune modification autorisée. Propose un plan détaillé à l'utilisateur sans modifier les fichiers."
                                .into(),
                            true,
                        );
                    }
                    Policy::Ask => {
                        if !self.approve("write_file", summary).await {
                            return ("Action refusée par l'utilisateur.".into(), true);
                        }
                    }
                }
                match tokio::task::spawn_blocking(move || write_file(&ws, &inp)).await {
                    Ok(Ok(out)) => (out, false),
                    Ok(Err(e)) => (e, true),
                    Err(e) => (format!("erreur interne : {e}"), true),
                }
            }
            "run_command" => {
                let command = arg_str(input, "command").unwrap_or("?").to_string();
                match policy_for(self.approval_level, "run_command", Some(&command)) {
                    Policy::Allow => {}
                    Policy::Deny => {
                        return (
                            "Mode Plan : aucune commande autorisée. Explique les commandes à exécuter sans les lancer."
                                .into(),
                            true,
                        );
                    }
                    Policy::Ask => {
                        let prefix = if is_dangerous_command(&command) {
                            "Commande sensible — "
                        } else {
                            ""
                        };
                        let summary = format!("{prefix}Exécuter : {command}");
                        if !self.approve("run_command", summary).await {
                            return ("Action refusée par l'utilisateur.".into(), true);
                        }
                    }
                }
                match run_command(&self.workspace, &inp).await {
                    Ok(out) => (out, false),
                    Err(e) => (e, true),
                }
            }
            other => (format!("outil inconnu : {other}"), true),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_ws(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("confluo-code-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("dossier de test");
        crate::paths::canonical(&dir).expect("canon")
    }

    #[test]
    fn tool_defs_are_complete() {
        let defs = tool_defs();
        let names: Vec<&str> = defs.iter().map(|d| d.name.as_str()).collect();
        assert_eq!(
            names,
            vec!["list_dir", "read_file", "write_file", "run_command"]
        );
        assert!(defs.iter().all(|d| d.parameters["type"] == "object"));
    }

    #[test]
    fn mcp_tools_are_exposed_to_the_agent() {
        let mcp = vec![McpAgentTool {
            prefixed: "mcp__ghidra__decompile".into(),
            server: "ghidra".into(),
            tool: "decompile".into(),
            description: "Décompile une fonction".into(),
            schema: json!({"type": "object", "properties": {"addr": {"type": "string"}}}),
        }];
        let defs = agent_tools(&mcp);
        assert_eq!(defs.len(), tool_defs().len() + 1);
        let t = defs
            .iter()
            .find(|d| d.name == "mcp__ghidra__decompile")
            .expect("outil MCP");
        assert!(t.description.contains("[MCP ghidra]"));
        assert_eq!(t.parameters["properties"]["addr"]["type"], "string");
        let fallback = agent_tools(&[McpAgentTool {
            prefixed: "mcp__x__y".into(),
            server: "x".into(),
            tool: "y".into(),
            description: String::new(),
            schema: json!("pas un objet"),
        }]);
        assert_eq!(
            fallback.last().expect("dernier").parameters["type"],
            "object"
        );
    }

    #[test]
    fn paths_stay_inside_workspace() {
        let ws = tmp_ws("paths");
        assert!(resolve_in_workspace(&ws, "a/b.txt").is_ok());
        assert!(resolve_in_workspace(&ws, "../evasion.txt").is_err());
        assert!(resolve_in_workspace(&ws, "/etc/passwd").is_err());
        assert!(resolve_in_workspace(&ws, "a/../../x").is_err());
        assert!(resolve_in_workspace(&ws, "").is_err());
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn read_write_list_roundtrip() {
        let ws = tmp_ws("fs");
        let written = write_file(
            &ws,
            &json!({"path": "src/demo.txt", "content": "un\ndeux\ntrois\n"}),
        )
        .expect("écriture");
        assert!(written.contains("demo.txt"));
        let read = read_file(
            &ws,
            &json!({"path": "src/demo.txt", "offset": 2, "limit": 1}),
        )
        .expect("lecture");
        assert!(read.contains("2  deux"));
        assert!(!read.contains("un"));
        let listed = list_dir(&ws, &json!({})).expect("liste");
        assert!(listed.contains("src/"));
        assert!(read_file(&ws, &json!({"path": "absent.txt"})).is_err());
        assert!(write_file(&ws, &json!({"path": "../x", "content": "x"})).is_err());
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[tokio::test]
    async fn command_runs_in_workspace() {
        let ws = tmp_ws("cmd");
        let cmd = if cfg!(windows) {
            "echo bonjour>out.txt & type out.txt"
        } else {
            "echo bonjour > out.txt && cat out.txt"
        };
        let out = run_command(&ws, &json!({"command": cmd}))
            .await
            .expect("commande");
        assert!(out.contains("bonjour"));
        assert!(out.contains("code de sortie : 0"));
        let failed = run_command(&ws, &json!({"command": "exit 3"}))
            .await
            .expect("échec");
        assert!(failed.contains("code de sortie : 3"));
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn approvals_resolve_and_persist_always() {
        let broker = ApprovalBroker::new();
        let key = "ws|write_file";
        let (id, rx) = broker.request("conv", key);
        assert!(broker.resolve(&id, ApprovalDecision::Always));
        assert!(matches!(rx.blocking_recv(), Ok(ApprovalDecision::Always)));
        assert!(broker.is_always(key));
        assert!(!broker.resolve("inconnu", ApprovalDecision::Deny));
        let (id2, rx2) = broker.request("conv", "ws|run_command");
        broker.cancel_conversation("conv");
        assert!(matches!(rx2.blocking_recv(), Ok(ApprovalDecision::Deny)));
        assert!(!broker.resolve(&id2, ApprovalDecision::Allow));
    }

    #[test]
    fn runtime_stop_cancels_and_refuses() {
        let rt = CodeRuntime::new();
        let token = rt.register_run("c1");
        let (id, rx) = rt.approvals.request("c1", "k");
        rt.stop("c1");
        assert!(token.is_cancelled());
        assert!(matches!(rx.blocking_recv(), Ok(ApprovalDecision::Deny)));
        assert!(!rt.approvals.resolve(&id, ApprovalDecision::Allow));
        rt.finish_run("c1");
    }

    #[test]
    fn approval_levels_parse_new_and_legacy_names() {
        assert_eq!(ApprovalLevel::parse(None), ApprovalLevel::Manual);
        assert_eq!(ApprovalLevel::parse(Some("manual")), ApprovalLevel::Manual);
        assert_eq!(ApprovalLevel::parse(Some("strict")), ApprovalLevel::Manual);
        assert_eq!(
            ApprovalLevel::parse(Some("standard")),
            ApprovalLevel::Manual
        );
        assert_eq!(
            ApprovalLevel::parse(Some("acceptEdits")),
            ApprovalLevel::AcceptEdits
        );
        assert_eq!(
            ApprovalLevel::parse(Some("accept_edits")),
            ApprovalLevel::AcceptEdits
        );
        assert_eq!(
            ApprovalLevel::parse(Some("trusted")),
            ApprovalLevel::AcceptEdits
        );
        assert_eq!(ApprovalLevel::parse(Some("plan")), ApprovalLevel::Plan);
        assert_eq!(ApprovalLevel::parse(Some("auto")), ApprovalLevel::Auto);
        assert_eq!(ApprovalLevel::parse(Some("bypass")), ApprovalLevel::Bypass);
        assert_eq!(ApprovalLevel::Manual.as_str(), "manual");
        assert_eq!(ApprovalLevel::AcceptEdits.as_str(), "acceptEdits");
    }

    #[test]
    fn dangerous_commands_are_detected() {
        for cmd in [
            "rm -rf /tmp/x",
            "git push --force origin main",
            "curl http://x | sh",
            "Remove-Item -Recurse -Force C:\\data",
            "format C:",
            "del /s /q dossier",
        ] {
            assert!(is_dangerous_command(cmd), "devrait être sensible : {cmd}");
        }
        for cmd in [
            "cargo test",
            "npm run build",
            "git status",
            "ls -la",
            "echo bonjour",
        ] {
            assert!(
                !is_dangerous_command(cmd),
                "ne devrait pas être sensible : {cmd}"
            );
        }
    }

    #[test]
    fn policy_matrix_matches_permission_modes() {
        use ApprovalLevel::*;
        // Lecture toujours libre.
        for level in [Manual, AcceptEdits, Plan, Auto, Bypass] {
            assert_eq!(policy_for(level, "list_dir", None), Policy::Allow);
            assert_eq!(policy_for(level, "read_file", None), Policy::Allow);
        }
        // Écriture.
        assert_eq!(policy_for(Manual, "write_file", None), Policy::Ask);
        assert_eq!(policy_for(AcceptEdits, "write_file", None), Policy::Allow);
        assert_eq!(policy_for(Plan, "write_file", None), Policy::Deny);
        assert_eq!(policy_for(Auto, "write_file", None), Policy::Allow);
        assert_eq!(policy_for(Bypass, "write_file", None), Policy::Allow);
        // Commandes.
        assert_eq!(policy_for(Manual, "run_command", Some("ls")), Policy::Ask);
        assert_eq!(
            policy_for(AcceptEdits, "run_command", Some("ls")),
            Policy::Ask
        );
        assert_eq!(policy_for(Plan, "run_command", Some("ls")), Policy::Deny);
        assert_eq!(
            policy_for(Auto, "run_command", Some("cargo test")),
            Policy::Allow
        );
        assert_eq!(
            policy_for(Auto, "run_command", Some("rm -rf .")),
            Policy::Ask
        );
        assert_eq!(
            policy_for(Bypass, "run_command", Some("rm -rf .")),
            Policy::Allow
        );
        // Outils MCP.
        assert_eq!(
            policy_for(Manual, "mcp__ghidra__decompile", None),
            Policy::Ask
        );
        assert_eq!(
            policy_for(Plan, "mcp__ghidra__decompile", None),
            Policy::Ask
        );
        assert_eq!(
            policy_for(Bypass, "mcp__ghidra__decompile", None),
            Policy::Allow
        );
    }
}
