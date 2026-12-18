//! Fournisseurs d'agents du mode Code (skill `hub-agent-providers`) :
//! agents externes qui mènent leur propre boucle et dont Confluo est
//! l'interface. Deux familles :
//! - **ACP (stdio)** : protocole Agent Client Protocol (voir `acp.rs`),
//!   utilisé par Rovo Dev (`acli rovodev acp`) et les agents compatibles ;
//! - **Enveloppe de CLI** : commande + arguments avec jetons `{prompt}`,
//!   `{cwd}`, `{model}`, sortie texte ou NDJSON.
//!
//! Les définitions sont stockées dans `<data_dir>/agents.json`, exportables et
//! importables en JSON (sans secrets). Les secrets référencés `secret:<nom>`
//! dans les variables d'environnement sont lus dans le trousseau du système.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use confluo_core::redact;
use confluo_store::{ApiError, SecretStore};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

use crate::acp::AcpSession;
use crate::error::{CmdError, CmdResult};

const MAX_OUTPUT_CHARS: usize = 200_000;
const MAX_STDERR_LINES: usize = 40;
const DEFAULT_CLI_TIMEOUT_SECS: u64 = 300;
const TEST_TIMEOUT: Duration = Duration::from_secs(15);

// ---------- Définitions ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentKind {
    /// Agent ACP en stdio (JSON-RPC 2.0 par lignes).
    Acp,
    /// Enveloppe de CLI arbitraire (texte ou NDJSON).
    Cli,
}

/// Commandes d'authentification d'un agent (exécutées via le système).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentAuth {
    /// Commande de vérification (code de sortie 0 = connecté).
    #[serde(default)]
    pub check: Vec<String>,
    /// Commande de connexion à lancer par l'utilisateur.
    #[serde(default)]
    pub login: Vec<String>,
}

/// Format de sortie d'une enveloppe CLI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum CliOutput {
    #[default]
    Text,
    Ndjson,
}

fn allowed_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 32
        && id
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
}

/// `true` si tous les arguments sont sûrs à passer via `cmd /C` (repli Windows).
pub fn args_shell_safe(args: &[String]) -> bool {
    args.iter().all(|a| !bad_command_part(a))
}

fn bad_command_part(s: &str) -> bool {
    // Refuse les opérateurs shell et les sauts de ligne : les arguments sont
    // passés en tableau, jamais via un shell (sauf scripts .cmd/.bat en repli).
    s.contains('\n')
        || s.contains('\r')
        || s.contains('\0')
        || s.chars()
            .any(|c| matches!(c, '|' | '&' | ';' | '<' | '>' | '`'))
        || s.contains("$(")
}

fn validate_command_vec(cmd: &[String], what: &str) -> Result<(), String> {
    if cmd.is_empty() || cmd[0].trim().is_empty() {
        return Err(format!("{what} : commande vide"));
    }
    if cmd.len() > 8 {
        return Err(format!("{what} : trop d'arguments (max 8)"));
    }
    if bad_command_part(&cmd[0]) {
        return Err(format!(
            "{what} : commande invalide (opérateur shell ou saut de ligne interdit)"
        ));
    }
    for part in &cmd[1..] {
        if part.len() > 2000 || part.contains('\n') || part.contains('\r') || part.contains('\0') {
            return Err(format!("{what} : argument invalide (max 2000 caractères)"));
        }
    }
    Ok(())
}

/// Valide une définition d'agent venue de l'interface ou d'un import JSON.
pub fn validate(def: &AgentDefinition) -> Result<(), String> {
    let id = def.id.trim();
    if !allowed_id(id) {
        return Err(
            "identifiant invalide : minuscules, chiffres, '-' et '_' uniquement (max 32)".into(),
        );
    }
    let label = def.label.trim();
    if label.is_empty() || label.chars().count() > 64 {
        return Err("libellé requis (max 64 caractères)".into());
    }
    if def.description.chars().count() > 500 {
        return Err("description trop longue (max 500 caractères)".into());
    }
    let command = def.command.trim();
    if command.is_empty() || command.len() > 300 {
        return Err("commande requise (max 300 caractères)".into());
    }
    if bad_command_part(command) {
        return Err("commande invalide : opérateurs shell et sauts de ligne interdits".into());
    }
    if def.args.len() > 64 {
        return Err("trop d'arguments (max 64)".into());
    }
    for a in &def.args {
        if a.len() > 2000 || a.contains('\n') || a.contains('\r') || a.contains('\0') {
            return Err("argument invalide (max 2000 caractères, sans saut de ligne)".into());
        }
    }
    // Les arguments sont passés en tableau (jamais via un shell) : les
    // opérateurs shell y sont sans effet ; seul le repli `cmd /C` (scripts
    // .cmd/.bat) vérifie leur innocuité au lancement.
    if def.env.len() > 32 {
        return Err("trop de variables d'environnement (max 32)".into());
    }
    for (k, v) in &def.env {
        let mut chars = k.chars();
        let ok_key = chars
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
            && chars.all(|c| c.is_ascii_alphanumeric() || c == '_');
        if !ok_key {
            return Err(format!(
                "nom de variable invalide : « {k} » (lettres, chiffres, _ uniquement)"
            ));
        }
        if v.len() > 4000 || v.contains('\0') || v.contains('\n') || v.contains('\r') {
            return Err(format!(
                "valeur invalide pour la variable {k} (max 4000 caractères, sans saut de ligne)"
            ));
        }
        if let Some(name) = v.strip_prefix("secret:") {
            if !allowed_id(name.trim()) {
                return Err(format!(
                    "référence de secret invalide pour {k} : « secret:<nom> » avec un nom simple"
                ));
            }
        }
    }
    if let Some(auth) = &def.auth {
        if !auth.check.is_empty() {
            validate_command_vec(&auth.check, "vérification d'authentification")?;
        }
        if !auth.login.is_empty() {
            validate_command_vec(&auth.login, "connexion")?;
        }
    }
    if let Some(t) = def.timeout_secs
        && !(1..=3600).contains(&t)
    {
        return Err("délai maximal invalide (1 à 3600 secondes)".into());
    }
    Ok(())
}

/// Définition d'un agent (forme stockée, exportée et envoyée par l'interface).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentDefinition {
    pub id: String,
    pub kind: AgentKind,
    pub label: String,
    #[serde(default)]
    pub description: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub auth: Option<AgentAuth>,
    #[serde(default)]
    pub output: CliOutput,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
}

impl AgentDefinition {
    fn normalize(mut self) -> Self {
        self.id = self.id.trim().to_lowercase();
        self.label = self.label.trim().to_string();
        self.description = self.description.trim().to_string();
        self.command = self.command.trim().to_string();
        if let Some(auth) = &mut self.auth {
            auth.check = auth.check.iter().map(|s| s.trim().to_string()).collect();
            auth.login = auth.login.iter().map(|s| s.trim().to_string()).collect();
            if auth.check.iter().all(|s| s.is_empty()) && auth.login.iter().all(|s| s.is_empty()) {
                self.auth = None;
            } else {
                auth.check.retain(|s| !s.is_empty());
                auth.login.retain(|s| !s.is_empty());
            }
        }
        self
    }

    /// Commande de connexion lisible (affichée dans l'interface).
    pub fn login_command(&self) -> Option<String> {
        let login = self.auth.as_ref()?.login.clone();
        if login.is_empty() {
            return None;
        }
        Some(login.join(" "))
    }
}

/// Vue envoyée à l'interface : définition + présence de la commande.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentView {
    #[serde(flatten)]
    pub definition: AgentDefinition,
    pub installed: bool,
    pub login_command: Option<String>,
}

/// Résultat du bouton « Tester » d'un agent.
#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AgentTestResult {
    pub ok: bool,
    pub summary: String,
    pub details: Vec<String>,
    pub raw: Option<String>,
    pub protocol_version: Option<u64>,
    pub auth_methods: Vec<String>,
    pub installed: bool,
}

/// Compte keyring d'un secret d'agent : `agent:<id>:<nom>`.
pub fn agent_account(id: &str, name: &str) -> String {
    format!("agent:{id}:{name}")
}

/// Cherche une commande dans le PATH (ou un chemin direct).
pub fn find_in_path(command: &str) -> Option<PathBuf> {
    let command = command.trim();
    if command.is_empty() {
        return None;
    }
    let direct = Path::new(command);
    if direct.components().count() > 1 || direct.is_absolute() {
        return direct.is_file().then(|| direct.to_path_buf());
    }
    let path = std::env::var_os("PATH")?;
    let exts: Vec<String> = if cfg!(windows) {
        std::env::var("PATHEXT")
            .unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into())
            .split(';')
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect()
    } else {
        vec![String::new()]
    };
    for dir in std::env::split_paths(&path) {
        let candidate = dir.join(command);
        if candidate.is_file() {
            return Some(candidate);
        }
        if cfg!(windows) && Path::new(command).extension().is_none() {
            for ext in &exts {
                let c = dir.join(format!("{command}{ext}"));
                if c.is_file() {
                    return Some(c);
                }
            }
        }
    }
    None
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

fn config_path(data_dir: &Path) -> PathBuf {
    data_dir.join("agents.json")
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct AgentsFile {
    #[serde(default)]
    agents: Vec<AgentDefinition>,
}

/// Gestionnaire des agents : définitions persistées et sessions ACP actives
/// (une par conversation).
pub struct AgentManager {
    path: PathBuf,
    defs: Mutex<Vec<AgentDefinition>>,
    sessions: tokio::sync::Mutex<HashMap<String, AcpSession>>,
}

impl AgentManager {
    /// Charge `<data_dir>/agents.json` (les définitions invalides sont ignorées).
    pub fn load(data_dir: &Path) -> Self {
        let path = config_path(data_dir);
        let defs = std::fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<AgentsFile>(&raw).ok())
            .map(|f| {
                f.agents
                    .into_iter()
                    .map(AgentDefinition::normalize)
                    .filter(|d| validate(d).is_ok())
                    .collect()
            })
            .unwrap_or_default();
        Self {
            path,
            defs: Mutex::new(defs),
            sessions: tokio::sync::Mutex::new(HashMap::new()),
        }
    }

    /// Gestionnaire en mémoire (tests).
    pub fn in_memory() -> Self {
        Self {
            path: std::env::temp_dir()
                .join(format!("confluo-agents-{}.json", uuid::Uuid::new_v4())),
            defs: Mutex::new(Vec::new()),
            sessions: tokio::sync::Mutex::new(HashMap::new()),
        }
    }

    pub fn list(&self) -> Vec<AgentView> {
        self.defs
            .lock()
            .map(|d| {
                d.iter()
                    .map(|def| AgentView {
                        installed: find_in_path(&def.command).is_some(),
                        login_command: def.login_command(),
                        definition: def.clone(),
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn get(&self, id: &str) -> Option<AgentDefinition> {
        self.defs
            .lock()
            .ok()
            .and_then(|d| d.iter().find(|x| x.id == id).cloned())
    }

    fn persist(&self, defs: &[AgentDefinition]) -> CmdResult<()> {
        if let Some(parent) = self.path.parent()
            && !parent.as_os_str().is_empty()
        {
            std::fs::create_dir_all(parent).map_err(|e| {
                CmdError::new("io", format!("dossier des agents inaccessible : {e}"))
            })?;
        }
        let payload = serde_json::to_string_pretty(&AgentsFile {
            agents: defs.to_vec(),
        })
        .map_err(|e| CmdError::new("internal", e.to_string()))?;
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, payload)
            .map_err(|e| CmdError::new("io", format!("écriture des agents impossible : {e}")))?;
        std::fs::rename(&tmp, &self.path).map_err(|e| {
            CmdError::new("io", format!("enregistrement des agents impossible : {e}"))
        })?;
        Ok(())
    }

    /// Valide, enregistre (remplace l'entrée de même identifiant) et persiste.
    pub fn save(&self, def: AgentDefinition) -> CmdResult<AgentDefinition> {
        let def = def.normalize();
        validate(&def).map_err(CmdError::invalid)?;
        let mut guard = self
            .defs
            .lock()
            .map_err(|_| CmdError::new("internal", "gestionnaire d'agents verrouillé"))?;
        let mut next = guard.clone();
        if let Some(slot) = next.iter_mut().find(|x| x.id == def.id) {
            *slot = def.clone();
        } else {
            next.push(def.clone());
        }
        next.sort_by_key(|a| a.label.to_lowercase());
        self.persist(&next)?;
        *guard = next;
        Ok(def)
    }

    /// Supprime une définition et ferme ses sessions ACP actives.
    pub async fn delete(&self, id: &str) -> CmdResult<()> {
        {
            let mut guard = self
                .defs
                .lock()
                .map_err(|_| CmdError::new("internal", "gestionnaire d'agents verrouillé"))?;
            let next: Vec<AgentDefinition> = guard.iter().filter(|x| x.id != id).cloned().collect();
            if next.len() == guard.len() {
                return Err(CmdError::new("not_found", "agent introuvable"));
            }
            self.persist(&next)?;
            *guard = next;
        }
        self.close_sessions_for(id).await;
        Ok(())
    }

    /// Importe une définition depuis un JSON (sans secret) et l'enregistre.
    pub fn import(&self, raw: &str) -> CmdResult<AgentDefinition> {
        let def: AgentDefinition = serde_json::from_str(raw)
            .map_err(|e| CmdError::invalid(format!("JSON d'agent invalide : {e}")))?;
        self.save(def)
    }

    /// Exporte une définition en JSON lisible (sans secret, ils sont dans le keyring).
    pub fn export(&self, id: &str) -> CmdResult<String> {
        let def = self
            .get(id)
            .ok_or_else(|| CmdError::new("not_found", "agent introuvable"))?;
        serde_json::to_string_pretty(&def).map_err(|e| CmdError::new("internal", e.to_string()))
    }

    /// Résout les variables d'environnement (`secret:<nom>` → trousseau).
    pub async fn resolve_env(
        &self,
        def: &AgentDefinition,
        secrets: &dyn SecretStore,
    ) -> Result<Vec<(String, String)>, String> {
        let mut out = Vec::new();
        for (k, v) in &def.env {
            if let Some(name) = v.strip_prefix("secret:") {
                let account = agent_account(&def.id, name.trim());
                let secret = secrets
                    .get(&account)
                    .await
                    .map_err(|e| format!("trousseau inaccessible : {e}"))?;
                let Some(secret) = secret else {
                    return Err(format!(
                        "secret « {name} » introuvable pour l'agent {} : enregistrez-le dans Réglages → Intégrations",
                        def.id
                    ));
                };
                out.push((k.clone(), secret.expose().to_string()));
            } else {
                out.push((k.clone(), v.clone()));
            }
        }
        Ok(out)
    }

    /// Session ACP d'une conversation : réutilise le processus vivant si même
    /// agent et même dossier, sinon relance et recrée une session.
    pub async fn acp_session(
        &self,
        conversation_id: &str,
        def: &AgentDefinition,
        env: &[(String, String)],
        workspace: &Path,
    ) -> Result<(Arc<crate::acp::AcpConnection>, String), String> {
        let mut sessions = self.sessions.lock().await;
        if let Some(s) = sessions.get(conversation_id) {
            if s.agent_id == def.id && s.workspace == workspace && s.conn.is_alive() {
                return Ok((Arc::clone(&s.conn), s.session_id.clone()));
            }
            let old = sessions.remove(conversation_id);
            if let Some(old) = old {
                old.conn.shutdown().await;
            }
        }
        let conn = crate::acp::connect(def, env).await?;
        let session_id = match conn.new_session(workspace).await {
            Ok(id) => id,
            Err(e) => {
                conn.shutdown().await;
                return Err(e);
            }
        };
        sessions.insert(
            conversation_id.to_string(),
            AcpSession {
                agent_id: def.id.clone(),
                workspace: workspace.to_path_buf(),
                session_id: session_id.clone(),
                conn: Arc::clone(&conn),
            },
        );
        Ok((conn, session_id))
    }

    /// Retire et ferme la session ACP d'une conversation (ex. après un crash).
    pub async fn drop_session(&self, conversation_id: &str) {
        let old = self.sessions.lock().await.remove(conversation_id);
        if let Some(old) = old {
            old.conn.shutdown().await;
        }
    }

    async fn close_sessions_for(&self, agent_id: &str) {
        let mut sessions = self.sessions.lock().await;
        let ids: Vec<String> = sessions
            .iter()
            .filter(|(_, s)| s.agent_id == agent_id)
            .map(|(k, _)| k.clone())
            .collect();
        for id in ids {
            if let Some(s) = sessions.remove(&id) {
                s.conn.shutdown().await;
            }
        }
    }

    /// Ferme tous les processus d'agents (arrêt de l'application).
    pub async fn shutdown(&self) {
        let mut sessions = self.sessions.lock().await;
        for (_, s) in sessions.drain() {
            s.conn.shutdown().await;
        }
    }
}

/// Exécute une commande d'authentification (`auth.check`) et renvoie
/// (succès, sortie combinée).
async fn run_auth_check(cmd: &[String]) -> (bool, String) {
    let Some((program, args)) = cmd.split_first() else {
        return (false, String::new());
    };
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let child = match command.spawn() {
        Ok(c) => c,
        Err(e) => return (false, format!("lancement impossible : {e}")),
    };
    match tokio::time::timeout(TEST_TIMEOUT, child.wait_with_output()).await {
        Ok(Ok(out)) => {
            let mut text = String::from_utf8_lossy(&out.stdout).to_string();
            let err = String::from_utf8_lossy(&out.stderr).to_string();
            if !err.trim().is_empty() {
                if !text.is_empty() {
                    text.push('\n');
                }
                text.push_str(&err);
            }
            (
                out.status.success(),
                clip(&redact::redact(text.trim()), 2000),
            )
        }
        Ok(Err(e)) => (false, format!("exécution impossible : {e}")),
        Err(_) => (false, "délai dépassé".into()),
    }
}

/// Teste une définition : présence de la commande, authentification et, pour
/// ACP, initialisation réelle du protocole (handshake).
pub async fn test_agent(def: &AgentDefinition, secrets: &dyn SecretStore) -> AgentTestResult {
    let def = def.clone().normalize();
    if let Err(e) = validate(&def) {
        return AgentTestResult {
            ok: false,
            summary: e,
            ..Default::default()
        };
    }
    let Some(found) = find_in_path(&def.command) else {
        return AgentTestResult {
            ok: false,
            summary: format!("commande introuvable : {}", def.command),
            details: vec!["Installez l'outil ou indiquez son chemin complet.".into()],
            ..Default::default()
        };
    };
    let mut details = vec![format!("Commande : {}", found.display())];
    let mut raw_parts: Vec<String> = Vec::new();
    // Vérification d'authentification si configurée.
    if let Some(auth) = &def.auth
        && !auth.check.is_empty()
    {
        let (ok, out) = run_auth_check(&auth.check).await;
        details.push(format!(
            "Authentification : {}",
            if ok { "connecté" } else { "non connecté" }
        ));
        if !out.is_empty() {
            raw_parts.push(out.clone());
        }
        if !ok {
            let hint = def
                .login_command()
                .map(|c| format!("Lancez la connexion : {c}"))
                .unwrap_or_else(|| "Configurez l'authentification de l'agent.".into());
            return AgentTestResult {
                ok: false,
                summary: "Agent installé mais non authentifié.".into(),
                details: {
                    details.push(hint);
                    details
                },
                raw: (!raw_parts.is_empty()).then(|| raw_parts.join("\n")),
                installed: true,
                ..Default::default()
            };
        }
    }
    match def.kind {
        AgentKind::Cli => {
            details.push(format!("Sortie : {}", output_label(def.output)));
            AgentTestResult {
                ok: true,
                summary: "Commande trouvée.".into(),
                details,
                raw: (!raw_parts.is_empty()).then(|| raw_parts.join("\n")),
                installed: true,
                ..Default::default()
            }
        }
        AgentKind::Acp => {
            let env = match resolve_env_for_test(&def, secrets).await {
                Ok(e) => e,
                Err(e) => {
                    return AgentTestResult {
                        ok: false,
                        summary: e,
                        details,
                        installed: true,
                        ..Default::default()
                    };
                }
            };
            match crate::acp::connect(&def, &env).await {
                Ok(conn) => {
                    let info = conn.info();
                    let tail = conn.stderr_tail();
                    conn.shutdown().await;
                    details.push(format!(
                        "Protocole ACP : version {}",
                        info.protocol_version.unwrap_or(0)
                    ));
                    if let Some(name) = info.agent_title.clone().or(info.agent_name.clone()) {
                        let version = info
                            .agent_version
                            .as_deref()
                            .map(|v| format!(" {v}"))
                            .unwrap_or_default();
                        details.push(format!("Agent : {name}{version}"));
                    }
                    if !info.auth_methods.is_empty() {
                        details.push(format!(
                            "Méthodes d'authentification : {}",
                            info.auth_methods.join(", ")
                        ));
                    }
                    if !tail.is_empty() {
                        raw_parts.push(tail);
                    }
                    AgentTestResult {
                        ok: true,
                        summary: "Connexion ACP réussie.".into(),
                        details,
                        raw: (!raw_parts.is_empty()).then(|| raw_parts.join("\n")),
                        protocol_version: info.protocol_version,
                        auth_methods: info.auth_methods,
                        installed: true,
                    }
                }
                Err(e) => AgentTestResult {
                    ok: false,
                    summary: clip(&redact::redact(&e), 400),
                    details,
                    raw: Some(clip(&redact::redact(&e), 2000)),
                    installed: true,
                    ..Default::default()
                },
            }
        }
    }
}

fn output_label(o: CliOutput) -> &'static str {
    match o {
        CliOutput::Text => "texte brut",
        CliOutput::Ndjson => "NDJSON",
    }
}

async fn resolve_env_for_test(
    def: &AgentDefinition,
    secrets: &dyn SecretStore,
) -> Result<Vec<(String, String)>, String> {
    let mut out = Vec::new();
    for (k, v) in &def.env {
        if let Some(name) = v.strip_prefix("secret:") {
            let account = agent_account(&def.id, name.trim());
            let secret = secrets
                .get(&account)
                .await
                .map_err(|e| format!("trousseau inaccessible : {e}"))?;
            let Some(secret) = secret else {
                return Err(format!(
                    "secret « {name} » introuvable pour l'agent {}",
                    def.id
                ));
            };
            out.push((k.clone(), secret.expose().to_string()));
        } else {
            out.push((k.clone(), v.clone()));
        }
    }
    Ok(out)
}

// ---------- Tour d'agent (ACP ou enveloppe CLI) ----------

use std::time::Instant as StdInstant;

use confluo_core::{ChatChunk, ContentBlock, Role};
use confluo_store::{MessageStatus, NewMessage, Store};

use crate::chat::{ChatEvents, ChunkEvent, DoneEvent};
use crate::code::{
    ApprovalDecision, ApprovalLevel, ApprovalRequest, ApprovalSink, CodeEvent, CodeEventSink,
    CodeRuntime, TodoItem,
};

/// Exécution d'un tour d'agent externe dans une conversation du mode Code.
pub struct AgentTurn {
    pub store: Store,
    pub events: Arc<dyn ChatEvents>,
    pub sink: Arc<dyn CodeEventSink>,
    pub runtime: Arc<CodeRuntime>,
    pub approvals: Arc<dyn ApprovalSink>,
    pub agents: Arc<AgentManager>,
    pub secrets: Arc<dyn SecretStore>,
    pub definition: AgentDefinition,
    pub conversation_id: String,
    pub workspace: PathBuf,
    pub model: Option<String>,
    pub parent_id: String,
    pub text: String,
    pub approval_level: ApprovalLevel,
    pub cancel: tokio_util::sync::CancellationToken,
}

struct TurnOutcome {
    status: MessageStatus,
    error: Option<ApiError>,
    content: Vec<ContentBlock>,
}

fn append_text(blocks: &mut Vec<ContentBlock>, text: &str) {
    if let Some(ContentBlock::Text { text: t }) = blocks.last_mut() {
        t.push_str(text);
    } else {
        blocks.push(ContentBlock::text(text));
    }
}

fn append_thinking(blocks: &mut Vec<ContentBlock>, text: &str) {
    if let Some(ContentBlock::Thinking { text: t, .. }) = blocks.last_mut() {
        t.push_str(text);
    } else {
        blocks.push(ContentBlock::Thinking {
            text: text.to_string(),
            signature: None,
        });
    }
}

/// Texte d'un bloc de contenu ACP (`{"type":"text","text":"…"}`).
fn content_text(v: Option<&Value>) -> Option<String> {
    let v = v?;
    if v.get("type").and_then(Value::as_str) == Some("text") {
        return v.get("text").and_then(Value::as_str).map(str::to_string);
    }
    None
}

fn raw_output_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        other => serde_json::to_string(other).unwrap_or_default(),
    }
}

impl AgentTurn {
    pub async fn run(self) {
        let def = self.definition.clone();
        let model_label = format!("agent/{}", def.id);
        let env = match self.agents.resolve_env(&def, self.secrets.as_ref()).await {
            Ok(e) => e,
            Err(e) => {
                self.fail_early(&model_label, &e).await;
                return;
            }
        };
        let assistant = match self
            .store
            .insert_message(NewMessage {
                conversation_id: self.conversation_id.clone(),
                parent_id: Some(self.parent_id.clone()),
                role: Role::Assistant,
                content: Vec::new(),
                model: Some(model_label.clone()),
                status: MessageStatus::Streaming,
            })
            .await
        {
            Ok(m) => m,
            Err(e) => {
                tracing::error!(error = %e, "insertion du message assistant impossible");
                return;
            }
        };
        let outcome = match def.kind {
            AgentKind::Acp => self.run_acp(&def, &assistant.id, &env).await,
            AgentKind::Cli => self.run_cli(&def, &assistant.id, &env).await,
        };
        if let Err(e) = self
            .store
            .finish_message(
                &assistant.id,
                outcome.status,
                outcome.error.as_ref(),
                None,
                Some(&outcome.content),
            )
            .await
        {
            tracing::error!(error = %e, "sauvegarde finale du message d'agent impossible");
        }
        let reason = match outcome.status {
            MessageStatus::Complete => "done",
            MessageStatus::Cancelled => "cancelled",
            _ => "error",
        };
        self.events.done(DoneEvent {
            conversation_id: self.conversation_id.clone(),
            message_id: assistant.id.clone(),
            status: outcome.status,
            error: outcome.error,
            usage: None,
            model: model_label,
        });
        self.sink.event(CodeEvent::Finished {
            conversation_id: self.conversation_id.clone(),
            reason: reason.to_string(),
        });
    }

    async fn fail_early(&self, model_label: &str, message: &str) {
        let message = redact::redact(message);
        let error = ApiError {
            code: "agent_error".into(),
            message: message.clone(),
        };
        let node = match self
            .store
            .insert_message(NewMessage {
                conversation_id: self.conversation_id.clone(),
                parent_id: Some(self.parent_id.clone()),
                role: Role::Assistant,
                content: vec![ContentBlock::text(message)],
                model: Some(model_label.to_string()),
                status: MessageStatus::Error,
            })
            .await
        {
            Ok(m) => m,
            Err(e) => {
                tracing::error!(error = %e, "message d'erreur d'agent non enregistré");
                return;
            }
        };
        let _ = self
            .store
            .finish_message(&node.id, MessageStatus::Error, Some(&error), None, None)
            .await;
        self.events.done(DoneEvent {
            conversation_id: self.conversation_id.clone(),
            message_id: node.id,
            status: MessageStatus::Error,
            error: Some(error),
            usage: None,
            model: model_label.to_string(),
        });
        self.sink.event(CodeEvent::Finished {
            conversation_id: self.conversation_id.clone(),
            reason: "error".into(),
        });
    }

    async fn run_acp(
        &self,
        def: &AgentDefinition,
        assistant_id: &str,
        env: &[(String, String)],
    ) -> TurnOutcome {
        let (conn, session_id) = match self
            .agents
            .acp_session(&self.conversation_id, def, env, &self.workspace)
            .await
        {
            Ok(x) => x,
            Err(e) => {
                return TurnOutcome {
                    status: MessageStatus::Error,
                    error: Some(ApiError {
                        code: "agent_error".into(),
                        message: redact::redact(&e),
                    }),
                    content: Vec::new(),
                };
            }
        };
        let mut handler = AcpTurnHandler::new(self, assistant_id);
        let result = conn
            .prompt(&session_id, &self.text, &mut handler, self.cancel.clone())
            .await;
        let (status, error) = match result {
            Ok(stop) if stop == "cancelled" || self.cancel.is_cancelled() => {
                (MessageStatus::Cancelled, None)
            }
            Ok(_) => (MessageStatus::Complete, None),
            Err(_) if self.cancel.is_cancelled() => (MessageStatus::Cancelled, None),
            Err(e) => {
                if !conn.is_alive() {
                    self.agents.drop_session(&self.conversation_id).await;
                }
                (
                    MessageStatus::Error,
                    Some(ApiError {
                        code: "agent_error".into(),
                        message: redact::redact(&e),
                    }),
                )
            }
        };
        let content = handler.blocks.clone();
        if !handler.results.is_empty()
            && let Err(e) = self
                .store
                .insert_message(NewMessage {
                    conversation_id: self.conversation_id.clone(),
                    parent_id: Some(assistant_id.to_string()),
                    role: Role::Tool,
                    content: handler.results.clone(),
                    model: None,
                    status: MessageStatus::Complete,
                })
                .await
        {
            tracing::warn!(error = %e, "résultats d'outils ACP non enregistrés");
        }
        TurnOutcome {
            status,
            error,
            content,
        }
    }

    async fn run_cli(
        &self,
        def: &AgentDefinition,
        assistant_id: &str,
        env: &[(String, String)],
    ) -> TurnOutcome {
        let model = self.model.clone().unwrap_or_default();
        let cwd = self
            .workspace
            .display()
            .to_string()
            .trim_start_matches(r"\?\")
            .to_string();
        let has_prompt_arg = def.args.iter().any(|a| a.contains("{prompt}"));
        let args: Vec<String> = def
            .args
            .iter()
            .map(|a| {
                a.replace("{prompt}", &self.text)
                    .replace("{cwd}", &cwd)
                    .replace("{model}", &model)
            })
            .collect();
        let mut command = Command::new(def.command.trim());
        command.args(&args);
        for (k, v) in env {
            command.env(k, v);
        }
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let mut child = match command.spawn() {
            Ok(c) => c,
            Err(e) if cfg!(windows) && e.kind() == std::io::ErrorKind::NotFound => {
                if !args_shell_safe(&args) {
                    return TurnOutcome {
                        status: MessageStatus::Error,
                        error: Some(ApiError {
                            code: "agent_error".into(),
                            message: "arguments incompatibles avec le lancement via cmd /C (opérateur shell) : utilisez un exécutable direct ou retirez l'opérateur".into(),
                        }),
                        content: Vec::new(),
                    };
                }
                let mut cmd = Command::new("cmd");
                cmd.arg("/C").arg(def.command.trim()).args(&args);
                for (k, v) in env {
                    cmd.env(k, v);
                }
                cmd.stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .kill_on_drop(true);
                match cmd.spawn() {
                    Ok(c) => c,
                    Err(e2) => {
                        return TurnOutcome {
                            status: MessageStatus::Error,
                            error: Some(ApiError {
                                code: "agent_error".into(),
                                message: format!("lancement de l'agent impossible : {e2}"),
                            }),
                            content: Vec::new(),
                        };
                    }
                }
            }
            Err(e) => {
                return TurnOutcome {
                    status: MessageStatus::Error,
                    error: Some(ApiError {
                        code: "agent_error".into(),
                        message: format!("lancement de l'agent impossible : {e}"),
                    }),
                    content: Vec::new(),
                };
            }
        };
        // Prompt par stdin si aucun jeton {prompt} dans les arguments.
        if let Some(mut stdin) = child.stdin.take() {
            let text = self.text.clone();
            tokio::spawn(async move {
                if !has_prompt_arg {
                    let _ = stdin.write_all(text.as_bytes()).await;
                    let _ = stdin.write_all(b"\n").await;
                }
                let _ = stdin.shutdown().await;
            });
        }
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let stderr_task = tokio::spawn(async move {
            let mut tail: Vec<String> = Vec::new();
            if let Some(err) = stderr {
                let mut lines = BufReader::new(err).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    if tail.len() >= MAX_STDERR_LINES {
                        tail.remove(0);
                    }
                    tail.push(clip(&line, 400));
                }
            }
            tail.join("\n")
        });
        let secs = def.timeout_secs.unwrap_or(DEFAULT_CLI_TIMEOUT_SECS);
        let deadline = tokio::time::Instant::now() + Duration::from_secs(secs);
        let mut blocks: Vec<ContentBlock> = Vec::new();
        let mut text_out = String::new();
        let mut cli_error: Option<String> = None;
        let mut cancelled = false;
        let mut timed_out = false;
        let mut read_error: Option<String> = None;
        if let Some(stdout) = stdout {
            let mut lines = BufReader::new(stdout).lines();
            loop {
                tokio::select! {
                    biased;
                    () = self.cancel.cancelled() => {
                        cancelled = true;
                        let _ = child.kill().await;
                        break;
                    }
                    () = tokio::time::sleep_until(deadline) => {
                        timed_out = true;
                        let _ = child.kill().await;
                        break;
                    }
                    line = lines.next_line() => {
                        match line {
                            Ok(Some(line)) => {
                                match def.output {
                                    CliOutput::Text => {
                                        let piece = format!("{line}\n");
                                        text_out.push_str(&piece);
                                        append_text(&mut blocks, &piece);
                                        self.events.chunk(ChunkEvent {
                                            conversation_id: self.conversation_id.clone(),
                                            message_id: assistant_id.to_string(),
                                            chunk: ChatChunk::TextDelta { text: piece },
                                        });
                                    }
                                    CliOutput::Ndjson => {
                                        if let Ok(v) = serde_json::from_str::<Value>(line.trim()) {
                                            if v.get("type").and_then(Value::as_str) == Some("error") {
                                                cli_error = Some(
                                                    v.get("message")
                                                        .and_then(Value::as_str)
                                                        .unwrap_or("erreur signalée par l'agent")
                                                        .to_string(),
                                                );
                                            } else if let Some(piece) = v
                                                .get("text")
                                                .or_else(|| v.get("delta"))
                                                .or_else(|| v.get("content"))
                                                .and_then(Value::as_str)
                                            {
                                                text_out.push_str(piece);
                                                append_text(&mut blocks, piece);
                                                self.events.chunk(ChunkEvent {
                                                    conversation_id: self.conversation_id.clone(),
                                                    message_id: assistant_id.to_string(),
                                                    chunk: ChatChunk::TextDelta { text: piece.to_string() },
                                                });
                                            }
                                        } else {
                                            let piece = format!("{line}\n");
                                            text_out.push_str(&piece);
                                            append_text(&mut blocks, &piece);
                                        }
                                    }
                                }
                                if text_out.len() > MAX_OUTPUT_CHARS {
                                    append_text(&mut blocks, "\n(sortie tronquée)\n");
                                    let _ = child.kill().await;
                                    break;
                                }
                            }
                            Ok(None) => break,
                            Err(e) => {
                                read_error = Some(format!("lecture de la sortie impossible : {e}"));
                                break;
                            }
                        }
                    }
                }
            }
        }
        let status = child.wait().await;
        let stderr_tail = stderr_task.await.unwrap_or_default();
        let exit_ok = status.as_ref().map(|s| s.success()).unwrap_or(false);
        let exit_code = status.as_ref().ok().and_then(|s| s.code());
        let (msg_status, error) = if cancelled || self.cancel.is_cancelled() {
            (MessageStatus::Cancelled, None)
        } else if timed_out {
            (
                MessageStatus::Error,
                Some(ApiError {
                    code: "agent_timeout".into(),
                    message: format!("délai dépassé ({secs} s) : l'agent n'a pas terminé"),
                }),
            )
        } else if let Some(message) = cli_error {
            (
                MessageStatus::Error,
                Some(ApiError {
                    code: "agent_error".into(),
                    message: redact::redact(&message),
                }),
            )
        } else if let Some(message) = read_error {
            (
                MessageStatus::Error,
                Some(ApiError {
                    code: "agent_error".into(),
                    message,
                }),
            )
        } else if !exit_ok {
            let code_txt = exit_code
                .map(|c| c.to_string())
                .unwrap_or_else(|| "?".into());
            let detail = if !stderr_tail.trim().is_empty() {
                clip(stderr_tail.trim(), 600)
            } else {
                clip(text_out.trim(), 600)
            };
            let message = if detail.is_empty() {
                format!("code de sortie {code_txt}")
            } else {
                format!("code de sortie {code_txt} : {detail}")
            };
            (
                MessageStatus::Error,
                Some(ApiError {
                    code: "agent_error".into(),
                    message: redact::redact(&message),
                }),
            )
        } else {
            (MessageStatus::Complete, None)
        };
        TurnOutcome {
            status: msg_status,
            error,
            content: blocks,
        }
    }
}

struct ToolMeta {
    name: String,
    result_slot: Option<usize>,
    ended: bool,
}

/// Gestionnaire ACP d'un tour : convertit les mises à jour de l'agent en
/// blocs de contenu Confluo, événements typés et demandes de permission.
struct AcpTurnHandler {
    store: Store,
    events: Arc<dyn ChatEvents>,
    sink: Arc<dyn CodeEventSink>,
    runtime: Arc<CodeRuntime>,
    approvals: Arc<dyn ApprovalSink>,
    conversation_id: String,
    workspace: PathBuf,
    agent_id: String,
    approval_level: ApprovalLevel,
    message_id: String,
    cancel: tokio_util::sync::CancellationToken,
    blocks: Vec<ContentBlock>,
    results: Vec<ContentBlock>,
    tool_index: u32,
    tools: HashMap<String, ToolMeta>,
    started: StdInstant,
}

impl AcpTurnHandler {
    fn new(turn: &AgentTurn, message_id: &str) -> Self {
        Self {
            store: turn.store.clone(),
            events: Arc::clone(&turn.events),
            sink: Arc::clone(&turn.sink),
            runtime: Arc::clone(&turn.runtime),
            approvals: Arc::clone(&turn.approvals),
            conversation_id: turn.conversation_id.clone(),
            workspace: turn.workspace.clone(),
            agent_id: turn.definition.id.clone(),
            approval_level: turn.approval_level,
            message_id: message_id.to_string(),
            cancel: turn.cancel.clone(),
            blocks: Vec::new(),
            results: Vec::new(),
            tool_index: 0,
            tools: HashMap::new(),
            started: StdInstant::now(),
        }
    }

    fn emit_chunk(&self, chunk: ChatChunk) {
        self.events.chunk(ChunkEvent {
            conversation_id: self.conversation_id.clone(),
            message_id: self.message_id.clone(),
            chunk,
        });
    }

    fn push_text(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        append_text(&mut self.blocks, text);
        self.emit_chunk(ChatChunk::TextDelta {
            text: text.to_string(),
        });
    }

    fn push_thinking(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        append_thinking(&mut self.blocks, text);
        self.emit_chunk(ChatChunk::ThinkingDelta {
            text: text.to_string(),
        });
    }

    fn on_tool_call(&mut self, update: &Value) {
        let Some(id) = update
            .get("toolCallId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
        else {
            return;
        };
        if self.tools.contains_key(&id) {
            return;
        }
        let title = update
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("Outil")
            .to_string();
        let name = update
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .or_else(|| update.get("kind").and_then(Value::as_str))
            .unwrap_or("agent_tool")
            .to_string();
        let input = json!({
            "title": title,
            "kind": update.get("kind").cloned().unwrap_or(Value::Null),
            "rawInput": update.get("rawInput").cloned().unwrap_or(Value::Null),
            "locations": update.get("locations").cloned().unwrap_or(Value::Null),
        });
        let index = self.tool_index;
        self.tool_index += 1;
        self.blocks.push(ContentBlock::ToolUse {
            id: id.clone(),
            name: name.clone(),
            input: input.clone(),
        });
        self.emit_chunk(ChatChunk::ToolCallDelta {
            index,
            id: Some(id.clone()),
            name: Some(name.clone()),
            arguments_delta: input.to_string(),
        });
        self.sink.event(CodeEvent::ToolStart {
            conversation_id: self.conversation_id.clone(),
            message_id: self.message_id.clone(),
            tool_use_id: id.clone(),
            name: name.clone(),
            input,
        });
        self.tools.insert(
            id,
            ToolMeta {
                name,
                result_slot: None,
                ended: false,
            },
        );
    }

    async fn on_tool_update(&mut self, update: &Value) {
        let Some(id) = update
            .get("toolCallId")
            .and_then(Value::as_str)
            .map(str::to_string)
        else {
            return;
        };
        let status = update
            .get("status")
            .and_then(Value::as_str)
            .map(str::to_string);
        let mut parts: Vec<String> = Vec::new();
        let mut diffs: Vec<(String, String, String)> = Vec::new();
        if let Some(items) = update.get("content").and_then(Value::as_array) {
            for item in items {
                match item.get("type").and_then(Value::as_str) {
                    Some("content") => {
                        if let Some(t) = content_text(item.get("content")) {
                            parts.push(t);
                        }
                    }
                    Some("diff") => {
                        let path = item
                            .get("path")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let old = item
                            .get("oldText")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let new = item
                            .get("newText")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        diffs.push((path, old, new));
                    }
                    _ => {}
                }
            }
        }
        if let Some(out) = update.get("rawOutput") {
            let t = raw_output_text(out);
            if !t.trim().is_empty() {
                parts.push(t);
            }
        }
        for (path, old, new) in diffs {
            if path.is_empty() {
                continue;
            }
            let d = crate::textdiff::line_diff(&old, &new);
            let payload = json!({
                "path": path,
                "added": d.added,
                "removed": d.removed,
                "diff": d.unified,
            });
            if let Err(e) = self
                .store
                .log_code_event(
                    &self.conversation_id,
                    Some(&self.message_id),
                    "edit",
                    &payload,
                )
                .await
            {
                tracing::warn!(error = %e, "événement d'édition ACP non enregistré");
            }
            self.sink.event(CodeEvent::Edit {
                conversation_id: self.conversation_id.clone(),
                message_id: self.message_id.clone(),
                path,
                added: d.added,
                removed: d.removed,
                diff: d.unified,
            });
        }
        let final_status = matches!(status.as_deref(), Some("completed" | "failed"));
        if parts.is_empty() && !final_status {
            return;
        }
        let content = parts.join("\n");
        let is_error = status.as_deref() == Some("failed");
        let Some(name) = self.tools.get(&id).map(|m| m.name.clone()) else {
            return;
        };
        let slot = self.tools.get(&id).and_then(|m| m.result_slot);
        let result_index = match slot {
            Some(i) => {
                self.results[i] = ContentBlock::ToolResult {
                    tool_use_id: id.clone(),
                    content: content.clone(),
                    is_error,
                };
                i
            }
            None => {
                let i = self.results.len();
                self.results.push(ContentBlock::ToolResult {
                    tool_use_id: id.clone(),
                    content: content.clone(),
                    is_error,
                });
                i
            }
        };
        let mut emit_end = false;
        if let Some(meta) = self.tools.get_mut(&id) {
            meta.result_slot = Some(result_index);
            if final_status && !meta.ended {
                meta.ended = true;
                emit_end = true;
            }
        }
        if emit_end {
            self.sink.event(CodeEvent::ToolEnd {
                conversation_id: self.conversation_id.clone(),
                message_id: self.message_id.clone(),
                tool_use_id: id,
                name,
                is_error,
                duration_ms: self.started.elapsed().as_millis() as u64,
                output_preview: clip(&content.replace('\n', " "), 200),
            });
        }
    }

    async fn on_plan(&mut self, update: &Value) {
        let entries = update
            .get("entries")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let todos: Vec<TodoItem> = entries
            .iter()
            .filter_map(|e| {
                let content = e.get("content")?.as_str()?.to_string();
                let status = match e.get("status").and_then(Value::as_str) {
                    Some("completed") => "completed",
                    Some("in_progress") => "in_progress",
                    _ => "pending",
                };
                Some(TodoItem {
                    content,
                    status: status.to_string(),
                })
            })
            .collect();
        if todos.is_empty() {
            return;
        }
        let payload = json!({"todos": todos});
        if let Err(e) = self
            .store
            .log_code_event(
                &self.conversation_id,
                Some(&self.message_id),
                "todos",
                &payload,
            )
            .await
        {
            tracing::warn!(error = %e, "plan ACP non enregistré");
        }
        self.sink.event(CodeEvent::Todos {
            conversation_id: self.conversation_id.clone(),
            message_id: self.message_id.clone(),
            todos,
        });
    }

    async fn ask_permission(
        &self,
        kind: &str,
        title: &str,
        summary: &str,
    ) -> Option<ApprovalDecision> {
        let key = format!(
            "{}|agent:{}:{}",
            self.workspace.display(),
            self.agent_id,
            if kind.is_empty() { title } else { kind }
        );
        if self.runtime.approvals.is_always(&key) {
            return Some(ApprovalDecision::Always);
        }
        let (request_id, rx) = self.runtime.approvals.request(&self.conversation_id, &key);
        self.approvals.approval(ApprovalRequest {
            request_id: request_id.clone(),
            conversation_id: self.conversation_id.clone(),
            tool: format!(
                "agent:{} · {}",
                self.agent_id,
                if kind.is_empty() { "outil" } else { kind }
            ),
            summary: summary.to_string(),
        });
        tokio::select! {
            biased;
            () = self.cancel.cancelled() => {
                self.runtime
                    .approvals
                    .resolve(&request_id, ApprovalDecision::Deny, None);
                None
            }
            decision = rx => decision.ok().map(|(d, _)| d),
        }
    }
}

fn option_id(options: &Value, kinds: &[&str]) -> Option<String> {
    let list = options.as_array()?;
    for wanted in kinds {
        if let Some(found) = list.iter().find_map(|o| {
            if o.get("kind").and_then(Value::as_str) == Some(*wanted) {
                o.get("optionId")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            } else {
                None
            }
        }) {
            return Some(found);
        }
    }
    let prefix = kinds
        .first()
        .and_then(|w| w.split('_').next())
        .unwrap_or("");
    list.iter().find_map(|o| {
        let kind = o.get("kind").and_then(Value::as_str).unwrap_or("");
        if kind.starts_with(prefix) {
            o.get("optionId")
                .and_then(Value::as_str)
                .map(str::to_string)
        } else {
            None
        }
    })
}

#[async_trait::async_trait]
impl crate::acp::AcpHandler for AcpTurnHandler {
    async fn on_update(&mut self, update: &Value) -> Result<(), String> {
        let kind = update
            .get("sessionUpdate")
            .and_then(Value::as_str)
            .unwrap_or("");
        match kind {
            "agent_message_chunk" => {
                if let Some(text) = content_text(update.get("content")) {
                    self.push_text(&text);
                }
            }
            "agent_thought_chunk" => {
                if let Some(text) = content_text(update.get("content")) {
                    self.push_thinking(&text);
                }
            }
            "tool_call" => self.on_tool_call(update),
            "tool_call_update" => self.on_tool_update(update).await,
            "plan" => self.on_plan(update).await,
            other => {
                tracing::debug!(kind = other, "mise à jour ACP ignorée");
            }
        }
        Ok(())
    }

    async fn on_permission(&mut self, params: &Value) -> Option<String> {
        let tool_call = params.get("toolCall").cloned().unwrap_or(Value::Null);
        let title = tool_call
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("Action de l'agent")
            .to_string();
        let kind = tool_call
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or("other")
            .to_string();
        let options = params.get("options").cloned().unwrap_or(Value::Null);
        let allow_once = option_id(&options, &["allow_once", "allow_always"]);
        let allow_always = option_id(&options, &["allow_always", "allow_once"]);
        let reject_once = option_id(&options, &["reject_once", "reject_always"]);
        let detail = tool_call
            .get("rawInput")
            .and_then(|r| {
                r.get("command")
                    .or_else(|| r.get("path"))
                    .or_else(|| r.get("file_path"))
                    .or_else(|| r.get("url"))
                    .or_else(|| r.get("query"))
                    .and_then(Value::as_str)
            })
            .map(str::to_string);
        let summary = match detail {
            Some(d) => format!("{title} · {}", clip(&d, 160)),
            None => title.clone(),
        };
        let dangerous = {
            let text = tool_call
                .get("rawInput")
                .and_then(|r| r.get("command"))
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| title.clone());
            crate::code::is_dangerous_command(&text)
        };
        let is_write = matches!(kind.as_str(), "edit" | "delete" | "move");
        let is_exec = kind == "execute";
        let read_only = matches!(kind.as_str(), "read" | "search" | "think" | "fetch");
        match self.approval_level {
            ApprovalLevel::Bypass => allow_always.or(allow_once),
            ApprovalLevel::Plan => {
                if read_only {
                    allow_once.or(allow_always)
                } else {
                    reject_once
                }
            }
            ApprovalLevel::Auto => {
                if read_only || ((is_write || is_exec) && !dangerous) {
                    allow_once.or(allow_always)
                } else {
                    match self.ask_permission(&kind, &title, &summary).await {
                        Some(ApprovalDecision::Allow) => allow_once.or(allow_always),
                        Some(ApprovalDecision::Always) => allow_always.or(allow_once),
                        Some(ApprovalDecision::Deny) => reject_once,
                        None => None,
                    }
                }
            }
            ApprovalLevel::AcceptEdits => {
                if is_write && !dangerous {
                    allow_once.or(allow_always)
                } else {
                    match self.ask_permission(&kind, &title, &summary).await {
                        Some(ApprovalDecision::Allow) => allow_once.or(allow_always),
                        Some(ApprovalDecision::Always) => allow_always.or(allow_once),
                        Some(ApprovalDecision::Deny) => reject_once,
                        None => None,
                    }
                }
            }
            ApprovalLevel::Manual => match self.ask_permission(&kind, &title, &summary).await {
                Some(ApprovalDecision::Allow) => allow_once.or(allow_always),
                Some(ApprovalDecision::Always) => allow_always.or(allow_once),
                Some(ApprovalDecision::Deny) => reject_once,
                None => None,
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::{ChunkEvent as CChunkEvent, DoneEvent as CDoneEvent, TitleEvent};
    use crate::code::ApprovalBroker;

    #[derive(Default)]
    struct MemSecrets(Mutex<HashMap<String, String>>);

    #[async_trait::async_trait]
    impl SecretStore for MemSecrets {
        async fn get(
            &self,
            account: &str,
        ) -> Result<Option<confluo_core::Secret>, confluo_store::StoreError> {
            Ok(self
                .0
                .lock()
                .ok()
                .and_then(|m| m.get(account).cloned())
                .map(confluo_core::Secret::new))
        }
        async fn set(&self, account: &str, value: &str) -> Result<(), confluo_store::StoreError> {
            if let Ok(mut m) = self.0.lock() {
                m.insert(account.to_string(), value.to_string());
            }
            Ok(())
        }
        async fn delete(&self, account: &str) -> Result<(), confluo_store::StoreError> {
            if let Ok(mut m) = self.0.lock() {
                m.remove(account);
            }
            Ok(())
        }
    }

    #[derive(Default)]
    struct CollectEvents {
        chunks: Mutex<Vec<ChatChunk>>,
        done: Mutex<Option<CDoneEvent>>,
    }

    impl ChatEvents for CollectEvents {
        fn chunk(&self, e: CChunkEvent) {
            if let Ok(mut c) = self.chunks.lock() {
                c.push(e.chunk);
            }
        }
        fn done(&self, e: CDoneEvent) {
            if let Ok(mut d) = self.done.lock() {
                *d = Some(e);
            }
        }
        fn title(&self, _e: TitleEvent) {}
    }

    #[derive(Default)]
    struct CollectSink {
        kinds: Mutex<Vec<String>>,
        finished: Mutex<Option<String>>,
    }

    impl CodeEventSink for CollectSink {
        fn event(&self, e: CodeEvent) {
            let kind = match &e {
                CodeEvent::ToolStart { .. } => "tool_start",
                CodeEvent::ToolProgress { .. } => "tool_progress",
                CodeEvent::ToolEnd { .. } => "tool_end",
                CodeEvent::Edit { .. } => "edit",
                CodeEvent::Todos { .. } => "todos",
                CodeEvent::Checkpoint { .. } => "checkpoint",
                CodeEvent::Queue { .. } => "queue",
                CodeEvent::Finished { reason, .. } => {
                    if let Ok(mut f) = self.finished.lock() {
                        *f = Some(reason.clone());
                    }
                    "finished"
                }
            };
            if let Ok(mut v) = self.kinds.lock() {
                v.push(kind.to_string());
            }
        }
    }

    struct FixedApprovals {
        broker: Arc<ApprovalBroker>,
        decision: ApprovalDecision,
        requests: Mutex<Vec<ApprovalRequest>>,
    }

    impl ApprovalSink for FixedApprovals {
        fn approval(&self, e: ApprovalRequest) {
            if let Ok(mut r) = self.requests.lock() {
                r.push(e.clone());
            }
            self.broker.resolve(&e.request_id, self.decision, None);
        }
    }

    fn tmp_dir(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("confluo-agent-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("dossier temporaire");
        dir
    }

    fn command_exists(cmd: &str) -> bool {
        std::process::Command::new(cmd)
            .arg("--version")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }

    fn valid_def() -> AgentDefinition {
        AgentDefinition {
            id: "demo".into(),
            kind: AgentKind::Cli,
            label: "Démo".into(),
            description: String::new(),
            command: "node".into(),
            args: vec!["-e".into(), "console.log('ok')".into()],
            env: BTreeMap::new(),
            auth: None,
            output: CliOutput::Text,
            timeout_secs: None,
        }
    }

    #[test]
    fn validation_rejects_bad_definitions() {
        assert!(validate(&valid_def()).is_ok());
        let mut bad = valid_def();
        bad.id = "Agent X".into();
        assert!(validate(&bad).is_err());
        let mut bad = valid_def();
        bad.command = "node & calc".into();
        assert!(validate(&bad).is_err());
        let mut bad = valid_def();
        bad.env.insert("1BAD".into(), "x".into());
        assert!(validate(&bad).is_err());
        let mut bad = valid_def();
        bad.env.insert("API_KEY".into(), "secret:a b".into());
        assert!(validate(&bad).is_err());
        let mut bad = valid_def();
        bad.args.push("a\nb".into());
        assert!(validate(&bad).is_err());
        let mut bad = valid_def();
        bad.timeout_secs = Some(0);
        assert!(validate(&bad).is_err());
        let mut bad = valid_def();
        bad.label = "   ".into();
        assert!(validate(&bad).is_err());
    }

    #[test]
    fn save_export_import_roundtrip_and_invalid_import() {
        let dir = tmp_dir("store");
        let manager = AgentManager::load(&dir);
        let saved = manager.save(valid_def()).expect("enregistrement");
        assert_eq!(saved.id, "demo");
        assert!(dir.join("agents.json").is_file());
        // Rechargement depuis le disque.
        let reloaded = AgentManager::load(&dir);
        let list = reloaded.list();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].definition.label, "Démo");
        // Export / import dans un autre gestionnaire.
        let exported = reloaded.export("demo").expect("export");
        assert!(!exported.contains("secret"));
        let other = AgentManager::load(&tmp_dir("other"));
        let imported = other.import(&exported).expect("import");
        assert_eq!(imported, saved);
        // JSON invalides : refusés.
        assert!(other.import("{ not json").is_err());
        assert!(
            other
                .import(r#"{"id":"x","kind":"cli","label":"X","command":"node","inconnu":true}"#)
                .is_err()
        );
        assert!(
            other
                .import(r#"{"id":"x","kind":"magique","label":"X","command":"node"}"#)
                .is_err()
        );
    }

    #[test]
    fn secret_env_values_are_not_returned_by_export() {
        let manager = AgentManager::load(&tmp_dir("env"));
        let mut def = valid_def();
        def.env.insert("API_KEY".into(), "secret:token".into());
        manager.save(def).expect("enregistrement");
        let exported = manager.export("demo").expect("export");
        assert!(exported.contains("secret:token"));
        assert_eq!(agent_account("demo", "token"), "agent:demo:token");
    }

    async fn harness(
        tag: &str,
    ) -> (
        Store,
        String,
        PathBuf,
        Arc<AgentManager>,
        Arc<CodeRuntime>,
        Arc<CollectEvents>,
        Arc<CollectSink>,
        Arc<MemSecrets>,
    ) {
        let dir = tmp_dir(tag);
        let ws = dir.join("ws");
        std::fs::create_dir_all(&ws).expect("ws");
        let store = Store::open_in_memory().await.expect("store");
        let conv = store
            .create_conversation(Some("agent/test"))
            .await
            .expect("conv")
            .id;
        let manager = Arc::new(AgentManager::load(&dir.join("data")));
        (
            store,
            conv,
            ws,
            manager,
            Arc::new(CodeRuntime::new()),
            Arc::new(CollectEvents::default()),
            Arc::new(CollectSink::default()),
            Arc::new(MemSecrets(Mutex::new(HashMap::new()))),
        )
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_agent(
        store: &Store,
        conv: &str,
        ws: &Path,
        manager: &Arc<AgentManager>,
        runtime: &Arc<CodeRuntime>,
        events: &Arc<CollectEvents>,
        sink: &Arc<CollectSink>,
        secrets: &Arc<MemSecrets>,
        def: AgentDefinition,
        text: &str,
        level: ApprovalLevel,
        approvals: Arc<dyn ApprovalSink>,
        cancel: Option<tokio_util::sync::CancellationToken>,
    ) {
        let detail = store.conversation_detail(conv).await.expect("détail");
        let user = store
            .insert_message(NewMessage {
                conversation_id: conv.to_string(),
                parent_id: detail.active_leaf_id.clone(),
                role: Role::User,
                content: vec![ContentBlock::text(text)],
                model: None,
                status: MessageStatus::Complete,
            })
            .await
            .expect("message utilisateur");
        let cancel = cancel.unwrap_or_else(|| runtime.register_run(conv));
        let turn = AgentTurn {
            store: store.clone(),
            events: events.clone(),
            sink: sink.clone(),
            runtime: runtime.clone(),
            approvals,
            agents: manager.clone(),
            secrets: secrets.clone(),
            definition: def,
            conversation_id: conv.to_string(),
            workspace: ws.to_path_buf(),
            model: Some("fake/model".into()),
            parent_id: user.id,
            text: text.to_string(),
            approval_level: level,
            cancel,
        };
        turn.run().await;
        runtime.finish_run(conv);
    }

    fn assistant_of(messages: &[confluo_store::MessageNode]) -> &confluo_store::MessageNode {
        messages
            .iter()
            .rev()
            .find(|m| m.role == Role::Assistant)
            .expect("message assistant")
    }

    #[tokio::test]
    async fn cli_wrapper_streams_text_ndjson_errors_and_timeout() {
        if !command_exists("node") {
            return;
        }
        let (store, conv, ws, manager, runtime, events, sink, secrets) = harness("cli").await;
        // Texte brut, prompt par stdin.
        let def = AgentDefinition {
            id: "cli-text".into(),
            kind: AgentKind::Cli,
            label: "CLI texte".into(),
            description: String::new(),
            command: "node".into(),
            args: vec![
                "-e".into(),
                "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{console.log('recu: '+d.trim());console.log('ligne 2');})".into(),
            ],
            env: BTreeMap::new(),
            auth: None,
            output: CliOutput::Text,
            timeout_secs: Some(10),
        };
        manager.save(def.clone()).expect("save");
        let approvals = Arc::new(FixedApprovals {
            broker: runtime.approvals.clone(),
            decision: ApprovalDecision::Allow,
            requests: Mutex::new(Vec::new()),
        });
        run_agent(
            &store,
            &conv,
            &ws,
            &manager,
            &runtime,
            &events,
            &sink,
            &secrets,
            def,
            "salut",
            ApprovalLevel::Manual,
            approvals.clone(),
            None,
        )
        .await;
        let detail = store.conversation_detail(&conv).await.expect("détail");
        let assistant = assistant_of(&detail.messages);
        assert_eq!(assistant.status, MessageStatus::Complete);
        let text = assistant
            .content
            .iter()
            .filter_map(|b| match b {
                ContentBlock::Text { text } => Some(text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("");
        assert!(text.contains("recu: salut"), "sortie CLI : {text}");
        assert!(text.contains("ligne 2"));
        assert_eq!(
            sink.finished.lock().ok().and_then(|f| f.clone()).as_deref(),
            Some("done")
        );
        assert!(events.chunks.lock().map(|c| !c.is_empty()).unwrap_or(false));

        // NDJSON avec jeton {prompt} dans les arguments.
        let nd = AgentDefinition {
            id: "cli-nd".into(),
            kind: AgentKind::Cli,
            label: "CLI ndjson".into(),
            description: String::new(),
            command: "node".into(),
            args: vec![
                "-e".into(),
                "console.log(JSON.stringify({type:'text',text:'a'}));console.log(JSON.stringify({delta:'b'}))".into(),
                "{prompt}".into(),
            ],
            env: BTreeMap::new(),
            auth: None,
            output: CliOutput::Ndjson,
            timeout_secs: Some(10),
        };
        manager.save(nd.clone()).expect("save");
        run_agent(
            &store,
            &conv,
            &ws,
            &manager,
            &runtime,
            &events,
            &sink,
            &secrets,
            nd,
            "ignore",
            ApprovalLevel::Manual,
            approvals.clone(),
            None,
        )
        .await;
        let detail = store.conversation_detail(&conv).await.expect("détail");
        let assistant = assistant_of(&detail.messages);
        assert_eq!(assistant.status, MessageStatus::Complete);
        let text = assistant
            .content
            .iter()
            .filter_map(|b| match b {
                ContentBlock::Text { text } => Some(text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("");
        assert_eq!(text, "ab");

        // Code de sortie non nul : erreur explicite avec stderr.
        let fail = AgentDefinition {
            id: "cli-fail".into(),
            kind: AgentKind::Cli,
            label: "CLI erreur".into(),
            description: String::new(),
            command: "node".into(),
            args: vec!["-e".into(), "console.error('boum');process.exit(3)".into()],
            env: BTreeMap::new(),
            auth: None,
            output: CliOutput::Text,
            timeout_secs: Some(10),
        };
        run_agent(
            &store,
            &conv,
            &ws,
            &manager,
            &runtime,
            &events,
            &sink,
            &secrets,
            fail,
            "x",
            ApprovalLevel::Manual,
            approvals.clone(),
            None,
        )
        .await;
        let detail = store.conversation_detail(&conv).await.expect("détail");
        let assistant = assistant_of(&detail.messages);
        assert_eq!(assistant.status, MessageStatus::Error);
        let message = assistant
            .error
            .as_ref()
            .map(|e| e.message.clone())
            .unwrap_or_default();
        assert!(message.contains("code de sortie 3"), "message : {message}");
        assert!(message.contains("boum"));

        // Délai dépassé.
        let slow = AgentDefinition {
            id: "cli-slow".into(),
            kind: AgentKind::Cli,
            label: "CLI lent".into(),
            description: String::new(),
            command: "node".into(),
            args: vec!["-e".into(), "setTimeout(()=>{}, 10000)".into()],
            env: BTreeMap::new(),
            auth: None,
            output: CliOutput::Text,
            timeout_secs: Some(1),
        };
        run_agent(
            &store,
            &conv,
            &ws,
            &manager,
            &runtime,
            &events,
            &sink,
            &secrets,
            slow,
            "x",
            ApprovalLevel::Manual,
            approvals,
            None,
        )
        .await;
        let detail = store.conversation_detail(&conv).await.expect("détail");
        let assistant = assistant_of(&detail.messages);
        assert_eq!(assistant.status, MessageStatus::Error);
        let code = assistant
            .error
            .as_ref()
            .map(|e| e.code.clone())
            .unwrap_or_default();
        assert_eq!(code, "agent_timeout");
    }

    #[tokio::test]
    async fn cli_wrapper_resolves_secret_env_and_reports_missing_secret() {
        if !command_exists("node") {
            return;
        }
        let (store, conv, ws, manager, runtime, events, sink, secrets) = harness("clisecret").await;
        secrets
            .set(&agent_account("cli-sec", "token"), "valeur-secrete")
            .await
            .expect("secret");
        let mut def = AgentDefinition {
            id: "cli-sec".into(),
            kind: AgentKind::Cli,
            label: "CLI secret".into(),
            description: String::new(),
            command: "node".into(),
            args: vec![
                "-e".into(),
                "console.log(process.env.API_TOKEN === 'valeur-secrete' ? 'ok-secret' : 'absent')"
                    .into(),
            ],
            env: BTreeMap::new(),
            auth: None,
            output: CliOutput::Text,
            timeout_secs: Some(10),
        };
        def.env.insert("API_TOKEN".into(), "secret:token".into());
        manager.save(def.clone()).expect("save");
        let approvals: Arc<dyn ApprovalSink> = Arc::new(FixedApprovals {
            broker: runtime.approvals.clone(),
            decision: ApprovalDecision::Allow,
            requests: Mutex::new(Vec::new()),
        });
        run_agent(
            &store,
            &conv,
            &ws,
            &manager,
            &runtime,
            &events,
            &sink,
            &secrets,
            def.clone(),
            "x",
            ApprovalLevel::Manual,
            approvals.clone(),
            None,
        )
        .await;
        let detail = store.conversation_detail(&conv).await.expect("détail");
        let text = assistant_of(&detail.messages)
            .content
            .iter()
            .filter_map(|b| match b {
                ContentBlock::Text { text } => Some(text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("");
        assert!(text.contains("ok-secret"), "sortie : {text}");

        // Secret absent : erreur explicite, sans lancer le processus.
        secrets
            .delete(&agent_account("cli-sec", "token"))
            .await
            .expect("delete");
        run_agent(
            &store,
            &conv,
            &ws,
            &manager,
            &runtime,
            &events,
            &sink,
            &secrets,
            def,
            "x",
            ApprovalLevel::Manual,
            approvals,
            None,
        )
        .await;
        let detail = store.conversation_detail(&conv).await.expect("détail");
        let assistant = assistant_of(&detail.messages);
        assert_eq!(assistant.status, MessageStatus::Error);
        let message = assistant
            .error
            .as_ref()
            .map(|e| e.message.clone())
            .unwrap_or_default();
        assert!(
            message.contains("secret « token » introuvable"),
            "message : {message}"
        );
    }

    const FAKE_ACP: &str = r#"
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
let pendingPrompt = null;
let sidRef = null;
let count = 0;
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false }, agentInfo: { name: 'fake-agent', title: 'Fake Agent', version: '0.1' }, authMethods: [] } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-1' } });
  } else if (msg.method === 'session/prompt') {
    count += 1;
    pendingPrompt = msg.id;
    sidRef = msg.params.sessionId;
    if (count === 1) {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sidRef, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Je réfléchis' } } } });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sidRef, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Bonjour' } } } });
      send({ jsonrpc: '2.0', id: 100, method: 'session/request_permission', params: { sessionId: sidRef, toolCall: { toolCallId: 'call_1', title: 'Écrire un fichier', kind: 'edit', rawInput: { path: 'src/a.ts' } }, options: [ { optionId: 'allow_once', name: 'Autoriser', kind: 'allow_once' }, { optionId: 'reject_once', name: 'Refuser', kind: 'reject_once' } ] } });
    } else {
      // Deuxième prompt : long, pour tester l'annulation.
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sidRef, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Patientons' } } } });
    }
  } else if (msg.method === 'session/cancel') {
    send({ jsonrpc: '2.0', id: pendingPrompt, result: { stopReason: 'cancelled' } });
  } else if (msg.id === 100) {
    const allowed = msg.result && msg.result.outcome && msg.result.outcome.optionId === 'allow_once';
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sidRef, update: { sessionUpdate: 'tool_call', toolCallId: 'call_1', title: 'Écrire un fichier', name: 'edit', kind: 'edit', rawInput: { path: 'src/a.ts' } } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sidRef, update: { sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'completed', content: [ { type: 'diff', path: 'src/a.ts', oldText: 'const a = 1;', newText: 'const a = 2;' }, { type: 'content', content: { type: 'text', text: allowed ? 'écrit' : 'refusé' } } ] } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sidRef, update: { sessionUpdate: 'plan', entries: [ { content: 'Analyser', status: 'completed' }, { content: 'Écrire', status: 'in_progress' } ] } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sidRef, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ' monde' } } } });
    send({ jsonrpc: '2.0', id: pendingPrompt, result: { stopReason: 'end_turn' } });
  }
});
"#;

    fn fake_acp_def(dir: &Path) -> AgentDefinition {
        let script = dir.join("fake_acp.js");
        std::fs::write(&script, FAKE_ACP).expect("script");
        AgentDefinition {
            id: "fake".into(),
            kind: AgentKind::Acp,
            label: "Fake ACP".into(),
            description: String::new(),
            command: "node".into(),
            args: vec![script.display().to_string()],
            env: BTreeMap::new(),
            auth: None,
            output: CliOutput::Text,
            timeout_secs: None,
        }
    }

    #[tokio::test]
    async fn acp_turn_streams_text_tools_plan_and_asks_permission() {
        if !command_exists("node") {
            return;
        }
        let (store, conv, ws, manager, runtime, events, sink, secrets) = harness("acp").await;
        let def = fake_acp_def(ws.parent().unwrap_or(&ws));
        manager.save(def.clone()).expect("save");
        let approvals = Arc::new(FixedApprovals {
            broker: runtime.approvals.clone(),
            decision: ApprovalDecision::Allow,
            requests: Mutex::new(Vec::new()),
        });
        run_agent(
            &store,
            &conv,
            &ws,
            &manager,
            &runtime,
            &events,
            &sink,
            &secrets,
            def,
            "Écris un fichier",
            ApprovalLevel::Manual,
            approvals.clone(),
            None,
        )
        .await;
        let detail = store.conversation_detail(&conv).await.expect("détail");
        let assistant = assistant_of(&detail.messages);
        assert_eq!(
            assistant.status,
            MessageStatus::Complete,
            "erreur : {:?}",
            assistant.error
        );
        let texts: Vec<String> = assistant
            .content
            .iter()
            .filter_map(|b| match b {
                ContentBlock::Text { text } => Some(text.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(
            texts.join(""),
            "Bonjour monde",
            "blocs: {:?}",
            assistant.content
        );
        let thinking = assistant
            .content
            .iter()
            .any(|b| matches!(b, ContentBlock::Thinking { text, .. } if text == "Je réfléchis"));
        assert!(thinking, "bloc de réflexion attendu");
        let tool = assistant.content.iter().find_map(|b| match b {
            ContentBlock::ToolUse { id, name, input } => {
                Some((id.clone(), name.clone(), input.clone()))
            }
            _ => None,
        });
        let (tool_id, tool_name, tool_input) = tool.expect("appel d'outil");
        assert_eq!(tool_id, "call_1");
        assert_eq!(tool_name, "edit");
        assert_eq!(
            tool_input.get("title").and_then(Value::as_str),
            Some("Écrire un fichier")
        );
        // Résultat d'outil dans un message Tool séparé.
        let result = detail
            .messages
            .iter()
            .filter(|m| m.role == Role::Tool)
            .flat_map(|m| m.content.iter())
            .find_map(|b| match b {
                ContentBlock::ToolResult {
                    tool_use_id,
                    content,
                    is_error,
                } => Some((tool_use_id.clone(), content.clone(), *is_error)),
                _ => None,
            })
            .expect("résultat d'outil");
        assert_eq!(result.0, "call_1");
        assert!(result.1.contains("écrit"), "résultat : {}", result.1);
        assert!(!result.2);
        // Permission demandée en mode Manuel.
        let reqs = approvals
            .requests
            .lock()
            .map(|r| r.clone())
            .unwrap_or_default();
        assert_eq!(reqs.len(), 1);
        assert!(reqs[0].tool.starts_with("agent:fake"));
        assert!(reqs[0].summary.contains("Écrire un fichier"));
        // Journal d'événements : diff + tâches.
        let evts = store.list_code_events(&conv, 50).await.expect("événements");
        let edit = evts
            .iter()
            .find(|e| e.kind == "edit")
            .expect("événement edit");
        assert_eq!(
            edit.payload.get("path").and_then(Value::as_str),
            Some("src/a.ts")
        );
        assert_eq!(edit.payload.get("added").and_then(Value::as_u64), Some(1));
        assert_eq!(edit.payload.get("removed").and_then(Value::as_u64), Some(1));
        let todos = evts
            .iter()
            .find(|e| e.kind == "todos")
            .expect("événement todos");
        assert_eq!(
            todos
                .payload
                .get("todos")
                .and_then(Value::as_array)
                .map(|a| a.len()),
            Some(2)
        );
        // Événements typés : outil, diff, tâches, fin.
        let kinds = sink.kinds.lock().expect("verrou").clone();
        for expected in ["tool_start", "edit", "todos", "tool_end", "finished"] {
            assert!(
                kinds.iter().any(|k| k == expected),
                "événement {expected} manquant : {kinds:?}"
            );
        }
        assert_eq!(
            sink.finished.lock().ok().and_then(|f| f.clone()).as_deref(),
            Some("done")
        );
        assert!(
            events
                .chunks
                .lock()
                .map(|c| c
                    .iter()
                    .any(|ch| matches!(ch, ChatChunk::ToolCallDelta { .. })))
                .unwrap_or(false)
        );
    }

    #[tokio::test]
    async fn acp_plan_mode_rejects_edits_without_asking() {
        if !command_exists("node") {
            return;
        }
        let (store, conv, ws, manager, runtime, events, sink, secrets) = harness("acpplan").await;
        let def = fake_acp_def(ws.parent().unwrap_or(&ws));
        manager.save(def.clone()).expect("save");
        let approvals = Arc::new(FixedApprovals {
            broker: runtime.approvals.clone(),
            decision: ApprovalDecision::Deny,
            requests: Mutex::new(Vec::new()),
        });
        run_agent(
            &store,
            &conv,
            &ws,
            &manager,
            &runtime,
            &events,
            &sink,
            &secrets,
            def.clone(),
            "Modifie le fichier",
            ApprovalLevel::Plan,
            approvals.clone(),
            None,
        )
        .await;
        let detail = store.conversation_detail(&conv).await.expect("détail");
        let assistant = assistant_of(&detail.messages);
        assert_eq!(assistant.status, MessageStatus::Complete);
        assert!(
            approvals
                .requests
                .lock()
                .map(|r| r.is_empty())
                .unwrap_or(false),
            "aucune demande attendue en mode Plan"
        );
        let result = detail
            .messages
            .iter()
            .filter(|m| m.role == Role::Tool)
            .flat_map(|m| m.content.iter())
            .find_map(|b| match b {
                ContentBlock::ToolResult { content, .. } => Some(content.clone()),
                _ => None,
            })
            .unwrap_or_default();
        assert!(result.contains("refusé"), "résultat : {result}");

        // Annulation du deuxième prompt (tour long).
        let cancel = runtime.register_run(&conv);
        let c2 = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(300)).await;
            c2.cancel();
        });
        let approvals2: Arc<dyn ApprovalSink> = Arc::new(FixedApprovals {
            broker: runtime.approvals.clone(),
            decision: ApprovalDecision::Allow,
            requests: Mutex::new(Vec::new()),
        });
        run_agent(
            &store,
            &conv,
            &ws,
            &manager,
            &runtime,
            &events,
            &sink,
            &secrets,
            def,
            "Patiente",
            ApprovalLevel::Manual,
            approvals2,
            Some(cancel),
        )
        .await;
        let detail = store.conversation_detail(&conv).await.expect("détail");
        let assistant = assistant_of(&detail.messages);
        assert_eq!(
            assistant.status,
            MessageStatus::Cancelled,
            "erreur : {:?}",
            assistant.error
        );
        assert_eq!(
            sink.finished.lock().ok().and_then(|f| f.clone()).as_deref(),
            Some("cancelled")
        );
    }

    #[tokio::test]
    async fn test_agent_reports_acp_handshake_auth_and_missing_command() {
        if !command_exists("node") {
            return;
        }
        let dir = tmp_dir("testagent");
        let secrets = std::sync::Arc::new(MemSecrets::default());
        let def = fake_acp_def(&dir);
        let res = test_agent(&def, secrets.as_ref()).await;
        assert!(res.ok, "résumé : {} / {:?}", res.summary, res.details);
        assert_eq!(res.protocol_version, Some(1));
        assert!(res.summary.contains("Connexion ACP réussie"));
        assert!(
            res.details.iter().any(|d| d.contains("Fake Agent")),
            "détails : {:?}",
            res.details
        );
        assert!(res.installed);

        let mut missing = def.clone();
        missing.command = "confluo-commande-inexistante-xyz".into();
        let res = test_agent(&missing, secrets.as_ref()).await;
        assert!(!res.ok);
        assert!(
            res.summary.contains("introuvable"),
            "résumé : {}",
            res.summary
        );

        let mut cli = valid_def();
        cli.auth = Some(AgentAuth {
            check: vec!["node".into(), "-e".into(), "process.exit(0)".into()],
            login: vec!["node".into(), "login.js".into()],
        });
        let res = test_agent(&cli, secrets.as_ref()).await;
        assert!(res.ok, "résumé : {} / {:?}", res.summary, res.details);
        assert!(res.details.iter().any(|d| d.contains("connecté")));
        cli.auth = Some(AgentAuth {
            check: vec![
                "node".into(),
                "-e".into(),
                "console.log('non connecte');process.exit(1)".into(),
            ],
            login: vec!["node".into(), "login.js".into()],
        });
        let res = test_agent(&cli, secrets.as_ref()).await;
        assert!(!res.ok);
        assert!(res.summary.contains("non authentifié"));
        assert!(res.details.iter().any(|d| d.contains("node login.js")));
    }
}
