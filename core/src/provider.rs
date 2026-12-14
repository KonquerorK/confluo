//! Trait `Provider` : contrat unique pour toutes les sources de modèles.

use std::pin::Pin;

use async_trait::async_trait;
use futures::Stream;
use serde::{Deserialize, Serialize};

use crate::chunk::{ChatChunk, ChatResponse, Usage};
use crate::error::ProviderError;
use crate::message::ChatRequest;
use crate::model::{Capabilities, ModelInfo, SourceKind};

/// Flux de chunks. **Le drop du flux doit annuler la requête HTTP amont.**
pub type ChatStream = Pin<Box<dyn Stream<Item = Result<ChatChunk, ProviderError>> + Send>>;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EmbeddingsRequest {
    pub model: String,
    pub input: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EmbeddingsResponse {
    pub embeddings: Vec<Vec<f32>>,
    #[serde(default)]
    pub usage: Option<Usage>,
}

#[async_trait]
pub trait Provider: Send + Sync {
    /// Identifiant de source unique (préfixe `source/` des modèles), ex. `openai`.
    fn id(&self) -> &str;

    /// Famille de source (Cloud / serveur local / moteur intégré).
    fn kind(&self) -> SourceKind;

    /// Liste dynamique des modèles disponibles.
    async fn list_models(&self) -> Result<Vec<ModelInfo>, ProviderError>;

    /// Génération complète (non streamée).
    async fn chat(&self, req: ChatRequest) -> Result<ChatResponse, ProviderError>;

    /// Génération streamée.
    async fn chat_stream(&self, req: ChatRequest) -> Result<ChatStream, ProviderError>;

    /// Embeddings ; non supporté par défaut.
    async fn embeddings(
        &self,
        _req: EmbeddingsRequest,
    ) -> Result<EmbeddingsResponse, ProviderError> {
        Err(ProviderError::Unsupported("embeddings".into()))
    }

    /// Capacités d'un modèle. Implémentation par défaut : recherche dans
    /// `list_models`, sinon capacités vides.
    async fn capabilities(&self, model: &str) -> Result<Capabilities, ProviderError> {
        Ok(self
            .list_models()
            .await?
            .into_iter()
            .find(|m| m.id == model)
            .map(|m| m.capabilities)
            .unwrap_or_default())
    }

    /// Appel peu coûteux pour vérifier la configuration (clé, URL).
    async fn validate(&self) -> Result<(), ProviderError> {
        self.list_models().await.map(|_| ())
    }
}
