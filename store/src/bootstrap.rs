//! Construction du routeur à partir de la base et du keyring (CLI et app).

use std::collections::BTreeMap;
use std::sync::Arc;

use confluo_core::router::Router;
use confluo_providers::{ProviderConfig, ProviderKind, build_provider};

use crate::db::Store;
use crate::error::Result;
use crate::secrets::{SecretStore, provider_account};

/// Provider Ollama par défaut, inséré au premier lancement.
pub fn default_ollama() -> ProviderConfig {
    ProviderConfig {
        id: "ollama".into(),
        kind: ProviderKind::Ollama,
        display_name: "Ollama".into(),
        base_url: Some("http://127.0.0.1:11434".into()),
        headers: BTreeMap::new(),
        enabled: true,
        local: true,
        models: Vec::new(),
    }
}

/// Insère la configuration par défaut si aucun provider n'existe.
pub async fn seed_defaults(store: &Store) -> Result<()> {
    if store.providers_is_empty().await? {
        tracing::info!("premier lancement : ajout du provider Ollama local par défaut");
        store.save_provider(&default_ollama()).await?;
    }
    Ok(())
}

/// Crée un routeur configuré.
pub async fn build_router(store: &Store, secrets: &dyn SecretStore) -> Result<Arc<Router>> {
    let router = Arc::new(Router::default());
    reload_router(&router, store, secrets).await?;
    Ok(router)
}

/// Recharge providers, alias et mode confidentialité **en place** (après une
/// modification des réglages). Un provider invalide est journalisé et ignoré.
pub async fn reload_router(
    router: &Router,
    store: &Store,
    secrets: &dyn SecretStore,
) -> Result<()> {
    seed_defaults(store).await?;
    let configs = store.list_providers().await?;

    let mut built = Vec::new();
    for cfg in configs.iter().filter(|c| c.enabled) {
        let key = match secrets.get(&provider_account(&cfg.id)).await {
            Ok(k) => k,
            Err(e) => {
                tracing::warn!(provider = %cfg.id, error = %e, "clé illisible dans le keyring");
                None
            }
        };
        match build_provider(cfg, key) {
            Ok(p) => built.push(p),
            Err(e) => tracing::warn!(provider = %cfg.id, error = %e, "provider ignoré"),
        }
    }

    for p in router.providers() {
        router.unregister(p.id());
    }
    for p in built {
        router.register(p);
    }
    for name in router.aliases().into_keys() {
        router.remove_alias(&name);
    }
    for (name, targets) in store.list_aliases().await? {
        router.set_alias(name, targets);
    }
    router.set_local_only(store.get_settings().await?.privacy_mode);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::secrets::MemorySecretStore;
    use confluo_core::ModelRef;

    #[tokio::test]
    async fn seeds_ollama_and_reloads() {
        let store = Store::open_in_memory().await.expect("store");
        let secrets = MemorySecretStore::new();
        let router = build_router(&store, &secrets).await.expect("router");
        assert_eq!(
            router
                .providers()
                .iter()
                .map(|p| p.id().to_string())
                .collect::<Vec<_>>(),
            vec!["ollama"]
        );

        let mut cfg = default_ollama();
        cfg.id = "lmstudio".into();
        cfg.kind = ProviderKind::OpenAiCompatible;
        cfg.base_url = Some("http://127.0.0.1:1234/v1".into());
        store.save_provider(&cfg).await.expect("save");
        let mut off = default_ollama();
        off.enabled = false;
        store.save_provider(&off).await.expect("disable");
        store
            .set_alias("fast", &[ModelRef::new("lmstudio", "qwen")])
            .await
            .expect("alias");
        let mut s = store.get_settings().await.expect("settings");
        s.privacy_mode = true;
        store.save_settings(&s).await.expect("save settings");

        reload_router(&router, &store, &secrets)
            .await
            .expect("reload");
        assert_eq!(
            router
                .providers()
                .iter()
                .map(|p| p.id().to_string())
                .collect::<Vec<_>>(),
            vec!["lmstudio"]
        );
        assert!(router.aliases().contains_key("fast"));
        assert!(router.local_only());
    }
}
