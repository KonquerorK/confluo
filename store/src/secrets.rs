//! Secrets (clés API, token du serveur) : keyring système uniquement.
//! Jamais en base, jamais en clair dans un fichier, jamais dans les logs.

use std::collections::HashMap;
use std::sync::Mutex;

use async_trait::async_trait;
use confluo_core::Secret;

use crate::error::{Result, StoreError};

/// Service keyring de l'application.
pub const KEYRING_SERVICE: &str = "confluo";
/// Compte du token du serveur local.
pub const SERVER_TOKEN_ACCOUNT: &str = "server:token";

/// Compte keyring de la clé d'un provider.
pub fn provider_account(id: &str) -> String {
    format!("provider:{id}")
}

#[async_trait]
pub trait SecretStore: Send + Sync {
    async fn get(&self, account: &str) -> Result<Option<Secret>>;
    async fn set(&self, account: &str, value: &str) -> Result<()>;
    /// Supprimer un secret absent n'est pas une erreur.
    async fn delete(&self, account: &str) -> Result<()>;
}

/// Keyring natif (Windows Credential Manager, Keychain, Secret Service).
/// Les appels sont bloquants : exécutés dans `spawn_blocking`.
#[derive(Debug, Default, Clone, Copy)]
pub struct KeyringSecretStore;

fn kr_err(e: keyring::Error) -> StoreError {
    StoreError::Keyring(e.to_string())
}

async fn blocking<T, F>(f: F) -> Result<T>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T> + Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| StoreError::Join(e.to_string()))?
}

#[async_trait]
impl SecretStore for KeyringSecretStore {
    async fn get(&self, account: &str) -> Result<Option<Secret>> {
        let account = account.to_string();
        blocking(move || {
            let entry = keyring::Entry::new(KEYRING_SERVICE, &account).map_err(kr_err)?;
            match entry.get_password() {
                Ok(v) => Ok(Some(Secret::new(v))),
                Err(keyring::Error::NoEntry) => Ok(None),
                Err(e) => Err(kr_err(e)),
            }
        })
        .await
    }

    async fn set(&self, account: &str, value: &str) -> Result<()> {
        let account = account.to_string();
        let value = Secret::new(value);
        blocking(move || {
            keyring::Entry::new(KEYRING_SERVICE, &account)
                .map_err(kr_err)?
                .set_password(value.expose())
                .map_err(kr_err)
        })
        .await
    }

    async fn delete(&self, account: &str) -> Result<()> {
        let account = account.to_string();
        blocking(move || {
            let entry = keyring::Entry::new(KEYRING_SERVICE, &account).map_err(kr_err)?;
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(e) => Err(kr_err(e)),
            }
        })
        .await
    }
}

/// Stockage en mémoire (tests, mode éphémère).
#[derive(Default)]
pub struct MemorySecretStore {
    inner: Mutex<HashMap<String, Secret>>,
}

impl MemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, HashMap<String, Secret>>> {
        self.inner
            .lock()
            .map_err(|_| StoreError::Keyring("verrou empoisonné".into()))
    }
}

#[async_trait]
impl SecretStore for MemorySecretStore {
    async fn get(&self, account: &str) -> Result<Option<Secret>> {
        Ok(self.lock()?.get(account).cloned())
    }

    async fn set(&self, account: &str, value: &str) -> Result<()> {
        self.lock()?.insert(account.to_string(), Secret::new(value));
        Ok(())
    }

    async fn delete(&self, account: &str) -> Result<()> {
        self.lock()?.remove(account);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn memory_roundtrip() {
        let s = MemorySecretStore::new();
        assert!(s.get("a").await.expect("get").is_none());
        s.set("a", "value-123456").await.expect("set");
        assert_eq!(
            s.get("a")
                .await
                .expect("get")
                .map(|v| v.expose().to_string())
                .as_deref(),
            Some("value-123456")
        );
        s.delete("a").await.expect("delete");
        s.delete("a").await.expect("delete absent");
        assert!(s.get("a").await.expect("get").is_none());
        assert_eq!(provider_account("openai"), "provider:openai");
    }
}
