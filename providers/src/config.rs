//! Configuration (non secrète) d'un provider et fabrique d'adapters.
//!
//! **Contrat partagé** avec `store`, `server`, `cli` et `app` : ne pas changer
//! les noms de champs sans migrer les données existantes.

use std::collections::BTreeMap;
use std::sync::Arc;

use confluo_core::{ModelRef, Provider, ProviderError, Secret};
use serde::{Deserialize, Serialize};

/// Type d'adapter.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProviderKind {
    #[serde(rename = "openai")]
    OpenAi,
    Anthropic,
    Ollama,
    /// Tout provider compatible OpenAI (DeepSeek, Groq, Mistral, xAI, LM Studio,
    /// llama.cpp server, vLLM…), configurable sans recompiler.
    #[serde(rename = "openai_compatible")]
    OpenAiCompatible,
}

impl ProviderKind {
    pub fn needs_api_key(self) -> bool {
        matches!(self, Self::OpenAi | Self::Anthropic)
    }

    pub fn default_base_url(self) -> Option<&'static str> {
        match self {
            Self::OpenAi => Some("https://api.openai.com/v1"),
            Self::Anthropic => Some("https://api.anthropic.com"),
            Self::Ollama => Some("http://127.0.0.1:11434"),
            Self::OpenAiCompatible => None,
        }
    }
}

fn default_true() -> bool {
    true
}

/// Configuration persistée (SQLite). La clé API n'y figure **jamais** : elle
/// vit dans le keyring, sous le compte `provider:<id>`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConfig {
    /// Préfixe de source (`openai`, `groq`, `lmstudio`…), validé par
    /// [`ModelRef::is_valid_source`].
    pub id: String,
    pub kind: ProviderKind,
    pub display_name: String,
    /// Surcharge de l'URL de base (obligatoire pour `openai_compatible`).
    #[serde(default)]
    pub base_url: Option<String>,
    /// En-têtes supplémentaires **non secrets**.
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// Pour `openai_compatible` : serveur local (LM Studio, llama.cpp…) plutôt que cloud.
    #[serde(default)]
    pub local: bool,
    /// Modèles ajoutés à la main (ou importés), fusionnés avec `/models`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub models: Vec<crate::manual::ManualModel>,
}

impl ProviderConfig {
    /// Valide la configuration avant persistance ou construction.
    pub fn validate(&self) -> Result<(), ProviderError> {
        if !ModelRef::is_valid_source(&self.id) {
            return Err(ProviderError::BadRequest(format!(
                "identifiant de source invalide « {} » : minuscules, chiffres, - et _ uniquement",
                self.id
            )));
        }
        let url = self.effective_base_url().ok_or_else(|| {
            ProviderError::BadRequest(
                "URL de base requise pour un provider OpenAI-compatible".into(),
            )
        })?;
        if !(url.starts_with("http://") || url.starts_with("https://")) {
            return Err(ProviderError::BadRequest(format!(
                "URL de base invalide : {url}"
            )));
        }
        Ok(())
    }

    pub fn effective_base_url(&self) -> Option<String> {
        self.base_url
            .clone()
            .filter(|u| !u.trim().is_empty())
            .or_else(|| self.kind.default_base_url().map(str::to_string))
            .map(|u| u.trim().trim_end_matches('/').to_string())
    }
}

/// Construit l'adapter correspondant à la configuration.
pub fn build_provider(
    cfg: &ProviderConfig,
    api_key: Option<Secret>,
) -> Result<Arc<dyn Provider>, ProviderError> {
    cfg.validate()?;
    crate::build_impl(cfg, api_key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serde_shape_is_stable() {
        let cfg: ProviderConfig = serde_json::from_str(
            r#"{"id":"groq","kind":"openai_compatible","displayName":"Groq","baseUrl":"https://api.groq.com/openai/v1/"}"#,
        )
        .expect("parse");
        assert!(cfg.enabled);
        assert_eq!(cfg.kind, ProviderKind::OpenAiCompatible);
        assert_eq!(
            cfg.effective_base_url().as_deref(),
            Some("https://api.groq.com/openai/v1")
        );
        assert!(cfg.validate().is_ok());
        let json = serde_json::to_string(&ProviderKind::OpenAi).expect("ser");
        assert_eq!(json, r#""openai""#);
    }

    #[test]
    fn validation() {
        let mut cfg = ProviderConfig {
            id: "Bad Id".into(),
            kind: ProviderKind::OpenAi,
            display_name: "x".into(),
            base_url: None,
            headers: BTreeMap::new(),
            enabled: true,
            local: false,
            models: Vec::new(),
        };
        assert!(cfg.validate().is_err());
        cfg.id = "custom".into();
        cfg.kind = ProviderKind::OpenAiCompatible;
        assert!(cfg.validate().is_err(), "base_url requise");
        cfg.base_url = Some("ftp://x".into());
        assert!(cfg.validate().is_err());
    }
}
