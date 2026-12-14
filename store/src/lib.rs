//! Stockage de Confluo : SQLite (conversations en arbre, recherche plein texte,
//! providers, alias, réglages, journal des requêtes) et secrets via le keyring.

pub mod bootstrap;
pub mod db;
pub mod error;
pub mod paths;
pub mod secrets;
pub mod types;

pub use bootstrap::{build_router, reload_router, seed_defaults};
pub use db::Store;
pub use error::{Result, StoreError};
pub use paths::{db_path, default_data_dir};
pub use secrets::{
    KEYRING_SERVICE, KeyringSecretStore, MemorySecretStore, SERVER_TOKEN_ACCOUNT, SecretStore,
    provider_account,
};
pub use types::*;
