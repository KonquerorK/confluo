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
use crate::integrations::{self, ClientModel, IntegrationInfo};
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
