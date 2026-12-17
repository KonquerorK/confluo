//! Adapters de providers derrière le trait `confluo_core::Provider`.
//!
//! - [`openai_compat::OpenAiCompat`] : OpenAI et tout serveur compatible ;
//! - [`anthropic::Anthropic`] : API Messages native ;
//! - [`ollama::Ollama`] : API native Ollama.
//!
//! Contrat public partagé : [`ProviderConfig`], [`ProviderKind`], [`build_provider`].

pub mod anthropic;
pub mod capabilities;
pub mod config;
pub mod http;
pub mod manual;
pub mod ollama;
pub mod openai_compat;
pub mod stream;

pub use config::{ProviderConfig, ProviderKind, build_provider};
pub use manual::ManualModel;

use std::sync::Arc;

use confluo_core::{Provider, ProviderError, Secret, SourceKind};

use crate::openai_compat::{OpenAiCompat, OpenAiCompatOptions, Quirks};

pub(crate) fn build_impl(
    cfg: &ProviderConfig,
    api_key: Option<Secret>,
) -> Result<Arc<dyn Provider>, ProviderError> {
    let base = cfg
        .effective_base_url()
        .ok_or_else(|| ProviderError::BadRequest("URL de base manquante".into()))?;
    let inner: Arc<dyn Provider> = match cfg.kind {
        ProviderKind::OpenAi => Arc::new(OpenAiCompat::new(OpenAiCompatOptions {
            id: cfg.id.clone(),
            kind: SourceKind::Cloud,
            base_url: base,
            api_key,
            headers: cfg.headers.clone(),
            quirks: Quirks::OPENAI,
            require_key: true,
        })?),
        ProviderKind::OpenAiCompatible => Arc::new(OpenAiCompat::new(OpenAiCompatOptions {
            id: cfg.id.clone(),
            kind: if cfg.local {
                SourceKind::LocalServer
            } else {
                SourceKind::Cloud
            },
            base_url: base,
            api_key,
            headers: cfg.headers.clone(),
            quirks: Quirks::COMPATIBLE,
            require_key: false,
        })?),
        ProviderKind::Anthropic => Arc::new(anthropic::Anthropic::new(
            cfg.id.clone(),
            base,
            api_key,
            &cfg.headers,
        )?),
        ProviderKind::Ollama => Arc::new(ollama::Ollama::new(
            cfg.id.clone(),
            base,
            api_key,
            &cfg.headers,
        )?),
    };
    Ok(manual::WithManualModels::wrap(inner, &cfg.models))
}
