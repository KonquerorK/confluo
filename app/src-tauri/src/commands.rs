//! Commandes IPC (noms et arguments = `Commands` de contract.ts). Les
//! arguments camelCase du frontend sont convertis en snake_case par Tauri.

use std::sync::Arc;

use confluo_providers::ProviderConfig;
use confluo_store::{AppSettings, ConversationDetail, ConversationSummary};
use tauri::{AppHandle, Emitter, State};

use confluo_core::ReasoningEffort;
use confluo_store::SERVER_TOKEN_ACCOUNT;

use crate::chat::{ChatEvents, ChunkEvent, DoneEvent, TitleEvent};
use crate::error::{CmdError, CmdResult};
use crate::hub::{self, GgufFile, HfRepo, PullDone};
use crate::integrations::{
    self, ClientModel, IntegrationCheck, IntegrationInfo, IntegrationTestResult,
};
use crate::state::{
    AppState, ModelEntry, ProviderEntry, ProviderTestResult, RegenerateResult, SendResult,
    ServerStatus,
};

type S<'a> = State<'a, Arc<AppState>>;

/// Relais des événements de génération vers la fenêtre.
pub struct TauriEvents(pub AppHandle);

impl ChatEvents for TauriEvents {
    fn chunk(&self, e: ChunkEvent) {
        let _ = self.0.emit("chat:chunk", e);
    }
    fn done(&self, e: DoneEvent) {
        let _ = self.0.emit("chat:done", e);
    }
    fn title(&self, e: TitleEvent) {
        let _ = self.0.emit("chat:title", e);
    }
}

fn events(app: &AppHandle) -> Arc<dyn ChatEvents> {
    Arc::new(TauriEvents(app.clone()))
}

#[tauri::command]
pub async fn list_models(state: S<'_>) -> CmdResult<Vec<ModelEntry>> {
    Ok(state.list_models().await)
}

#[tauri::command]
pub async fn list_providers(state: S<'_>) -> CmdResult<Vec<ProviderEntry>> {
    state.list_providers().await
}

#[tauri::command]
pub async fn save_provider(
    state: S<'_>,
    config: ProviderConfig,
    api_key: Option<String>,
) -> CmdResult<ProviderEntry> {
    state.save_provider(config, api_key).await
}

#[tauri::command]
pub async fn delete_provider(state: S<'_>, id: String) -> CmdResult<()> {
    state.delete_provider(&id).await
}

#[tauri::command]
pub async fn test_provider(state: S<'_>, id: String) -> CmdResult<ProviderTestResult> {
    state.test_provider(&id).await
}

#[tauri::command]
pub async fn list_conversations(
    state: S<'_>,
    query: Option<String>,
) -> CmdResult<Vec<ConversationSummary>> {
    state.list_conversations(query).await
}

#[tauri::command]
pub async fn get_conversation(state: S<'_>, id: String) -> CmdResult<ConversationDetail> {
    state.get_conversation(&id).await
}

#[tauri::command]
pub async fn create_conversation(
    state: S<'_>,
    model: Option<String>,
) -> CmdResult<ConversationSummary> {
    state.create_conversation(model).await
}

#[tauri::command]
pub async fn rename_conversation(state: S<'_>, id: String, title: String) -> CmdResult<()> {
    Ok(state.store.rename_conversation(&id, &title).await?)
}

#[tauri::command]
pub async fn set_conversation_pinned(state: S<'_>, id: String, pinned: bool) -> CmdResult<()> {
    Ok(state.store.set_pinned(&id, pinned).await?)
}

#[tauri::command]
pub async fn delete_conversation(state: S<'_>, id: String) -> CmdResult<()> {
    state.delete_conversation(&id).await
}

#[tauri::command]
pub async fn export_conversation(state: S<'_>, id: String, format: String) -> CmdResult<String> {
    state.export_conversation(&id, &format).await
}

#[tauri::command]
pub async fn set_active_leaf(
    state: S<'_>,
    conversation_id: String,
    leaf_id: String,
) -> CmdResult<()> {
    Ok(state
        .store
        .set_active_leaf(&conversation_id, &leaf_id)
        .await?)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // arguments IPC à plat, cf. contract.ts
pub async fn send_message(
    app: AppHandle,
    state: S<'_>,
    conversation_id: String,
    parent_id: Option<String>,
    text: String,
    attachments: Option<Vec<confluo_core::ContentBlock>>,
    model: String,
    effort: Option<ReasoningEffort>,
) -> CmdResult<SendResult> {
    state
        .send_message(
            events(&app),
            &conversation_id,
            parent_id,
            crate::state::UserInput {
                text,
                attachments: attachments.unwrap_or_default(),
            },
            &model,
            effort,
        )
        .await
}

#[tauri::command]
pub async fn regenerate(
    app: AppHandle,
    state: S<'_>,
    conversation_id: String,
    user_message_id: String,
    model: String,
    effort: Option<ReasoningEffort>,
) -> CmdResult<RegenerateResult> {
    state
        .regenerate(
            events(&app),
            &conversation_id,
            &user_message_id,
            &model,
            effort,
        )
        .await
}

#[tauri::command]
pub async fn hf_search(query: String) -> CmdResult<Vec<HfRepo>> {
    hub::search(&query).await
}

#[tauri::command]
pub async fn hf_files(repo: String) -> CmdResult<Vec<GgufFile>> {
    hub::files(&repo).await
}

/// Lance `ollama pull <name>` en tâche de fond ; progression sur `pull:progress`,
/// fin sur `pull:done`. Renvoie l'identifiant du téléchargement.
#[tauri::command]
pub async fn pull_model(
    app: AppHandle,
    state: S<'_>,
    name: String,
    provider_id: Option<String>,
) -> CmdResult<String> {
    let base = state.ollama_base_url(provider_id.as_deref()).await?;
    let pull_id = uuid::Uuid::new_v4().to_string();
    let cancel = state.register_pull(&pull_id);
    let st = Arc::clone(&state);
    let id = pull_id.clone();
    tauri::async_runtime::spawn(async move {
        let progress_app = app.clone();
        let result = hub::pull(&base, &name, &id, cancel, move |p| {
            let _ = progress_app.emit("pull:progress", p);
        })
        .await;
        st.finish_pull(&id);
        if let Err(e) = &result {
            tracing::warn!(model = %name, error = %e, "échec du téléchargement");
        }
        let _ = app.emit(
            "pull:done",
            PullDone {
                pull_id: id,
                name,
                error: result.err(),
            },
        );
    });
    Ok(pull_id)
}

#[tauri::command]
pub async fn cancel_pull(state: S<'_>, pull_id: String) -> CmdResult<()> {
    state.cancel_pull(&pull_id);
    Ok(())
}

#[tauri::command]
pub async fn stop_generation(state: S<'_>, message_id: String) -> CmdResult<()> {
    state.stop_generation(&message_id);
    Ok(())
}

#[tauri::command]
pub async fn get_settings(state: S<'_>) -> CmdResult<AppSettings> {
    Ok(state.store.get_settings().await?)
}

#[tauri::command]
pub async fn save_settings(state: S<'_>, settings: AppSettings) -> CmdResult<AppSettings> {
    state.save_settings(settings).await
}

#[tauri::command]
pub async fn server_status(state: S<'_>) -> CmdResult<ServerStatus> {
    state.server_status().await
}

#[tauri::command]
pub async fn regenerate_server_token(state: S<'_>) -> CmdResult<String> {
    state.regenerate_server_token().await
}

fn home() -> CmdResult<std::path::PathBuf> {
    integrations::home_dir().ok_or_else(|| CmdError::new("io", "dossier utilisateur introuvable"))
}

/// Teste une intégration : clients CLI auto-configurés (config, provider,
/// modèles) ou Rovo Dev (acli, MCP, quota).
#[tauri::command]
pub async fn test_integration(id: String) -> CmdResult<IntegrationTestResult> {
    if id == "rovodev" {
        let st = crate::rovodev::rovodev_status(&home()?);
        let checks = vec![
            IntegrationCheck {
                key: "acli".into(),
                ok: st.acli_found,
                detail: st.acli_path.unwrap_or_default(),
            },
            IntegrationCheck {
                key: "mcp".into(),
                ok: st.mcp_configured,
                detail: st.mcp_path,
            },
            IntegrationCheck {
                key: "quota".into(),
                ok: st.quota_issue.is_none(),
                detail: st.quota_issue.unwrap_or_default(),
            },
        ];
        let ok = checks.iter().all(|c| c.ok);
        return Ok(IntegrationTestResult { id, ok, checks });
    }
    integrations::test(&home()?, &id)
}

/// Résultat d'un test d'endpoint compatible OpenAI (`GET {base}/models`).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointTest {
    pub ok: bool,
    pub models: Option<usize>,
    pub status: Option<u16>,
    pub error: Option<String>,
}

/// Teste un endpoint compatible OpenAI en listant ses modèles.
#[tauri::command]
pub async fn test_openai_endpoint(
    base_url: String,
    api_key: Option<String>,
) -> CmdResult<EndpointTest> {
    let base = base_url.trim().trim_end_matches('/');
    if base.is_empty() || !(base.starts_with("http://") || base.starts_with("https://")) {
        return Err(CmdError::invalid("URL de base invalide"));
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(6))
        .user_agent(confluo_providers::http::user_agent())
        .build()
        .map_err(|e| CmdError::new("network", e.to_string()))?;
    let mut req = client.get(format!("{base}/models"));
    if let Some(key) = api_key.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
        req = req.bearer_auth(key);
    }
    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => {
            return Ok(EndpointTest {
                ok: false,
                models: None,
                status: None,
                error: Some(e.to_string()),
            });
        }
    };
    let status = resp.status();
    if !status.is_success() {
        return Ok(EndpointTest {
            ok: false,
            models: None,
            status: Some(status.as_u16()),
            error: Some(format!("HTTP {}", status.as_u16())),
        });
    }
    match resp.json::<serde_json::Value>().await {
        Ok(v) => Ok(EndpointTest {
            ok: true,
            models: v.get("data").and_then(|d| d.as_array()).map(Vec::len),
            status: Some(status.as_u16()),
            error: None,
        }),
        Err(e) => Ok(EndpointTest {
            ok: false,
            models: None,
            status: Some(status.as_u16()),
            error: Some(e.to_string()),
        }),
    }
}

/// Catalogue complet d'un client connu (ex. `free-pi`), à fusionner dans les
/// modèles manuels d'un provider.
#[tauri::command]
pub async fn import_catalog(id: String) -> CmdResult<Vec<confluo_providers::ManualModel>> {
    crate::catalogs::fetch(&home()?, &id).await
}

#[tauri::command]
pub async fn list_integrations() -> CmdResult<Vec<IntegrationInfo>> {
    Ok(integrations::list(&home()?))
}

#[tauri::command]
pub async fn configure_integration(state: S<'_>, id: String) -> CmdResult<IntegrationInfo> {
    let status = state.server_status().await?;
    let base_url = format!("http://127.0.0.1:{}/v1", status.port);
    let api_key = if status.require_token {
        state
            .secrets
            .get(SERVER_TOKEN_ACCOUNT)
            .await?
            .map(|s| s.expose().to_string())
            .ok_or_else(|| {
                CmdError::new(
                    "no_token",
                    "jeton requis mais absent : générez-en un dans Réglages → Serveur local",
                )
            })?
    } else {
        "confluo-local".to_string()
    };
    let models: Vec<ClientModel> = state
        .list_models()
        .await
        .into_iter()
        .map(|m| ClientModel {
            id: m.id,
            name: m.display_name,
            context_window: m.capabilities.max_context,
            reasoning: m.capabilities.reasoning,
        })
        .collect();
    integrations::configure(&home()?, &id, &base_url, &api_key, &models)
}

// ---------- Sessions d'autres clients (free-pi, pi, Rovo Dev) ----------

#[tauri::command]
pub async fn list_importable_sessions() -> CmdResult<Vec<crate::sessions::SessionInfo>> {
    let home_path = home()?;
    tokio::task::spawn_blocking(move || crate::sessions::scan(&home_path))
        .await
        .map_err(|e| CmdError::new("internal", format!("scan des sessions : {e}")))
}

#[tauri::command]
pub async fn import_session(
    state: S<'_>,
    source: String,
    id: String,
) -> CmdResult<ConversationSummary> {
    let home_path = home()?;
    crate::sessions::import(&state.store, &home_path, &source, &id).await
}

// ---------- Mode Code (agent fichiers + commandes) ----------

use crate::code::{
    ApprovalDecision, ApprovalRequest, ApprovalSink, CodeEvent, CodeEventSink, CodeTurn,
};
use serde::Serialize;

/// Relais des demandes d'approbation vers la fenêtre.
pub struct TauriApprovals(pub AppHandle);

impl ApprovalSink for TauriApprovals {
    fn approval(&self, e: ApprovalRequest) {
        let _ = self.0.emit("code:approval", e);
    }
}

/// Relais des événements typés du mode Code vers la fenêtre.
pub struct TauriCodeEvents(pub AppHandle);

impl CodeEventSink for TauriCodeEvents {
    fn event(&self, e: CodeEvent) {
        let _ = self.0.emit("code:event", e);
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeSendResult {
    /// Message utilisateur inséré ; `None` si la correction a été mise en file
    /// (un tour d'agent est déjà en cours pour cette conversation).
    pub user_message: Option<confluo_store::MessageNode>,
    /// `true` si le texte a été ajouté à la file d'orientation.
    pub queued: bool,
}

const DEFAULT_CONV_TITLE: &str = "Nouvelle conversation";

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn code_send(
    app: AppHandle,
    state: S<'_>,
    conversation_id: String,
    parent_id: Option<String>,
    text: String,
    model: String,
    workspace: String,
    context_files: Option<Vec<String>>,
    approval_level: Option<String>,
    agent_id: Option<String>,
) -> CmdResult<CodeSendResult> {
    let text = text.trim();
    if text.is_empty() {
        return Err(CmdError::invalid("message vide"));
    }
    let agent = agent_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|id| {
            state
                .agents
                .get(id)
                .ok_or_else(|| CmdError::invalid(format!("agent introuvable : {id}")))
        })
        .transpose()?;
    if agent.is_none() && model.trim().is_empty() {
        return Err(CmdError::invalid("aucun modèle sélectionné"));
    }
    // Tour déjà en cours : le texte devient une correction en file
    // (file d'orientation) au lieu d'interrompre l'action en cours.
    if state.code.is_running(&conversation_id) {
        if agent.is_some() {
            return Err(CmdError::invalid(
                "un tour d'agent est déjà en cours pour cette session",
            ));
        }
        state
            .code
            .queue_orientation(&conversation_id, text.to_string());
        let _ = app.emit(
            "code:event",
            CodeEvent::Queue {
                conversation_id: conversation_id.clone(),
                pending: state.code.pending_orientations(&conversation_id),
            },
        );
        return Ok(CodeSendResult {
            user_message: None,
            queued: true,
        });
    }
    let ws = tokio::task::spawn_blocking(move || crate::code::resolve_workspace(&workspace))
        .await
        .map_err(|e| CmdError::new("internal", e.to_string()))??;
    if let Some(def) = agent {
        return code_send_agent(
            app,
            state,
            def,
            conversation_id,
            parent_id,
            text.to_string(),
            model,
            ws,
            approval_level,
        )
        .await;
    }
    // Modèle local GGUF : démarre llama-server avant la boucle d'agent.
    state.ensure_local_model(&model).await?;
    let conv = state.store.get_conversation(&conversation_id).await?;
    let first = conv.title == DEFAULT_CONV_TITLE && parent_id.is_none();
    // Tags : `code` + dossier de travail courant (remplace l'ancien `ws:`).
    let mut tags: Vec<String> = conv
        .tags
        .iter()
        .filter(|t| t.as_str() != "code" && !t.starts_with("ws:"))
        .cloned()
        .collect();
    tags.push("code".to_string());
    tags.push(format!("ws:{}", ws.display()));
    state.store.set_tags(&conversation_id, &tags).await?;

    let user = state
        .store
        .insert_message(confluo_store::NewMessage {
            conversation_id: conversation_id.clone(),
            parent_id: parent_id.clone(),
            role: confluo_core::Role::User,
            content: vec![confluo_core::ContentBlock::text(text)],
            model: None,
            status: confluo_store::MessageStatus::Complete,
        })
        .await?;
    state
        .store
        .set_conversation_model(&conversation_id, Some(&model))
        .await?;
    if first {
        let title = crate::chat::title_from(text);
        if !title.is_empty() {
            state
                .store
                .rename_conversation(&conversation_id, &title)
                .await?;
            let _ = app.emit(
                "chat:title",
                TitleEvent {
                    conversation_id: conversation_id.clone(),
                    title,
                },
            );
        }
    }

    let context_files = context_files.unwrap_or_default();
    let approval_level = crate::code::ApprovalLevel::parse(approval_level.as_deref());
    let ws_ctx = ws.clone();
    let block =
        tokio::task::spawn_blocking(move || crate::context::prompt_block(&ws_ctx, &context_files))
            .await
            .unwrap_or_default();

    let cancel = state.code.register_run(&conversation_id);
    let turn = CodeTurn {
        store: state.store.clone(),
        router: state.router.clone(),
        events: events(&app),
        runtime: state.code.clone(),
        approvals: Arc::new(TauriApprovals(app.clone())),
        sink: Arc::new(TauriCodeEvents(app.clone())),
        mcp: state.mcp.clone(),
        data_dir: state.data_dir.clone(),
        conversation_id: conversation_id.clone(),
        workspace: ws,
        model,
        parent_id: user.id.clone(),
        cancel,
        context_block: block,
        approval_level,
    };
    let st = Arc::clone(&state);
    let cid = conversation_id.clone();
    tauri::async_runtime::spawn(async move {
        turn.run().await;
        st.code.finish_run(&cid);
    });
    Ok(CodeSendResult {
        user_message: Some(user),
        queued: false,
    })
}

#[tauri::command]
pub async fn code_approve(
    state: S<'_>,
    request_id: String,
    decision: ApprovalDecision,
    message: Option<String>,
) -> CmdResult<()> {
    if !state.code.approvals.resolve(&request_id, decision, message) {
        return Err(CmdError::new(
            "not_found",
            "demande d'approbation expirée ou inconnue",
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn code_stop(app: AppHandle, state: S<'_>, conversation_id: String) -> CmdResult<()> {
    state.code.stop(&conversation_id);
    let _ = app.emit(
        "code:event",
        CodeEvent::Queue {
            conversation_id,
            pending: Vec::new(),
        },
    );
    Ok(())
}

/// Événements persistés du mode Code (éditions avec diff, tâches) d'une
/// conversation, du plus ancien au plus récent.
#[tauri::command]
pub async fn code_events(
    state: S<'_>,
    conversation_id: String,
    limit: Option<u32>,
) -> CmdResult<Vec<confluo_store::CodeEventRecord>> {
    Ok(state
        .store
        .list_code_events(&conversation_id, limit.unwrap_or(200))
        .await?)
}

/// Points de contrôle disponibles pour une conversation.
#[tauri::command]
pub async fn code_checkpoints(
    state: S<'_>,
    conversation_id: String,
) -> CmdResult<Vec<crate::checkpoints::Checkpoint>> {
    let dir = state.data_dir.clone();
    tokio::task::spawn_blocking(move || crate::checkpoints::list(&dir, &conversation_id))
        .await
        .map_err(|e| CmdError::new("internal", e.to_string()))
}

/// Restaure les fichiers d'un point de contrôle dans le dossier de travail.
#[tauri::command]
pub async fn code_restore(
    state: S<'_>,
    conversation_id: String,
    checkpoint_id: String,
    workspace: String,
) -> CmdResult<crate::checkpoints::Checkpoint> {
    if state.code.is_running(&conversation_id) {
        return Err(CmdError::invalid(
            "arrêtez le tour en cours avant de revenir à un point de contrôle",
        ));
    }
    let ws = tokio::task::spawn_blocking(move || crate::code::resolve_workspace(&workspace))
        .await
        .map_err(|e| CmdError::new("internal", e.to_string()))??;
    let dir = state.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        crate::checkpoints::restore(&dir, &conversation_id, &ws, &checkpoint_id)
    })
    .await
    .map_err(|e| CmdError::new("internal", e.to_string()))?
    .map_err(CmdError::invalid)
}

/// Lit une police personnalisée choisie sur le disque (woff2/woff/ttf/otf,
/// ≤ 1,5 Mo) et la renvoie en base64 pour la FontFace API de la vue.
#[tauri::command]
pub async fn read_font_file(path: String) -> CmdResult<crate::fonts::FontFile> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Err(CmdError::invalid("chemin de police vide"));
    }
    tokio::task::spawn_blocking(move || crate::fonts::read_font(std::path::Path::new(&trimmed)))
        .await
        .map_err(|e| CmdError::new("internal", e.to_string()))?
}

// ---------- Diagnostics (journal des requêtes) ----------

/// Dernières requêtes (Chat, Code et passerelle locale), erreurs redactées.
#[tauri::command]
pub async fn list_requests(
    state: S<'_>,
    limit: Option<u32>,
) -> CmdResult<Vec<confluo_store::RequestRecord>> {
    Ok(state.store.list_requests(limit.unwrap_or(50)).await?)
}

/// Efface le journal des requêtes.
#[tauri::command]
pub async fn clear_requests(state: S<'_>) -> CmdResult<()> {
    state.store.clear_requests().await?;
    Ok(())
}

// ---------- Contexte du mode Code ----------

/// Serveur MCP tel qu'affiché dans le panneau de contexte du mode Code.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpContextServer {
    pub name: String,
    pub connected: bool,
    pub tools: Vec<String>,
}

/// Contexte du mode Code pour un dossier et une liste de fichiers inclus.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeContextInfo {
    pub workspace: String,
    pub exists: bool,
    pub git_root: Option<String>,
    pub branch: Option<String>,
    pub instructions: Vec<crate::context::ContextFile>,
    pub files: Vec<crate::context::ContextFile>,
    pub mcp_servers: Vec<McpContextServer>,
}

/// Décrit le contexte du mode Code : dossier, branche Git, instructions
/// projet, fichiers inclus (taille et jetons estimés) et outils MCP actifs.
#[tauri::command]
pub async fn code_context(
    state: S<'_>,
    workspace: String,
    files: Vec<String>,
) -> CmdResult<CodeContextInfo> {
    let mcp_servers = state
        .mcp
        .list()
        .await
        .into_iter()
        .filter(|s| s.config.enabled)
        .map(|s| McpContextServer {
            name: s.config.name,
            connected: s.connected,
            tools: s.tools.into_iter().map(|t| t.name).collect(),
        })
        .collect();
    let ws_label = workspace.trim().to_string();
    let info = tokio::task::spawn_blocking(move || {
        let path = std::path::PathBuf::from(&ws_label);
        let canon = crate::paths::canonical(&path).ok();
        let Some(canon) = canon.filter(|p| p.is_dir()) else {
            return CodeContextInfo {
                workspace: ws_label,
                exists: false,
                git_root: None,
                branch: None,
                instructions: Vec::new(),
                files: Vec::new(),
                mcp_servers: Vec::new(),
            };
        };
        let git = crate::context::git_info(&canon);
        let instructions = crate::context::instructions(&canon);
        let file_infos = crate::context::included_files(&canon, &files);
        CodeContextInfo {
            workspace: canon.display().to_string(),
            exists: true,
            git_root: git.as_ref().map(|(r, _)| r.display().to_string()),
            branch: git.and_then(|(_, b)| b),
            instructions,
            files: file_infos,
            mcp_servers: Vec::new(),
        }
    })
    .await
    .map_err(|e| CmdError::new("internal", e.to_string()))?;
    Ok(CodeContextInfo {
        mcp_servers,
        ..info
    })
}

// ---------- Serveurs MCP ----------

use crate::mcp::{self, McpServerConfig, McpServerView};

#[tauri::command]
pub async fn mcp_list_servers(state: S<'_>) -> CmdResult<Vec<McpServerView>> {
    mcp::list(&state.mcp).await
}

#[tauri::command]
pub async fn mcp_save_server(
    state: S<'_>,
    config: McpServerConfig,
) -> CmdResult<Vec<McpServerView>> {
    mcp::save(&state.mcp, config).await
}

#[tauri::command]
pub async fn mcp_delete_server(state: S<'_>, name: String) -> CmdResult<Vec<McpServerView>> {
    mcp::remove(&state.mcp, &name).await
}

#[tauri::command]
pub async fn mcp_import_config(state: S<'_>, config_json: String) -> CmdResult<Vec<McpServerView>> {
    mcp::import_config(&state.mcp, &config_json).await
}

#[tauri::command]
pub async fn mcp_refresh(state: S<'_>) -> CmdResult<Vec<McpServerView>> {
    mcp::refresh(&state.mcp).await
}

// ---------- Voix : dictée ----------

/// Transcrit un enregistrement audio (base64) via le fournisseur de dictée
/// configuré (`/audio/transcriptions`, format OpenAI Whisper).
#[tauri::command]
pub async fn transcribe_audio(
    state: S<'_>,
    audio_base64: String,
    mime_type: String,
) -> CmdResult<String> {
    let bytes = crate::voice::decode_base64(&audio_base64).map_err(CmdError::invalid)?;
    crate::voice::validate_audio(&mime_type, &bytes).map_err(CmdError::invalid)?;
    let settings = state.store.get_settings().await?;
    crate::voice::transcribe(
        &state.store,
        state.secrets.as_ref(),
        &settings.voice,
        &mime_type,
        &bytes,
    )
    .await
}

// ---------- Rovo Dev : diagnostic et MCP ----------

#[tauri::command]
pub async fn rovodev_status() -> CmdResult<crate::rovodev::RovoStatus> {
    Ok(crate::rovodev::rovodev_status(&home()?))
}

#[tauri::command]
pub async fn configure_rovodev_mcp(
    command: Option<String>,
) -> CmdResult<crate::rovodev::RovoStatus> {
    let cmd = command
        .as_deref()
        .map(str::trim)
        .filter(|c| !c.is_empty())
        .unwrap_or("confluo");
    crate::rovodev::configure_rovodev_mcp(&home()?, cmd)
}

// ---------- Modèles locaux (GGUF / llama.cpp) ----------

use crate::local::LocalModelView;

#[tauri::command]
pub async fn local_list_models(state: S<'_>) -> CmdResult<Vec<LocalModelView>> {
    Ok(state.local.views().await)
}

#[tauri::command]
pub async fn local_import_model(state: S<'_>, path: String) -> CmdResult<Vec<LocalModelView>> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(CmdError::invalid(
            "indiquez le chemin d'un fichier .gguf ou d'un dossier",
        ));
    }
    let engine = state.local.clone();
    let p = std::path::PathBuf::from(trimmed);
    tokio::task::spawn_blocking(move || engine.import_path(&p))
        .await
        .map_err(|e| CmdError::new("local_engine", e.to_string()))?
        .map_err(|e| CmdError::new("local_model", e))?;
    state.sync_local_provider().await?;
    Ok(state.local.views().await)
}

#[tauri::command]
pub async fn local_scan_models(state: S<'_>) -> CmdResult<Vec<LocalModelView>> {
    let engine = state.local.clone();
    let dirs = crate::local::LocalEngine::default_scan_dirs(engine.data_dir());
    let _ = tokio::task::spawn_blocking(move || engine.scan_dirs(&dirs))
        .await
        .map_err(|e| CmdError::new("local_engine", e.to_string()))?;
    state.sync_local_provider().await?;
    Ok(state.local.views().await)
}

#[tauri::command]
pub async fn local_remove_model(state: S<'_>, id: String) -> CmdResult<Vec<LocalModelView>> {
    if state.local.status().await.is_some_and(|r| r.model_id == id) {
        state.local.stop().await;
    }
    state
        .local
        .remove(&id)
        .map_err(|e| CmdError::new("local_model", e))?;
    state.sync_local_provider().await?;
    Ok(state.local.views().await)
}

#[tauri::command]
pub async fn local_load_model(state: S<'_>, id: String) -> CmdResult<Vec<LocalModelView>> {
    state.ensure_local_model(&format!("local/{id}")).await?;
    Ok(state.local.views().await)
}

/// Enregistre un fichier texte dans le dossier Téléchargements de
/// l'utilisateur (téléchargement fiable dans la webview, sans dialogue) et
/// renvoie le chemin écrit. Un suffixe ` (n)` évite d'écraser un fichier existant.
#[tauri::command]
pub async fn save_download(filename: String, content: String) -> CmdResult<String> {
    let raw = filename.trim();
    if raw.is_empty() || raw.len() > 200 || raw.contains(['/', '\\', ':', '\0']) {
        return Err(CmdError::invalid("nom de fichier invalide"));
    }
    let home = home()?;
    let dir = home.join("Downloads");
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| CmdError::new("io", format!("dossier Téléchargements inaccessible : {e}")))?;
    let path = std::path::Path::new(raw);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("fichier");
    let ext = path.extension().and_then(|s| s.to_str());
    let mut target = dir.join(raw);
    let mut n = 1u32;
    while tokio::fs::try_exists(&target).await.unwrap_or(false) {
        let name = match ext {
            Some(e) => format!("{stem} ({n}).{e}"),
            None => format!("{stem} ({n})"),
        };
        target = dir.join(name);
        n += 1;
        if n > 999 {
            return Err(CmdError::new("io", "trop de fichiers de même nom"));
        }
    }
    tokio::fs::write(&target, content.as_bytes())
        .await
        .map_err(|e| CmdError::new("io", format!("écriture impossible : {e}")))?;
    Ok(target.display().to_string())
}

// ---------- Voix : lecture système (TTS) ----------

#[tauri::command]
pub async fn tts_list_voices() -> CmdResult<Vec<crate::voice::TtsVoice>> {
    crate::voice::list_tts_voices().await
}

#[tauri::command]
pub async fn tts_speak(text: String, voice: Option<String>, rate: f32) -> CmdResult<()> {
    crate::voice::tts_speak(text, voice, rate).await
}

#[tauri::command]
pub async fn tts_stop() -> CmdResult<()> {
    crate::voice::tts_stop()
}

// ---------- Hubs de modèles : HF / ModelScope, Ollama, LM Studio ----------

#[tauri::command]
pub async fn hub_search(source: String, query: String) -> CmdResult<Vec<HfRepo>> {
    hub::search_source(&source, &query).await
}

#[tauri::command]
pub async fn hub_files(source: String, repo: String) -> CmdResult<Vec<GgufFile>> {
    hub::files_source(&source, &repo).await
}

/// Modèles déjà installés dans Ollama (`/api/tags`).
#[tauri::command]
pub async fn ollama_installed(
    state: S<'_>,
    provider_id: Option<String>,
) -> CmdResult<Vec<hub::OllamaModel>> {
    let base = state.ollama_base_url(provider_id.as_deref()).await?;
    hub::ollama_tags(&base).await
}

/// Fichiers GGUF présents dans les dossiers de modèles LM Studio.
#[tauri::command]
pub async fn lmstudio_scan() -> CmdResult<Vec<hub::LocalGguf>> {
    let home = home()?;
    tokio::task::spawn_blocking(move || {
        let dirs = hub::lmstudio_dirs(&home);
        hub::scan_lmstudio(&dirs)
    })
    .await
    .map_err(|e| CmdError::new("internal", format!("scan LM Studio : {e}")))
}

/// Téléchargements de hubs en cours ou terminés.
#[tauri::command]
pub async fn hub_downloads(state: S<'_>) -> CmdResult<Vec<crate::downloads::HubDownloadView>> {
    Ok(state.downloads.list())
}

fn valid_hub_repo(repo: &str) -> bool {
    let mut parts = repo.split('/');
    let (Some(owner), Some(name), None) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    let ok = |s: &str| {
        !s.is_empty()
            && s.len() <= 96
            && !s.starts_with('.')
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    };
    ok(owner) && ok(name)
}

fn valid_hub_file(file: &str) -> bool {
    !file.is_empty()
        && file.len() <= 512
        && !file.starts_with('/')
        && !file.contains('\\')
        && !file
            .split('/')
            .any(|seg| seg.is_empty() || seg == "." || seg == "..")
        && file.to_ascii_lowercase().ends_with(".gguf")
}

fn spawn_hub_worker(
    app: AppHandle,
    state: std::sync::Arc<AppState>,
    id: String,
    token: tokio_util::sync::CancellationToken,
) {
    tauri::async_runtime::spawn(async move {
        let emit = |state: &AppState| {
            if let Some(view) = state.downloads.view(&id) {
                let _ = app.emit("hub:progress", view);
            }
        };
        let Some((spec, dests)) = state.downloads.spec_and_dests(&id) else {
            return;
        };
        emit(&state);
        let client = match reqwest::Client::builder()
            .connect_timeout(confluo_providers::http::CONNECT_TIMEOUT)
            .user_agent(confluo_providers::http::user_agent())
            .build()
        {
            Ok(c) => c,
            Err(e) => {
                state
                    .downloads
                    .finish(&id, "error", Some(format!("client HTTP : {e}")));
                emit(&state);
                return;
            }
        };
        for (i, file) in spec.files.iter().enumerate() {
            if token.is_cancelled() {
                break;
            }
            let dest = &dests[i];
            let part = crate::downloads::part_path(dest);
            // Octets déjà sur disque pour les parties précédentes.
            let prev_done: u64 = dests[..i]
                .iter()
                .map(|d| {
                    let p = if d.exists() {
                        d.clone()
                    } else {
                        crate::downloads::part_path(d)
                    };
                    std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0)
                })
                .sum();
            let url = crate::downloads::file_url(&spec.source, &spec.repo, file);
            let st = state.clone();
            let idc = id.clone();
            let appc = app.clone();
            let res = crate::downloads::fetch_to_part(&client, &url, &part, &token, move |bytes| {
                st.downloads.set_received(&idc, prev_done + bytes);
                if let Some(view) = st.downloads.view(&idc) {
                    let _ = appc.emit("hub:progress", view);
                }
            })
            .await;
            match res {
                Ok(crate::downloads::TransferOutcome::Completed) => continue,
                Ok(crate::downloads::TransferOutcome::Interrupted) => break,
                Err(e) => {
                    state.downloads.finish(&id, "error", Some(e));
                    emit(&state);
                    return;
                }
            }
        }
        if state.downloads.was_cancelled(&id) {
            crate::downloads::cleanup_parts(&dests);
            state.downloads.finish(&id, "cancelled", None);
            emit(&state);
            return;
        }
        if token.is_cancelled() {
            state.downloads.finish(&id, "paused", None);
            emit(&state);
            return;
        }
        if let Err(e) = crate::downloads::finalize_parts(&dests) {
            state.downloads.finish(&id, "error", Some(e));
            emit(&state);
            return;
        }
        let first = dests.first().cloned();
        let Some(first) = first else {
            state
                .downloads
                .finish(&id, "error", Some("aucun fichier téléchargé".into()));
            emit(&state);
            return;
        };
        let engine = state.local.clone();
        let imported = tokio::task::spawn_blocking(move || engine.import_path(&first)).await;
        match imported {
            Ok(Ok(models)) => {
                if let Some(m) = models.first() {
                    state.downloads.set_local_id(&id, &m.id);
                }
                if let Err(e) = state.sync_local_provider().await {
                    tracing::warn!(error = %e, "synchronisation du provider local impossible");
                }
                state.downloads.finish(&id, "done", None);
            }
            Ok(Err(e)) => {
                state
                    .downloads
                    .finish(&id, "error", Some(format!("import du modèle : {e}")));
            }
            Err(e) => {
                state
                    .downloads
                    .finish(&id, "error", Some(format!("import du modèle : {e}")));
            }
        }
        emit(&state);
    });
}

/// Démarre un téléchargement direct (avec reprise) et renvoie son identifiant.
#[tauri::command]
pub async fn hub_download(
    app: AppHandle,
    state: S<'_>,
    source: String,
    repo: String,
    files: Vec<String>,
    name: String,
    total: Option<u64>,
) -> CmdResult<String> {
    if !matches!(source.as_str(), "huggingface" | "modelscope") {
        return Err(CmdError::invalid(format!("source inconnue : {source}")));
    }
    if !valid_hub_repo(&repo) {
        return Err(CmdError::invalid(
            "dépôt invalide (attendu : propriétaire/nom)",
        ));
    }
    if files.is_empty() || !files.iter().all(|f| valid_hub_file(f)) {
        return Err(CmdError::invalid("fichier .gguf invalide"));
    }
    let dir = crate::downloads::hub_dir(&state.data_dir);
    let dests: Vec<std::path::PathBuf> = files
        .iter()
        .map(|f| dir.join(crate::downloads::local_file_name(&repo, f)))
        .collect();
    let display = {
        let n = name.trim();
        if n.is_empty() {
            dests
                .first()
                .and_then(|d| d.file_stem())
                .and_then(|s| s.to_str())
                .unwrap_or("modèle")
                .to_string()
        } else {
            n.chars().take(120).collect()
        }
    };
    let id = uuid::Uuid::new_v4().to_string();
    let spec = crate::downloads::DownloadSpec {
        source,
        repo,
        files,
        name: display,
        total,
    };
    let (view, token) = state.downloads.install(id.clone(), spec, dests);
    let _ = app.emit("hub:progress", view);
    spawn_hub_worker(app, Arc::clone(&state), id.clone(), token);
    Ok(id)
}

/// Met en pause un téléchargement (le fichier partiel est conservé).
#[tauri::command]
pub async fn hub_download_pause(app: AppHandle, state: S<'_>, id: String) -> CmdResult<()> {
    if !state.downloads.pause(&id) {
        return Err(CmdError::invalid("ce téléchargement n'est pas en cours"));
    }
    if let Some(view) = state.downloads.view(&id) {
        let _ = app.emit("hub:progress", view);
    }
    Ok(())
}

/// Reprend un téléchargement en pause ou en erreur (requête HTTP Range).
#[tauri::command]
pub async fn hub_download_resume(app: AppHandle, state: S<'_>, id: String) -> CmdResult<()> {
    let Some(token) = state.downloads.resume(&id) else {
        return Err(CmdError::invalid("ce téléchargement n'est pas en pause"));
    };
    if let Some(view) = state.downloads.view(&id) {
        let _ = app.emit("hub:progress", view);
    }
    spawn_hub_worker(app, Arc::clone(&state), id, token);
    Ok(())
}

/// Annule un téléchargement et supprime les fichiers partiels.
#[tauri::command]
pub async fn hub_download_cancel(app: AppHandle, state: S<'_>, id: String) -> CmdResult<()> {
    if !state.downloads.cancel(&id) {
        state.downloads.remove(&id);
        return Ok(());
    }
    if let Some(view) = state.downloads.view(&id)
        && view.status == "cancelled"
    {
        let _ = app.emit("hub:progress", view);
    }
    Ok(())
}

/// Retire un téléchargement terminé de la liste.
#[tauri::command]
pub async fn hub_download_remove(state: S<'_>, id: String) -> CmdResult<()> {
    state.downloads.remove(&id);
    Ok(())
}

// ---------- Fournisseurs d'agents du mode Code (ACP / CLI) ----------

/// Démarre un tour d'agent externe (ACP ou enveloppe CLI) pour une
/// conversation du mode Code.
#[allow(clippy::too_many_arguments)]
async fn code_send_agent(
    app: AppHandle,
    state: S<'_>,
    def: crate::agents::AgentDefinition,
    conversation_id: String,
    parent_id: Option<String>,
    text: String,
    model: String,
    ws: std::path::PathBuf,
    approval_level: Option<String>,
) -> CmdResult<CodeSendResult> {
    let conv = state.store.get_conversation(&conversation_id).await?;
    let first = conv.title == DEFAULT_CONV_TITLE && parent_id.is_none();
    let mut tags: Vec<String> = conv
        .tags
        .iter()
        .filter(|t| t.as_str() != "code" && !t.starts_with("ws:") && !t.starts_with("agent:"))
        .cloned()
        .collect();
    tags.push("code".to_string());
    tags.push(format!("ws:{}", ws.display()));
    tags.push(format!("agent:{}", def.id));
    state.store.set_tags(&conversation_id, &tags).await?;

    let user = state
        .store
        .insert_message(confluo_store::NewMessage {
            conversation_id: conversation_id.clone(),
            parent_id: parent_id.clone(),
            role: confluo_core::Role::User,
            content: vec![confluo_core::ContentBlock::text(text.clone())],
            model: None,
            status: confluo_store::MessageStatus::Complete,
        })
        .await?;
    if first {
        let title = crate::chat::title_from(&text);
        if !title.is_empty() {
            state
                .store
                .rename_conversation(&conversation_id, &title)
                .await?;
            let _ = app.emit(
                "chat:title",
                TitleEvent {
                    conversation_id: conversation_id.clone(),
                    title,
                },
            );
        }
    }
    let cancel = state.code.register_run(&conversation_id);
    let turn = crate::agents::AgentTurn {
        store: state.store.clone(),
        events: events(&app),
        sink: Arc::new(TauriCodeEvents(app.clone())),
        runtime: state.code.clone(),
        approvals: Arc::new(TauriApprovals(app.clone())),
        agents: state.agents.clone(),
        secrets: state.secrets.clone(),
        definition: def,
        conversation_id: conversation_id.clone(),
        workspace: ws,
        model: (!model.trim().is_empty()).then(|| model.trim().to_string()),
        parent_id: user.id.clone(),
        text,
        approval_level: crate::code::ApprovalLevel::parse(approval_level.as_deref()),
        cancel,
    };
    let st = Arc::clone(&state);
    let cid = conversation_id.clone();
    tauri::async_runtime::spawn(async move {
        turn.run().await;
        st.code.finish_run(&cid);
    });
    Ok(CodeSendResult {
        user_message: Some(user),
        queued: false,
    })
}

/// Liste les agents configurés (définition + présence de la commande).
#[tauri::command]
pub async fn agents_list(state: S<'_>) -> CmdResult<Vec<crate::agents::AgentView>> {
    Ok(state.agents.list())
}

/// Enregistre (ou met à jour) un agent après validation.
#[tauri::command]
pub async fn agents_save(
    state: S<'_>,
    definition: crate::agents::AgentDefinition,
) -> CmdResult<crate::agents::AgentDefinition> {
    state.agents.save(definition)
}

/// Supprime un agent et ferme ses sessions ACP actives.
#[tauri::command]
pub async fn agents_delete(state: S<'_>, id: String) -> CmdResult<()> {
    state.agents.delete(&id).await
}

/// Teste une définition (non enregistrée ou enregistrée) : commande,
/// authentification et poignée de main ACP.
#[tauri::command]
pub async fn agents_test(
    state: S<'_>,
    definition: crate::agents::AgentDefinition,
) -> CmdResult<crate::agents::AgentTestResult> {
    Ok(crate::agents::test_agent(&definition, state.secrets.as_ref()).await)
}

/// Importe une définition depuis un JSON et l'enregistre.
#[tauri::command]
pub async fn agents_import(
    state: S<'_>,
    json: String,
) -> CmdResult<crate::agents::AgentDefinition> {
    state.agents.import(&json)
}

/// Exporte une définition en JSON (sans secret).
#[tauri::command]
pub async fn agents_export(state: S<'_>, id: String) -> CmdResult<String> {
    state.agents.export(&id)
}

/// Enregistre (ou supprime si vide) un secret d'agent référencé `secret:<nom>`
/// dans ses variables d'environnement. Stocké dans le trousseau du système.
#[tauri::command]
pub async fn agent_set_secret(
    state: S<'_>,
    agent_id: String,
    name: String,
    value: Option<String>,
) -> CmdResult<()> {
    if state.agents.get(&agent_id).is_none() {
        return Err(CmdError::new("not_found", "agent introuvable"));
    }
    let name = name.trim();
    let ok = !name.is_empty()
        && name.len() <= 32
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !ok {
        return Err(CmdError::invalid(
            "nom de secret invalide (lettres, chiffres, - et _ uniquement)",
        ));
    }
    let account = crate::agents::agent_account(&agent_id, name);
    match value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
    {
        Some(secret) => state
            .secrets
            .set(&account, &secret)
            .await
            .map_err(|e| CmdError::new("keyring", e.to_string())),
        None => state
            .secrets
            .delete(&account)
            .await
            .map_err(|e| CmdError::new("keyring", e.to_string())),
    }
}

/// Liste un dossier du projet pour le volet Fichiers du mode Code.
#[tauri::command]
pub async fn code_list_dir(
    workspace: String,
    path: String,
) -> CmdResult<Vec<crate::code::DirEntryInfo>> {
    tokio::task::spawn_blocking(move || {
        let ws = crate::code::resolve_workspace(&workspace)?;
        crate::code::dir_entries(&ws, &path).map_err(CmdError::invalid)
    })
    .await
    .map_err(|e| CmdError::new("internal", e.to_string()))?
}

/// Lit un fichier texte du projet (numéroté, 200 Ko max) pour le volet Fichiers.
#[tauri::command]
pub async fn code_read_file(workspace: String, path: String) -> CmdResult<String> {
    tokio::task::spawn_blocking(move || {
        let ws = crate::code::resolve_workspace(&workspace)?;
        let limit = serde_json::json!({"path": path, "limit": 800});
        crate::code::read_file(&ws, &limit).map_err(CmdError::invalid)
    })
    .await
    .map_err(|e| CmdError::new("internal", e.to_string()))?
}

/// Lit le contenu brut d'un fichier texte (éditeur du volet Fichiers).
#[tauri::command]
pub async fn code_read_raw(workspace: String, path: String) -> CmdResult<String> {
    tokio::task::spawn_blocking(move || {
        let ws = crate::code::resolve_workspace(&workspace)?;
        crate::code::read_text_file(&ws, &path).map_err(CmdError::invalid)
    })
    .await
    .map_err(|e| CmdError::new("internal", e.to_string()))?
}

/// Enregistre le contenu texte d'un fichier existant du projet.
#[tauri::command]
pub async fn code_write_file(workspace: String, path: String, content: String) -> CmdResult<usize> {
    tokio::task::spawn_blocking(move || {
        let ws = crate::code::resolve_workspace(&workspace)?;
        crate::code::save_text_file(&ws, &path, &content).map_err(CmdError::invalid)
    })
    .await
    .map_err(|e| CmdError::new("internal", e.to_string()))?
}

/// Événement de données du terminal interactif (`terminal:data`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalDataEvent {
    pub id: String,
    pub data: String,
}

/// Événement de fin du terminal interactif (`terminal:exit`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalExitEvent {
    pub id: String,
    pub code: Option<i32>,
}

fn terminal_emitter(app: &AppHandle) -> crate::terminal::Emitter {
    let app = app.clone();
    std::sync::Arc::new(move |ev| match ev {
        crate::terminal::TerminalEvent::Data { id, data } => {
            let _ = app.emit("terminal:data", TerminalDataEvent { id, data });
        }
        crate::terminal::TerminalEvent::Exit { id, code } => {
            let _ = app.emit("terminal:exit", TerminalExitEvent { id, code });
        }
    })
}

/// Ouvre un terminal interactif (shell du dossier de travail) pour un onglet.
#[tauri::command]
pub async fn terminal_open(
    app: AppHandle,
    state: S<'_>,
    id: String,
    workspace: String,
    cols: Option<u16>,
    rows: Option<u16>,
) -> CmdResult<()> {
    let id = id.trim().to_string();
    if id.is_empty() || id.len() > 128 {
        return Err(CmdError::invalid("identifiant de terminal invalide"));
    }
    let _ = (cols, rows);
    let ws = tokio::task::spawn_blocking(move || crate::code::resolve_workspace(&workspace))
        .await
        .map_err(|e| CmdError::new("internal", e.to_string()))??;
    state
        .terminals
        .open(&id, &ws, terminal_emitter(&app))
        .map_err(CmdError::invalid)
}

/// Écrit dans le stdin du shell du terminal interactif.
#[tauri::command]
pub async fn terminal_write(state: S<'_>, id: String, data: String) -> CmdResult<()> {
    if data.len() > 64 * 1024 {
        return Err(CmdError::invalid("entrée terminal trop volumineuse"));
    }
    if state.terminals.write(&id, &data) {
        Ok(())
    } else {
        Err(CmdError::invalid("terminal fermé ou inconnu"))
    }
}

/// Redimensionne le terminal (sans PTY, vérifie seulement la session).
#[tauri::command]
pub async fn terminal_resize(state: S<'_>, id: String, cols: u16, rows: u16) -> CmdResult<()> {
    if state.terminals.resize(&id, cols, rows) {
        Ok(())
    } else {
        Err(CmdError::invalid("terminal fermé ou inconnu"))
    }
}

/// Ferme le terminal interactif (tue le shell).
#[tauri::command]
pub async fn terminal_close(state: S<'_>, id: String) -> CmdResult<()> {
    state.terminals.close(&id);
    Ok(())
}
