//! Adapters de providers derrière le trait `confluo_core::Provider`.
//!
//! STUB : à compléter (openai_compat, openai, anthropic, ollama). Le contrat
//! public est `config::{ProviderConfig, ProviderKind, build_provider}`.

pub mod config;

pub use config::{ProviderConfig, ProviderKind, build_provider};

use std::sync::Arc;

use confluo_core::{Provider, ProviderError, Secret};

pub(crate) fn build_impl(
    cfg: &ProviderConfig,
    _api_key: Option<Secret>,
) -> Result<Arc<dyn Provider>, ProviderError> {
    Err(ProviderError::Unsupported(format!(
        "adapter {:?} pas encore implémenté",
        cfg.kind
    )))
}
