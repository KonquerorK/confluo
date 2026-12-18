//! État de l'application et opérations du contrat IPC, indépendantes de
//! Tauri (testables avec un stockage en mémoire).

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use confluo_core::router::Router;
use confluo_core::{ContentBlock, ReasoningEffort, Role, SourceKind};
use confluo_providers::{ProviderConfig, build_provider};
use confluo_server::{RequestLog, RequestSink, ServerConfig, ServerHandle};
use confluo_store::{
    ApiError, AppSettings, ConversationDetail, ConversationSummary, MessageNode, MessageStatus,
    NewMessage, RequestRecord, SERVER_TOKEN_ACCOUNT, SecretStore, Store, build_router, db_path,
    provider_account, reload_router,
};
use serde::Serialize;
use tokio_util::sync::CancellationToken;

use crate::chat::{ChatEvents, Generation, TitleEvent, title_from};
use crate::error::{CmdError, CmdResult};

const DEFAULT_TITLE: &str = "Nouvelle conversation";

// ---------- DTO (camelCase, cf. app/src/lib/contract.ts) ----------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCapabilitiesDto {
    pub vision: bool,
    pub tools: bool,
    pub json_mode: bool,
    pub reasoning: bool,
    pub max_context: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelEntry {
    pub id: String,
    pub source: String,
    pub model: String,
    pub display_name: String,
    pub kind: SourceKind,
    pub capabilities: ModelCapabilitiesDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderEntry {
    pub config: ProviderConfig,
    pub has_api_key: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderTestResult {
    pub ok: bool,
    pub error: Option<ApiError>,
    pub model_count: Option<usize>,
    /// Premiers identifiants de modèles listés par le fournisseur.
    pub models: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerStatus {
    pub running: bool,
    pub url: Option<String>,
    pub port: u16,
    pub require_token: bool,
    pub has_token: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendResult {
    pub user_message: MessageNode,
    pub assistant_message: MessageNode,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegenerateResult {
    pub assistant_message: MessageNode,
}

// ---------- Pièces jointes ----------

/// Tour utilisateur : texte saisi et pièces jointes (fichiers lus, images).
#[derive(Debug, Clone, Default)]
pub struct UserInput {
    pub text: String,
    pub attachments: Vec<ContentBlock>,
}

/// Taille cumulée maximale des pièces jointes d'un message (octets de texte
/// ou de base64).
pub const MAX_ATTACHMENTS_BYTES: usize = 20 * 1024 * 1024;
pub const MAX_ATTACHMENTS: usize = 200;

/// Seuls les blocs texte (fichiers lus) et image sont acceptés de l'UI.
pub fn validate_attachments(blocks: &[ContentBlock]) -> CmdResult<()> {
    if blocks.len() > MAX_ATTACHMENTS {
        return Err(CmdError::invalid(format!(
            "trop de pièces jointes ({} > {MAX_ATTACHMENTS})",
            blocks.len()
        )));
    }
    let mut total = 0usize;
    for b in blocks {
        total += match b {
            ContentBlock::Text { text } => text.len(),
            ContentBlock::Image { source } => match source {
                confluo_core::ImageSource::Base64 { data, media_type } => {
                    if !media_type.starts_with("image/") {
                        return Err(CmdError::invalid("type d'image invalide"));
                    }
                    data.len()
                }
                confluo_core::ImageSource::Url { .. } => {
                    return Err(CmdError::invalid("images distantes non acceptées"));
                }
            },
            _ => return Err(CmdError::invalid("type de pièce jointe non supporté")),
        };
    }
    if total > MAX_ATTACHMENTS_BYTES {
        return Err(CmdError::invalid(
            "pièces jointes trop volumineuses (20 Mo max)",
        ));
    }
    Ok(())
}

/// Titre de repli : nom du premier fichier joint (`<file path="…">`).
fn attachment_title(blocks: &[ContentBlock]) -> String {
    blocks
        .iter()
        .find_map(|b| match b {
            ContentBlock::Text { text } => text
                .strip_prefix("<file path=\"")
                .and_then(|r| r.split('"').next())
                .map(|p| p.rsplit(['/', '\\']).next().unwrap_or(p).to_string()),
            _ => None,
        })
        .unwrap_or_else(|| "Pièces jointes".to_string())
}

// ---------- Journal des requêtes du serveur ----------

struct StoreSink(Store);

impl RequestSink for StoreSink {
    fn record(&self, log: RequestLog) {
        let store = self.0.clone();
        tokio::spawn(async move {
            let rec = RequestRecord {
                id: uuid::Uuid::now_v7().to_string(),
                ts: confluo_store::db::now(),
                source: log.source,
                model: log.model,
                input_tokens: log.input_tokens,
                output_tokens: log.output_tokens,
                latency_ms: Some(log.latency_ms),
                status: log.status,
                error_redacted: log.error,
                client: log.client,
            };
            if let Err(e) = store.log_request(&rec).await {
                tracing::warn!(error = %e, "journal des requêtes indisponible");
            }
        });
    }
}

#[derive(Default)]
struct ServerSlot {
    handle: Option<ServerHandle>,
    error: Option<String>,
}

/// Token aléatoire (2 × UUID v4 = 244 bits d'aléa).
pub fn new_token() -> String {
    format!(
        "cfl_{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

pub struct AppState {
    pub store: Store,
    pub secrets: Arc<dyn SecretStore>,
    pub router: Arc<Router>,
    /// Dossier de données de l'application (modèles, hub, MCP…).
    pub data_dir: PathBuf,
    server: tokio::sync::Mutex<ServerSlot>,
    generations: Mutex<HashMap<String, CancellationToken>>,
    /// Téléchargements de modèles en cours (id de pull → annulation).
    pulls: Mutex<HashMap<String, CancellationToken>>,
    /// Téléchargements directs depuis les hubs (pause / reprise).
    pub downloads: crate::downloads::DownloadManager,
    /// Mode Code : exécutions d'agent et approbations en attente.
    pub code: Arc<crate::code::CodeRuntime>,
    /// Fournisseurs d'agents externes (ACP / CLI) du mode Code.
    pub agents: Arc<crate::agents::AgentManager>,
    /// Terminaux interactifs du mode Code.
    pub terminals: Arc<crate::terminal::TerminalManager>,
    /// Serveurs MCP configurés et connectés.
    pub mcp: Arc<crate::mcp::McpManager>,
    /// Modèles locaux GGUF et moteur llama-server.
    pub local: Arc<crate::local::LocalEngine>,
}

impl AppState {
    pub async fn open(data_dir: &Path, secrets: Arc<dyn SecretStore>) -> anyhow::Result<Self> {
        let store = Store::open(&db_path(data_dir)).await?;
        let mcp = Arc::new(crate::mcp::McpManager::load(Some(crate::mcp::config_path(
            data_dir,
        ))));
        let local = Arc::new(crate::local::LocalEngine::load(data_dir));
        Self::with_store(data_dir, store, secrets, mcp, local).await
    }

    pub async fn with_store(
        data_dir: &Path,
        store: Store,
        secrets: Arc<dyn SecretStore>,
        mcp: Arc<crate::mcp::McpManager>,
        local: Arc<crate::local::LocalEngine>,
    ) -> anyhow::Result<Self> {
        let router = build_router(&store, secrets.as_ref()).await?;
        Ok(Self {
            store,
            secrets,
            router,
            data_dir: data_dir.to_path_buf(),
            server: tokio::sync::Mutex::new(ServerSlot::default()),
            generations: Mutex::new(HashMap::new()),
            pulls: Mutex::new(HashMap::new()),
            downloads: crate::downloads::DownloadManager::new(),
            code: Arc::new(crate::code::CodeRuntime::new()),
            agents: Arc::new(crate::agents::AgentManager::load(data_dir)),
            terminals: Arc::new(crate::terminal::TerminalManager::new()),
            mcp,
            local,
        })
    }

    // ---------- Modèles locaux (GGUF / llama.cpp) ----------

    /// Enregistre le provider `local` avec la liste des modèles importés.
    pub async fn sync_local_provider(&self) -> CmdResult<()> {
        let models = self.local.models();
        if models.is_empty() {
            if self.store.get_provider("local").await.is_ok() {
                let _ = self.store.delete_provider("local").await;
            }
            self.reload().await?;
            return Ok(());
        }
        let existing = self.store.get_provider("local").await.ok();
        let base_url = match self.local.status().await {
            Some(r) => format!("http://127.0.0.1:{}/v1", r.port),
            None => existing
                .as_ref()
                .and_then(|p| p.base_url.clone())
                .unwrap_or_else(|| format!("http://127.0.0.1:{}/v1", crate::local::LOCAL_PORT)),
        };
        let cfg = ProviderConfig {
            id: "local".to_string(),
            kind: confluo_providers::ProviderKind::OpenAiCompatible,
            display_name: "Moteur local (llama.cpp)".to_string(),
            base_url: Some(base_url),
            headers: Default::default(),
            enabled: true,
            local: true,
            models: models
                .into_iter()
                .map(|m| confluo_providers::ManualModel {
                    id: m.id.clone(),
                    display_name: Some(m.name.clone()),
                })
                .collect(),
        };
        self.store.save_provider(&cfg).await?;
        self.reload().await?;
        Ok(())
    }

    /// Démarre le moteur local pour `local/<id>` et met le provider à jour.
    /// Renvoie `true` si le modèle demandé est un modèle local.
    pub async fn ensure_local_model(&self, model_ref: &str) -> CmdResult<bool> {
        let Some(id) = model_ref.strip_prefix("local/") else {
            return Ok(false);
        };
        let info = self
            .local
            .ensure_running(id)
            .await
            .map_err(|e| CmdError::new("local_engine", e))?;
        tracing::info!(model = %info.model_id, port = info.port, "moteur local prêt");
        self.sync_local_provider().await?;
        Ok(true)
    }

    /// Au démarrage : scan unique au premier lancement puis synchronisation du provider.
    pub async fn init_local(&self) {
        if self.local.first_launch() {
            let engine = self.local.clone();
            let dirs = crate::local::LocalEngine::default_scan_dirs(engine.data_dir());
            let added = tokio::task::spawn_blocking(move || engine.scan_dirs(&dirs))
                .await
                .unwrap_or_default();
            if !added.is_empty() {
                tracing::info!(
                    count = added.len(),
                    "modèles GGUF détectés au premier lancement"
                );
            }
        }
        if let Err(e) = self.sync_local_provider().await {
            tracing::warn!(error = %e, "synchronisation du provider local impossible");
        }
    }

    async fn reload(&self) -> CmdResult<()> {
        reload_router(&self.router, &self.store, self.secrets.as_ref()).await?;
        Ok(())
    }

    // ---------- Modèles et providers ----------

    pub async fn list_models(&self) -> Vec<ModelEntry> {
        self.router
            .list_models()
            .await
            .into_iter()
            .map(|m| {
                let c = m.info.capabilities;
                ModelEntry {
                    id: m.reference.to_string(),
                    source: m.reference.source.clone(),
                    model: m.reference.model.clone(),
                    display_name: m.info.display_name.clone(),
                    kind: m.kind,
                    capabilities: ModelCapabilitiesDto {
                        vision: c.vision,
                        tools: c.tools,
                        json_mode: c.json_mode,
                        reasoning: c.reasoning,
                        max_context: c.max_context,
                    },
                }
            })
            .collect()
    }

    async fn has_key(&self, id: &str) -> bool {
        matches!(self.secrets.get(&provider_account(id)).await, Ok(Some(_)))
    }

    pub async fn list_providers(&self) -> CmdResult<Vec<ProviderEntry>> {
        let mut out = Vec::new();
        for config in self.store.list_providers().await? {
            let has_api_key = self.has_key(&config.id).await;
            out.push(ProviderEntry {
                config,
                has_api_key,
            });
        }
        Ok(out)
    }

    /// `api_key` : `None` = inchangée, `Some("")` = supprimée.
    pub async fn save_provider(
        &self,
        config: ProviderConfig,
        api_key: Option<String>,
    ) -> CmdResult<ProviderEntry> {
        config.validate()?;
        self.store.save_provider(&config).await?;
        let account = provider_account(&config.id);
        match api_key.as_deref().map(str::trim) {
            Some("") => self.secrets.delete(&account).await?,
            Some(k) => self.secrets.set(&account, k).await?,
            None => {}
        }
        self.reload().await?;
        let has_api_key = self.has_key(&config.id).await;
        Ok(ProviderEntry {
            config,
            has_api_key,
        })
    }

    pub async fn delete_provider(&self, id: &str) -> CmdResult<()> {
        self.store.delete_provider(id).await?;
        if let Err(e) = self.secrets.delete(&provider_account(id)).await {
            tracing::warn!(provider = %id, error = %e, "suppression de la clé impossible");
        }
        self.reload().await
    }

    pub async fn test_provider(&self, id: &str) -> CmdResult<ProviderTestResult> {
        let cfg = self.store.get_provider(id).await?;
        let key = self.secrets.get(&provider_account(id)).await?;
        let result = match build_provider(&cfg, key) {
            Err(e) => Err(e),
            Ok(p) => p.list_models().await,
        };
        Ok(match result {
            Ok(models) => ProviderTestResult {
                ok: true,
                error: None,
                model_count: Some(models.len()),
                models: models.iter().take(50).map(|m| m.id.clone()).collect(),
            },
            Err(e) => ProviderTestResult {
                ok: false,
                error: Some(ApiError::from(&e)),
                model_count: None,
                models: Vec::new(),
            },
        })
    }

    // ---------- Conversations ----------

    pub async fn list_conversations(
        &self,
        query: Option<String>,
    ) -> CmdResult<Vec<ConversationSummary>> {
        Ok(self.store.list_conversations(query.as_deref(), 500).await?)
    }

    pub async fn get_conversation(&self, id: &str) -> CmdResult<ConversationDetail> {
        Ok(self.store.conversation_detail(id).await?)
    }

    pub async fn create_conversation(
        &self,
        model: Option<String>,
    ) -> CmdResult<ConversationSummary> {
        Ok(self.store.create_conversation(model.as_deref()).await?)
    }

    pub async fn delete_conversation(&self, id: &str) -> CmdResult<()> {
        // Arrête les générations en cours de cette conversation.
        for m in self.store.list_messages(id).await? {
            if m.status == MessageStatus::Streaming {
                self.stop_generation(&m.id);
            }
        }
        Ok(self.store.delete_conversation(id).await?)
    }

    pub async fn export_conversation(&self, id: &str, format: &str) -> CmdResult<String> {
        match format {
            "markdown" => Ok(self.store.export_markdown(id).await?),
            "json" => Ok(self.store.export_json(id).await?),
            other => Err(CmdError::invalid(format!(
                "format d'export inconnu : {other}"
            ))),
        }
    }

    // ---------- Génération ----------

    fn spawn_generation(
        self: &Arc<Self>,
        events: Arc<dyn ChatEvents>,
        conversation_id: &str,
        assistant: &MessageNode,
        parent_id: &str,
        model: &str,
        effort: Option<ReasoningEffort>,
    ) {
        let on_done = self.forget(assistant.id.clone());
        let cancel = CancellationToken::new();
        if let Ok(mut g) = self.generations.lock() {
            g.insert(assistant.id.clone(), cancel.clone());
        }
        let generation = Generation {
            store: self.store.clone(),
            router: self.router.clone(),
            events,
            conversation_id: conversation_id.to_string(),
            message_id: assistant.id.clone(),
            parent_id: parent_id.to_string(),
            model: model.to_string(),
            effort,
            cancel,
        };
        tokio::spawn(async move {
            generation.run().await;
            on_done();
        });
    }

    fn forget(self: &Arc<Self>, message_id: String) -> impl FnOnce() + Send + 'static {
        let me = Arc::downgrade(self);
        move || {
            if let Some(me) = me.upgrade()
                && let Ok(mut g) = me.generations.lock()
            {
                g.remove(&message_id);
            }
        }
    }

    pub async fn send_message(
        self: &Arc<Self>,
        events: Arc<dyn ChatEvents>,
        conversation_id: &str,
        parent_id: Option<String>,
        input: UserInput,
        model: &str,
        effort: Option<ReasoningEffort>,
    ) -> CmdResult<SendResult> {
        let UserInput { text, attachments } = input;
        let text = text.trim();
        validate_attachments(&attachments)?;
        if text.is_empty() && attachments.is_empty() {
            return Err(CmdError::invalid("message vide"));
        }
        if model.trim().is_empty() {
            return Err(CmdError::invalid("aucun modèle sélectionné"));
        }
        // Modèle local GGUF : démarre llama-server (une seule fois) avant génération.
        self.ensure_local_model(model).await?;
        let title_seed = if text.is_empty() {
            attachment_title(&attachments)
        } else {
            text.to_string()
        };
        let mut content = attachments;
        if !text.is_empty() {
            content.push(ContentBlock::text(text));
        }
        let conv = self.store.get_conversation(conversation_id).await?;
        let first = conv.title == DEFAULT_TITLE && parent_id.is_none();
        let user = self
            .store
            .insert_message(NewMessage {
                conversation_id: conversation_id.to_string(),
                parent_id,
                role: Role::User,
                content,
                model: None,
                status: MessageStatus::Complete,
            })
            .await?;
        let assistant = self
            .insert_assistant(conversation_id, &user.id, model)
            .await?;
        self.store
            .set_conversation_model(conversation_id, Some(model))
            .await?;
        if first {
            let title = title_from(&title_seed);
            if !title.is_empty() {
                self.store
                    .rename_conversation(conversation_id, &title)
                    .await?;
                events.title(TitleEvent {
                    conversation_id: conversation_id.to_string(),
                    title,
                });
            }
        }
        self.spawn_generation(events, conversation_id, &assistant, &user.id, model, effort);
        Ok(SendResult {
            user_message: user,
            assistant_message: assistant,
        })
    }

    async fn insert_assistant(
        &self,
        conversation_id: &str,
        parent: &str,
        model: &str,
    ) -> CmdResult<MessageNode> {
        Ok(self
            .store
            .insert_message(NewMessage {
                conversation_id: conversation_id.to_string(),
                parent_id: Some(parent.to_string()),
                role: Role::Assistant,
                content: Vec::new(),
                model: Some(model.to_string()),
                status: MessageStatus::Streaming,
            })
            .await?)
    }

    pub async fn regenerate(
        self: &Arc<Self>,
        events: Arc<dyn ChatEvents>,
        conversation_id: &str,
        user_message_id: &str,
        model: &str,
        effort: Option<ReasoningEffort>,
    ) -> CmdResult<RegenerateResult> {
        self.ensure_local_model(model).await?;
        let user = self.store.get_message(user_message_id).await?;
        if user.role != Role::User
            || self.store.message_conversation(user_message_id).await? != conversation_id
        {
            return Err(CmdError::invalid(
                "le message à régénérer doit être un message utilisateur de la conversation",
            ));
        }
        let assistant = self
            .insert_assistant(conversation_id, &user.id, model)
            .await?;
        self.store
            .set_conversation_model(conversation_id, Some(model))
            .await?;
        self.spawn_generation(events, conversation_id, &assistant, &user.id, model, effort);
        Ok(RegenerateResult {
            assistant_message: assistant,
        })
    }

    /// URL de la source Ollama active (`provider_id` ou la première trouvée).
    pub async fn ollama_base_url(&self, provider_id: Option<&str>) -> CmdResult<String> {
        let ollama = confluo_providers::ProviderKind::Ollama;
        let found = self
            .store
            .list_providers()
            .await?
            .into_iter()
            .filter(|p| p.kind == ollama && p.enabled)
            .find(|p| provider_id.is_none_or(|id| p.id == id))
            .ok_or_else(|| {
                CmdError::invalid("aucune source Ollama active : ajoutez-en une dans Fournisseurs")
            })?;
        Ok(found
            .base_url
            .filter(|u| !u.trim().is_empty())
            .unwrap_or_else(|| ollama.default_base_url().unwrap_or_default().to_string()))
    }

    pub fn register_pull(&self, pull_id: &str) -> CancellationToken {
        let token = CancellationToken::new();
        if let Ok(mut p) = self.pulls.lock() {
            p.insert(pull_id.to_string(), token.clone());
        }
        token
    }

    pub fn finish_pull(&self, pull_id: &str) {
        if let Ok(mut p) = self.pulls.lock() {
            p.remove(pull_id);
        }
    }

    pub fn cancel_pull(&self, pull_id: &str) {
        if let Ok(p) = self.pulls.lock()
            && let Some(t) = p.get(pull_id)
        {
            t.cancel();
        }
    }

    pub fn stop_generation(&self, message_id: &str) {
        if let Ok(g) = self.generations.lock()
            && let Some(t) = g.get(message_id)
        {
            t.cancel();
        }
    }

    pub fn active_generations(&self) -> usize {
        self.generations.lock().map(|g| g.len()).unwrap_or_default()
    }

    // ---------- Réglages ----------

    pub async fn save_settings(&self, settings: AppSettings) -> CmdResult<AppSettings> {
        settings.validate().map_err(CmdError::invalid)?;
        let previous = self.store.get_settings().await?;
        self.store.save_settings(&settings).await?;
        self.reload().await?;
        if previous.server != settings.server {
            self.restart_server().await;
        }
        Ok(self.store.get_settings().await?)
    }

    // ---------- Serveur local intégré ----------

    /// (Re)démarre le serveur selon les réglages. Les erreurs (port occupé,
    /// jeton manquant…) sont conservées pour `server_status`.
    pub async fn restart_server(&self) {
        let mut slot = self.server.lock().await;
        if let Some(h) = slot.handle.take() {
            h.shutdown().await;
        }
        slot.error = None;
        let settings = match self.store.get_settings().await {
            Ok(s) => s,
            Err(e) => {
                slot.error = Some(e.to_string());
                return;
            }
        };
        if !settings.server.enabled {
            return;
        }
        let token = if settings.server.require_token {
            match self.secrets.get(SERVER_TOKEN_ACCOUNT).await {
                Ok(Some(t)) => Some(t),
                Ok(None) => {
                    slot.error = Some("jeton requis mais absent : générez-en un".into());
                    return;
                }
                Err(e) => {
                    slot.error = Some(e.to_string());
                    return;
                }
            }
        } else {
            None
        };
        let cfg = ServerConfig {
            bind: SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), settings.server.port),
            token,
            cors_origins: settings.server.cors_origins.clone(),
            log_prompts: settings.server.log_prompts,
            ..Default::default()
        };
        match confluo_server::serve(
            cfg,
            self.router.clone(),
            Arc::new(StoreSink(self.store.clone())),
        )
        .await
        {
            Ok(h) => {
                tracing::info!(url = %h.base_url(), "serveur local démarré");
                slot.handle = Some(h);
            }
            Err(e) => {
                tracing::warn!(error = %e, "serveur local non démarré");
                slot.error = Some(e.to_string());
            }
        }
    }

    pub async fn server_status(&self) -> CmdResult<ServerStatus> {
        let settings = self.store.get_settings().await?;
        let has_token = matches!(self.secrets.get(SERVER_TOKEN_ACCOUNT).await, Ok(Some(_)));
        let slot = self.server.lock().await;
        let running = slot.handle.as_ref().is_some_and(ServerHandle::is_running);
        Ok(ServerStatus {
            running,
            url: slot
                .handle
                .as_ref()
                .filter(|_| running)
                .map(ServerHandle::base_url),
            port: slot
                .handle
                .as_ref()
                .map_or(settings.server.port, |h| h.addr().port()),
            require_token: settings.server.require_token,
            has_token,
            error: slot.error.clone(),
        })
    }

    pub async fn regenerate_server_token(&self) -> CmdResult<String> {
        let token = new_token();
        self.secrets.set(SERVER_TOKEN_ACCOUNT, &token).await?;
        if self.store.get_settings().await?.server.require_token {
            self.restart_server().await;
        }
        Ok(token)
    }

    /// Arrêt propre : annule les générations et arrête le serveur.
    pub async fn shutdown(&self) {
        if let Ok(p) = self.pulls.lock() {
            p.values().for_each(CancellationToken::cancel);
        }
        self.downloads.pause_all();
        if let Ok(g) = self.generations.lock() {
            for t in g.values() {
                t.cancel();
            }
        }
        self.terminals.close_all();
        self.agents.shutdown().await;
        self.mcp.shutdown().await;
        self.local.stop().await;
        if let Some(h) = self.server.lock().await.handle.take() {
            h.shutdown().await;
        }
    }
}

#[cfg(test)]
mod attachment_tests {
    use super::*;
    use confluo_core::ImageSource;

    fn img(media_type: &str) -> ContentBlock {
        ContentBlock::Image {
            source: ImageSource::Base64 {
                media_type: media_type.into(),
                data: "AAAA".into(),
            },
        }
    }

    #[test]
    fn accepts_text_and_images_only() {
        assert!(
            validate_attachments(&[
                ContentBlock::text("<file path=\"a\">x</file>"),
                img("image/png")
            ])
            .is_ok()
        );
        assert!(validate_attachments(&[img("text/html")]).is_err());
        let big = ContentBlock::text("x".repeat(MAX_ATTACHMENTS_BYTES + 1));
        assert!(validate_attachments(&[big]).is_err());
        let many = vec![ContentBlock::text("x"); MAX_ATTACHMENTS + 1];
        assert!(validate_attachments(&many).is_err());
    }

    #[test]
    fn title_from_first_file() {
        let blocks = [
            img("image/png"),
            ContentBlock::text("<file path=\"src\\lib\\main.rs\" lines=\"3\">\n…\n</file>"),
        ];
        assert_eq!(attachment_title(&blocks), "main.rs");
        assert_eq!(attachment_title(&[img("image/png")]), "Pièces jointes");
    }
}
