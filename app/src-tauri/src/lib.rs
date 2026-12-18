//! Application desktop Confluo (Tauri 2) : fenêtre, barre système, instance
//! unique, serveur local intégré et commandes IPC.

pub mod acp;
pub mod agents;
pub mod catalogs;
pub mod chat;
pub mod checkpoints;
pub mod code;
pub mod commands;
pub mod context;
pub mod downloads;
pub mod error;
pub mod fonts;
pub mod hub;
pub mod integrations;
pub mod local;
pub mod mcp;
pub mod paths;
pub mod rovodev;
pub mod sessions;
pub mod state;
pub mod terminal;
pub mod textdiff;
pub mod voice;

use std::sync::Arc;

use confluo_core::redact::RedactingMakeWriter;
use confluo_store::{KeyringSecretStore, default_data_dir};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WindowEvent};

use crate::state::AppState;

fn init_logging() {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| {
        tracing_subscriber::EnvFilter::new("warn,confluo_desktop_lib=info,confluo_server=info")
    });
    let _ = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(RedactingMakeWriter::new(std::io::stderr))
        .with_target(false)
        .try_init();
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Afficher Confluo", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quitter Confluo", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Confluo")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "show" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = e
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

pub fn run() {
    init_logging();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app)
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = default_data_dir();
            let state =
                tauri::async_runtime::block_on(AppState::open(&dir, Arc::new(KeyringSecretStore)))?;
            tracing::info!(data_dir = %dir.display(), "Confluo démarré");
            let state = Arc::new(state);
            app.manage(state.clone());
            let mcp_state = state.clone();
            tauri::async_runtime::spawn(async move {
                mcp_state.mcp.connect_enabled().await;
            });
            // Progression des téléchargements du moteur local (llama.cpp, Whisper).
            let progress_app = app.handle().clone();
            state.local.set_notifier(Arc::new(move |p| {
                use tauri::Emitter;
                let _ = progress_app.emit("engine:progress", p);
            }));
            let local_state = state.clone();
            tauri::async_runtime::spawn(async move {
                local_state.init_local().await;
            });
            tauri::async_runtime::spawn(async move { state.restart_server().await });
            create_tray(app.handle())?;
            Ok(())
        })
        // Fermer la fenêtre la masque : le serveur local reste disponible
        // (quitter via l'icône de la barre système).
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event
                && window.label() == "main"
            {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_models,
            commands::list_providers,
            commands::save_provider,
            commands::delete_provider,
            commands::test_provider,
            commands::list_conversations,
            commands::get_conversation,
            commands::create_conversation,
            commands::rename_conversation,
            commands::set_conversation_pinned,
            commands::delete_conversation,
            commands::export_conversation,
            commands::set_active_leaf,
            commands::send_message,
            commands::regenerate,
            commands::stop_generation,
            commands::get_settings,
            commands::save_settings,
            commands::server_status,
            commands::regenerate_server_token,
            commands::list_integrations,
            commands::configure_integration,
            commands::rovodev_status,
            commands::configure_rovodev_mcp,
            commands::local_list_models,
            commands::local_import_model,
            commands::local_scan_models,
            commands::local_remove_model,
            commands::local_load_model,
            commands::import_catalog,
            commands::hf_search,
            commands::hf_files,
            commands::pull_model,
            commands::cancel_pull,
            commands::list_importable_sessions,
            commands::import_session,
            commands::code_send,
            commands::code_approve,
            commands::code_stop,
            commands::code_events,
            commands::code_checkpoints,
            commands::code_restore,
            commands::code_list_dir,
            commands::code_read_file,
            commands::code_read_raw,
            commands::code_write_file,
            commands::terminal_open,
            commands::terminal_write,
            commands::terminal_resize,
            commands::terminal_close,
            commands::agents_list,
            commands::agents_save,
            commands::agents_delete,
            commands::agents_test,
            commands::agents_import,
            commands::agents_export,
            commands::agent_set_secret,
            commands::mcp_list_servers,
            commands::mcp_save_server,
            commands::mcp_delete_server,
            commands::mcp_import_config,
            commands::mcp_refresh,
            commands::transcribe_audio,
            commands::save_download,
            commands::tts_list_voices,
            commands::tts_speak,
            commands::tts_stop,
            commands::code_context,
            commands::list_requests,
            commands::clear_requests,
            commands::read_font_file,
            commands::test_integration,
            commands::test_openai_endpoint,
            commands::hub_search,
            commands::hub_files,
            commands::ollama_installed,
            commands::lmstudio_scan,
            commands::hub_downloads,
            commands::hub_download,
            commands::hub_download_pause,
            commands::hub_download_resume,
            commands::hub_download_cancel,
            commands::hub_download_remove,
        ])
        .build(tauri::generate_context!());

    let app = match app {
        Ok(a) => a,
        Err(e) => {
            tracing::error!(error = %e, "démarrage de Confluo impossible");
            std::process::exit(1);
        }
    };
    app.run(|handle, event| {
        if let RunEvent::Exit = event
            && let Some(state) = handle.try_state::<Arc<AppState>>()
        {
            let state = state.inner().clone();
            tauri::async_runtime::block_on(async move { state.shutdown().await });
        }
    });
}
