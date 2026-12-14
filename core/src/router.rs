//! Routeur : résolution des noms de modèles (alias, `source/modèle`, nom nu),
//! retries avec backoff + jitter, fallback **uniquement avant le premier chunk**,
//! verrouillage « mode confidentialité » sur les sources locales.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use futures::StreamExt;
use serde::{Deserialize, Serialize};

use crate::chunk::ChatResponse;
use crate::error::ProviderError;
use crate::message::ChatRequest;
use crate::model::{ModelInfo, SourceKind};
use crate::model_ref::ModelRef;
use crate::provider::{ChatStream, EmbeddingsRequest, EmbeddingsResponse, Provider};

/// Politique de retry par cible.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct RetryPolicy {
    /// Nombre de nouvelles tentatives après le premier essai.
    pub max_retries: u32,
    pub base_delay: Duration,
    pub max_delay: Duration,
}

impl Default for RetryPolicy {
    fn default() -> Self {
        Self {
            max_retries: 2,
            base_delay: Duration::from_millis(500),
            max_delay: Duration::from_secs(20),
        }
    }
}

impl RetryPolicy {
    /// Délai avant la tentative `attempt` (0 = premier retry). `Retry-After`
    /// prime s'il est fourni et raisonnable ; sinon backoff exponentiel avec
    /// jitter dans [50 %, 100 %].
    pub fn delay(&self, attempt: u32, err: &ProviderError) -> Option<Duration> {
        if let Some(ra) = err.retry_after() {
            // Un Retry-After démesuré : on n'attend pas, on passe au fallback.
            return (ra <= self.max_delay * 3).then_some(ra);
        }
        let exp = self
            .base_delay
            .saturating_mul(2u32.saturating_pow(attempt))
            .min(self.max_delay);
        let jitter = 0.5 + fastrand::f64() * 0.5;
        Some(exp.mul_f64(jitter))
    }
}

/// Modèle listé par le routeur, avec sa référence complète.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RoutedModel {
    pub reference: ModelRef,
    pub kind: SourceKind,
    pub info: ModelInfo,
}

/// Cible concrète d'une requête.
#[derive(Clone)]
pub struct Target {
    pub provider: Arc<dyn Provider>,
    pub reference: ModelRef,
}

pub struct Router {
    providers: RwLock<HashMap<String, Arc<dyn Provider>>>,
    aliases: RwLock<HashMap<String, Vec<ModelRef>>>,
    retry: RwLock<RetryPolicy>,
    local_only: AtomicBool,
}

impl Default for Router {
    fn default() -> Self {
        Self::new(RetryPolicy::default())
    }
}

fn poisoned() -> ProviderError {
    ProviderError::Decode("état interne du routeur corrompu".into())
}

impl Router {
    pub fn new(retry: RetryPolicy) -> Self {
        Self {
            providers: RwLock::new(HashMap::new()),
            aliases: RwLock::new(HashMap::new()),
            retry: RwLock::new(retry),
            local_only: AtomicBool::new(false),
        }
    }

    /// Enregistre (ou remplace) un provider sous son `id()`.
    pub fn register(&self, provider: Arc<dyn Provider>) {
        if let Ok(mut map) = self.providers.write() {
            map.insert(provider.id().to_string(), provider);
        }
    }

    pub fn unregister(&self, id: &str) -> bool {
        self.providers
            .write()
            .map(|mut m| m.remove(id).is_some())
            .unwrap_or(false)
    }

    pub fn provider(&self, id: &str) -> Option<Arc<dyn Provider>> {
        self.providers.read().ok()?.get(id).cloned()
    }

    pub fn providers(&self) -> Vec<Arc<dyn Provider>> {
        let mut v: Vec<_> = self
            .providers
            .read()
            .map(|m| m.values().cloned().collect())
            .unwrap_or_default();
        v.sort_by(|a: &Arc<dyn Provider>, b| a.id().cmp(b.id()));
        v
    }

    /// Définit un alias (`fast`, `smart`, `local`…) vers une liste ordonnée de cibles.
    pub fn set_alias(&self, name: impl Into<String>, targets: Vec<ModelRef>) {
        if let Ok(mut map) = self.aliases.write() {
            map.insert(name.into(), targets);
        }
    }

    pub fn remove_alias(&self, name: &str) -> bool {
        self.aliases
            .write()
            .map(|mut m| m.remove(name).is_some())
            .unwrap_or(false)
    }

    pub fn aliases(&self) -> HashMap<String, Vec<ModelRef>> {
        self.aliases.read().map(|m| m.clone()).unwrap_or_default()
    }

    pub fn set_retry_policy(&self, policy: RetryPolicy) {
        if let Ok(mut p) = self.retry.write() {
            *p = policy;
        }
    }

    /// Mode confidentialité : seules les sources locales sont utilisables.
    pub fn set_local_only(&self, on: bool) {
        self.local_only.store(on, Ordering::SeqCst);
    }

    pub fn local_only(&self) -> bool {
        self.local_only.load(Ordering::SeqCst)
    }

    fn allowed(&self, p: &Arc<dyn Provider>) -> bool {
        !self.local_only() || p.kind().is_local()
    }

    /// Résout un nom en cibles ordonnées.
    /// 1. alias → liste ; 2. `source/modèle` ; 3. nom nu → modèles locaux.
    pub async fn resolve(&self, name: &str) -> Result<Vec<Target>, ProviderError> {
        let name = name.trim();
        let alias = self
            .aliases
            .read()
            .map_err(|_| poisoned())?
            .get(name)
            .cloned();
        let refs: Vec<ModelRef> = if let Some(list) = alias {
            list
        } else if let Ok(r) = name.parse::<ModelRef>() {
            if self.provider(&r.source).is_some() {
                vec![r]
            } else {
                self.find_bare(name).await
            }
        } else {
            self.find_bare(name).await
        };

        let mut blocked = false;
        let targets: Vec<Target> = refs
            .into_iter()
            .filter_map(|r| {
                let p = self.provider(&r.source)?;
                if self.allowed(&p) {
                    Some(Target {
                        provider: p,
                        reference: r,
                    })
                } else {
                    blocked = true;
                    None
                }
            })
            .collect();

        if targets.is_empty() {
            if blocked {
                return Err(ProviderError::Unsupported(format!(
                    "mode confidentialité actif : « {name} » n'est pas un modèle local"
                )));
            }
            return Err(ProviderError::ModelNotFound(name.to_string()));
        }
        Ok(targets)
    }

    /// Cherche un nom nu parmi les modèles des sources locales.
    async fn find_bare(&self, name: &str) -> Vec<ModelRef> {
        let mut out = Vec::new();
        for p in self.providers().into_iter().filter(|p| p.kind().is_local()) {
            if let Ok(models) = p.list_models().await {
                if models.iter().any(|m| m.id == name) {
                    out.push(ModelRef::new(p.id(), name));
                }
            }
        }
        out
    }

    /// Tous les modèles de toutes les sources autorisées. Une source en erreur
    /// est ignorée (journalisée) plutôt que de faire échouer la liste entière.
    pub async fn list_models(&self) -> Vec<RoutedModel> {
        let providers: Vec<_> = self
            .providers()
            .into_iter()
            .filter(|p| self.allowed(p))
            .collect();
        let lists = futures::future::join_all(providers.iter().map(|p| p.list_models())).await;
        let mut out = Vec::new();
        for (p, res) in providers.iter().zip(lists) {
            match res {
                Ok(models) => out.extend(models.into_iter().map(|info| RoutedModel {
                    reference: ModelRef::new(p.id(), info.id.clone()),
                    kind: p.kind(),
                    info,
                })),
                Err(e) => {
                    tracing::warn!(source = p.id(), error = %e, "liste des modèles indisponible")
                }
            }
        }
        out
    }

    fn policy(&self) -> RetryPolicy {
        self.retry.read().map(|p| *p).unwrap_or_default()
    }

    /// Génération complète avec retries et fallback.
    pub async fn chat(&self, req: ChatRequest) -> Result<(ModelRef, ChatResponse), ProviderError> {
        let targets = self.resolve(&req.model).await?;
        let policy = self.policy();
        let mut last = ProviderError::ModelNotFound(req.model.clone());
        for t in targets {
            let mut r = req.clone();
            r.model = t.reference.model.clone();
            match with_retries(&policy, &t.reference, || t.provider.chat(r.clone())).await {
                Ok(resp) => return Ok((t.reference, resp)),
                Err(e) if e.allows_fallback() => {
                    tracing::warn!(target_model = %t.reference, error = %e, "fallback");
                    last = e;
                }
                Err(e) => return Err(e),
            }
        }
        Err(last)
    }

    /// Génération streamée. Retry et fallback jusqu'au **premier chunk** ; ensuite,
    /// les erreurs sont transmises telles quelles dans le flux.
    pub async fn chat_stream(
        &self,
        req: ChatRequest,
    ) -> Result<(ModelRef, ChatStream), ProviderError> {
        let targets = self.resolve(&req.model).await?;
        let policy = self.policy();
        let mut last = ProviderError::ModelNotFound(req.model.clone());
        for t in targets {
            let mut r = req.clone();
            r.model = t.reference.model.clone();
            let attempt = with_retries(&policy, &t.reference, || async {
                let mut stream = t.provider.chat_stream(r.clone()).await?;
                match stream.next().await {
                    Some(Ok(first)) => {
                        let s: ChatStream =
                            Box::pin(futures::stream::once(async { Ok(first) }).chain(stream));
                        Ok(s)
                    }
                    Some(Err(e)) => Err(e),
                    None => Ok(Box::pin(futures::stream::empty()) as ChatStream),
                }
            })
            .await;
            match attempt {
                Ok(s) => return Ok((t.reference, s)),
                Err(e) if e.allows_fallback() => {
                    tracing::warn!(target_model = %t.reference, error = %e, "fallback");
                    last = e;
                }
                Err(e) => return Err(e),
            }
        }
        Err(last)
    }

    pub async fn embeddings(
        &self,
        req: EmbeddingsRequest,
    ) -> Result<(ModelRef, EmbeddingsResponse), ProviderError> {
        let targets = self.resolve(&req.model).await?;
        let policy = self.policy();
        let mut last = ProviderError::ModelNotFound(req.model.clone());
        for t in targets {
            let mut r = req.clone();
            r.model = t.reference.model.clone();
            match with_retries(&policy, &t.reference, || t.provider.embeddings(r.clone())).await {
                Ok(resp) => return Ok((t.reference, resp)),
                Err(e) if e.allows_fallback() => last = e,
                Err(e) => return Err(e),
            }
        }
        Err(last)
    }
}

async fn with_retries<T, F, Fut>(
    policy: &RetryPolicy,
    target: &ModelRef,
    mut f: F,
) -> Result<T, ProviderError>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<T, ProviderError>>,
{
    let mut attempt = 0;
    loop {
        match f().await {
            Ok(v) => return Ok(v),
            Err(e) if e.is_retryable() && attempt < policy.max_retries => {
                let Some(delay) = policy.delay(attempt, &e) else {
                    return Err(e);
                };
                tracing::debug!(target_model = %target, attempt, ?delay, error = %e, "retry");
                tokio::time::sleep(delay).await;
                attempt += 1;
            }
            Err(e) => return Err(e),
        }
    }
}

#[cfg(test)]
mod tests;
