//! Modèles déclarés manuellement sur un provider.
//!
//! Certains endpoints n'exposent qu'une partie de leur catalogue via
//! `/models` (ex. free-pi : un seul modèle annoncé, plus de 30 utilisables).
//! [`WithManualModels`] fusionne la liste dynamique et la liste manuelle ; si
//! `/models` échoue (endpoint absent), la liste manuelle reste utilisable.

use std::collections::HashSet;
use std::sync::Arc;

use async_trait::async_trait;
use confluo_core::{
    ChatRequest, ChatResponse, ChatStream, EmbeddingsRequest, EmbeddingsResponse, ModelInfo,
    Provider, ProviderError, SourceKind,
};
use serde::{Deserialize, Serialize};

/// Modèle ajouté à la main (ou importé d'un catalogue externe).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualModel {
    /// Identifiant envoyé tel quel au provider.
    pub id: String,
    /// Nom lisible ; l'identifiant à défaut.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
}

impl ManualModel {
    pub fn new(id: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            display_name: None,
        }
    }

    fn info(&self) -> ModelInfo {
        let mut m =
            ModelInfo::new(self.id.clone()).with_capabilities(crate::capabilities::guess(&self.id));
        if let Some(name) = self.display_name.as_ref().filter(|n| !n.trim().is_empty()) {
            m.display_name = name.trim().to_string();
        }
        m
    }
}

/// Normalise une liste saisie : identifiants rognés, vides et doublons retirés.
pub fn normalize(models: &[ManualModel]) -> Vec<ManualModel> {
    let mut seen = HashSet::new();
    models
        .iter()
        .filter_map(|m| {
            let id = m.id.trim();
            (!id.is_empty() && seen.insert(id.to_string())).then(|| ManualModel {
                id: id.to_string(),
                display_name: m
                    .display_name
                    .as_ref()
                    .map(|n| n.trim().to_string())
                    .filter(|n| !n.is_empty()),
            })
        })
        .collect()
}

/// Décorateur qui ajoute des modèles manuels à un provider.
pub struct WithManualModels {
    inner: Arc<dyn Provider>,
    manual: Vec<ManualModel>,
}

impl WithManualModels {
    pub fn wrap(inner: Arc<dyn Provider>, manual: &[ManualModel]) -> Arc<dyn Provider> {
        let manual = normalize(manual);
        if manual.is_empty() {
            return inner;
        }
        Arc::new(Self { inner, manual })
    }

    fn merge(&self, dynamic: Vec<ModelInfo>) -> Vec<ModelInfo> {
        let mut out = dynamic;
        for m in &self.manual {
            match out.iter_mut().find(|d| d.id == m.id) {
                // Le nom manuel prime (ex. libellés du catalogue free-pi).
                Some(d) => {
                    if let Some(name) = &m.display_name {
                        d.display_name = name.clone();
                    }
                }
                None => out.push(m.info()),
            }
        }
        out
    }
}

#[async_trait]
impl Provider for WithManualModels {
    fn id(&self) -> &str {
        self.inner.id()
    }

    fn kind(&self) -> SourceKind {
        self.inner.kind()
    }

    async fn list_models(&self) -> Result<Vec<ModelInfo>, ProviderError> {
        match self.inner.list_models().await {
            Ok(list) => Ok(self.merge(list)),
            // Clé invalide : l'erreur doit rester visible.
            Err(ProviderError::Auth) => Err(ProviderError::Auth),
            Err(_) => Ok(self.merge(Vec::new())),
        }
    }

    async fn chat(&self, req: ChatRequest) -> Result<ChatResponse, ProviderError> {
        self.inner.chat(req).await
    }

    async fn chat_stream(&self, req: ChatRequest) -> Result<ChatStream, ProviderError> {
        self.inner.chat_stream(req).await
    }

    async fn embeddings(
        &self,
        req: EmbeddingsRequest,
    ) -> Result<EmbeddingsResponse, ProviderError> {
        self.inner.embeddings(req).await
    }

    async fn validate(&self) -> Result<(), ProviderError> {
        self.inner.validate().await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fake(Result<Vec<ModelInfo>, ProviderError>);

    #[async_trait]
    impl Provider for Fake {
        fn id(&self) -> &str {
            "fake"
        }
        fn kind(&self) -> SourceKind {
            SourceKind::Cloud
        }
        async fn list_models(&self) -> Result<Vec<ModelInfo>, ProviderError> {
            self.0.clone()
        }
        async fn chat(&self, _: ChatRequest) -> Result<ChatResponse, ProviderError> {
            Err(ProviderError::Unsupported("chat".into()))
        }
        async fn chat_stream(&self, _: ChatRequest) -> Result<ChatStream, ProviderError> {
            Err(ProviderError::Unsupported("chat".into()))
        }
    }

    fn named(id: &str, name: &str) -> ManualModel {
        ManualModel {
            id: id.into(),
            display_name: Some(name.into()),
        }
    }

    #[tokio::test]
    async fn merges_and_dedupes() {
        let inner = Arc::new(Fake(Ok(vec![ModelInfo::new("a")])));
        let p = WithManualModels::wrap(
            inner,
            &[
                named("a", "A!"),
                ManualModel::new(" b "),
                ManualModel::new("b"),
                ManualModel::new(""),
            ],
        );
        let list = p.list_models().await.expect("list");
        let ids: Vec<_> = list
            .iter()
            .map(|m| (m.id.as_str(), m.display_name.as_str()))
            .collect();
        assert_eq!(ids, vec![("a", "A!"), ("b", "b")]);
    }

    #[tokio::test]
    async fn survives_missing_models_endpoint_but_not_auth() {
        let p = WithManualModels::wrap(
            Arc::new(Fake(Err(ProviderError::ModelNotFound("models".into())))),
            &[ManualModel::new("x")],
        );
        assert_eq!(p.list_models().await.expect("list").len(), 1);
        let p = WithManualModels::wrap(
            Arc::new(Fake(Err(ProviderError::Auth))),
            &[ManualModel::new("x")],
        );
        assert_eq!(p.list_models().await.err(), Some(ProviderError::Auth));
    }

    #[test]
    fn empty_list_returns_inner_unchanged() {
        let inner: Arc<dyn Provider> = Arc::new(Fake(Ok(vec![])));
        let wrapped = WithManualModels::wrap(inner.clone(), &[]);
        assert!(Arc::ptr_eq(&inner, &wrapped));
    }
}
