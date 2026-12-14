use thiserror::Error;

#[derive(Debug, Error)]
pub enum StoreError {
    #[error("erreur de base de données : {0}")]
    Database(#[from] sqlx::Error),
    #[error("migration de la base impossible : {0}")]
    Migration(#[from] sqlx::migrate::MigrateError),
    #[error("données JSON invalides : {0}")]
    Json(#[from] serde_json::Error),
    #[error("erreur d'accès fichier : {0}")]
    Io(#[from] std::io::Error),
    #[error("trousseau système (keyring) : {0}")]
    Keyring(String),
    #[error("introuvable : {0}")]
    NotFound(String),
    #[error("entrée invalide : {0}")]
    Invalid(String),
    #[error("tâche interrompue : {0}")]
    Join(String),
}

impl From<confluo_core::ProviderError> for StoreError {
    fn from(e: confluo_core::ProviderError) -> Self {
        Self::Invalid(e.to_string())
    }
}

pub type Result<T> = std::result::Result<T, StoreError>;
