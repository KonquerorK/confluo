//! Métadonnées de modèles et capacités.

use serde::{Deserialize, Serialize};

/// Famille de source, pour le regroupement Cloud / Local dans l'UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    /// Provider cloud (OpenAI, Anthropic, OpenAI-compatible distant…).
    Cloud,
    /// Serveur local externe (Ollama, LM Studio, llama.cpp server…).
    LocalServer,
    /// Moteur local intégré (sidecar llama.cpp).
    LocalEngine,
}

impl SourceKind {
    pub fn is_local(self) -> bool {
        matches!(self, Self::LocalServer | Self::LocalEngine)
    }
}

/// Capacités d'un modèle.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Capabilities {
    pub vision: bool,
    pub tools: bool,
    pub json_mode: bool,
    pub reasoning: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_context: Option<u32>,
}

/// Un modèle exposé par un provider.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ModelInfo {
    /// Identifiant propre au provider (ex. `gpt-4o`, `llama3.1:8b`).
    pub id: String,
    /// Nom lisible.
    pub display_name: String,
    pub capabilities: Capabilities,
}

impl ModelInfo {
    pub fn new(id: impl Into<String>) -> Self {
        let id = id.into();
        Self {
            display_name: id.clone(),
            id,
            capabilities: Capabilities::default(),
        }
    }

    pub fn with_capabilities(mut self, capabilities: Capabilities) -> Self {
        self.capabilities = capabilities;
        self
    }
}
