//! Erreur renvoyée au frontend : `{ code, message }` (contrat `ApiError`).

use confluo_core::ProviderError;
use confluo_store::StoreError;
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error)]
#[error("{message}")]
pub struct CmdError {
    pub code: String,
    pub message: String,
}

impl CmdError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("invalid_request", message)
    }
}

impl From<StoreError> for CmdError {
    fn from(e: StoreError) -> Self {
        let code = match &e {
            StoreError::NotFound(_) => "not_found",
            StoreError::Invalid(_) => "invalid_request",
            StoreError::Keyring(_) => "keyring",
            _ => "internal",
        };
        if code == "internal" {
            tracing::error!(error = %e, "erreur interne du stockage");
        }
        Self::new(code, e.to_string())
    }
}

impl From<ProviderError> for CmdError {
    fn from(e: ProviderError) -> Self {
        Self::new(e.code(), e.to_string())
    }
}

pub type CmdResult<T> = Result<T, CmdError>;
