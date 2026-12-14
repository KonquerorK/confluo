//! Serveur local compatible OpenAI (`/v1/chat/completions`, `/v1/models`,
//! `/v1/embeddings`) au-dessus du routeur Confluo.
//!
//! Sécurité : `127.0.0.1` par défaut ; écoute réseau refusée sans token ; token
//! comparé en temps constant ; CORS fermé par défaut ; corps limité ; prompts
//! jamais journalisés sauf option explicite.

mod app;
pub mod sink;
pub mod wire;

use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use confluo_core::Secret;
use confluo_core::router::Router;
use thiserror::Error;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

pub use app::{AppState, KEEP_ALIVE, app};
pub use sink::{NoopSink, RequestLog, RequestSink};

/// Port par défaut.
pub const DEFAULT_PORT: u16 = 11500;
/// Taille maximale d'un corps de requête (images base64 comprises).
pub const DEFAULT_MAX_BODY: usize = 32 * 1024 * 1024;
/// Délai laissé aux flux en cours lors de l'arrêt.
pub const SHUTDOWN_GRACE: Duration = Duration::from_secs(5);

#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub bind: SocketAddr,
    pub token: Option<Secret>,
    pub cors_origins: Vec<String>,
    pub max_body_bytes: usize,
    pub log_prompts: bool,
}

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            bind: SocketAddr::from((Ipv4Addr::LOCALHOST, DEFAULT_PORT)),
            token: None,
            cors_origins: Vec::new(),
            max_body_bytes: DEFAULT_MAX_BODY,
            log_prompts: false,
        }
    }
}

#[derive(Debug, Error)]
pub enum ServerError {
    #[error(
        "écoute sur {0} refusée sans token : activez « token requis » pour exposer le serveur au réseau"
    )]
    InsecureBind(SocketAddr),
    #[error(
        "le port {0} est déjà utilisé : changez de port dans Réglages → Serveur local ou arrêtez l'autre programme"
    )]
    PortInUse(u16),
    #[error("configuration invalide : {0}")]
    Config(String),
    #[error("erreur réseau du serveur : {0}")]
    Io(#[from] std::io::Error),
}

/// Serveur démarré.
pub struct ServerHandle {
    addr: SocketAddr,
    stop: Option<oneshot::Sender<()>>,
    task: JoinHandle<std::io::Result<()>>,
}

impl ServerHandle {
    pub fn addr(&self) -> SocketAddr {
        self.addr
    }

    /// URL de base à donner aux clients OpenAI (`http://127.0.0.1:11500/v1`).
    pub fn base_url(&self) -> String {
        format!("http://{}/v1", self.addr)
    }

    pub fn is_running(&self) -> bool {
        !self.task.is_finished()
    }

    /// Arrêt gracieux, puis forcé après [`SHUTDOWN_GRACE`] (flux SSE ouverts).
    pub async fn shutdown(mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        if tokio::time::timeout(SHUTDOWN_GRACE, &mut self.task)
            .await
            .is_err()
        {
            tracing::warn!("arrêt gracieux trop long : fermeture forcée des connexions");
            self.task.abort();
        }
    }
}

/// Démarre le serveur (port 0 accepté pour les tests).
pub async fn serve(
    cfg: ServerConfig,
    router: Arc<Router>,
    sink: Arc<dyn RequestSink>,
) -> Result<ServerHandle, ServerError> {
    if !cfg.bind.ip().is_loopback() && cfg.token.as_ref().is_none_or(Secret::is_empty) {
        return Err(ServerError::InsecureBind(cfg.bind));
    }
    let app = app(
        AppState {
            router,
            token: cfg.token.filter(|t| !t.is_empty()),
            sink,
            log_prompts: cfg.log_prompts,
        },
        &cfg.cors_origins,
        cfg.max_body_bytes,
    )
    .map_err(ServerError::Config)?;

    let listener = tokio::net::TcpListener::bind(cfg.bind).await.map_err(|e| {
        if e.kind() == std::io::ErrorKind::AddrInUse {
            ServerError::PortInUse(cfg.bind.port())
        } else {
            ServerError::Io(e)
        }
    })?;
    let addr = listener.local_addr()?;
    let (tx, rx) = oneshot::channel::<()>();
    let task = tokio::spawn(async move {
        axum::serve(listener, app)
            .with_graceful_shutdown(async {
                let _ = rx.await;
            })
            .await
    });
    tracing::info!(%addr, "serveur local compatible OpenAI démarré");
    Ok(ServerHandle {
        addr,
        stop: Some(tx),
        task,
    })
}
