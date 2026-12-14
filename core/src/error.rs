//! Erreurs provider typées. Les messages `Display` sont en français et actionnables.

use std::time::Duration;

use thiserror::Error;

use crate::redact::redact;

#[derive(Debug, Clone, Error, PartialEq)]
pub enum ProviderError {
    #[error("Clé API invalide ou absente : vérifiez la clé dans Réglages → Providers.")]
    Auth,
    #[error("Limite de requêtes atteinte{}.", retry_after.map(|d| format!(", réessayez dans {} s", d.as_secs())).unwrap_or_default())]
    RateLimited { retry_after: Option<Duration> },
    #[error("Quota épuisé chez le provider : vérifiez votre facturation ou changez de modèle.")]
    QuotaExceeded,
    #[error("Modèle introuvable : {0}")]
    ModelNotFound(String),
    #[error(
        "Contexte trop long pour ce modèle : raccourcissez la conversation ou choisissez un modèle avec un contexte plus grand."
    )]
    ContextTooLong,
    #[error("Erreur réseau : {0}")]
    Network(String),
    #[error("Délai dépassé : le provider ne répond plus.")]
    Timeout,
    #[error("Requête invalide : {0}")]
    BadRequest(String),
    #[error("Erreur du provider (HTTP {status}) : {body_redacted}")]
    Upstream { status: u16, body_redacted: String },
    #[error("Réponse illisible du provider : {0}")]
    Decode(String),
    #[error("Fonction non supportée par ce provider : {0}")]
    Unsupported(String),
    #[error("Requête annulée.")]
    Cancelled,
}

impl ProviderError {
    /// Construit une erreur `Upstream` en redactant le corps.
    pub fn upstream(status: u16, body: &str) -> Self {
        let mut body = redact(body);
        if body.len() > 2_000 {
            let mut cut = 2_000;
            while !body.is_char_boundary(cut) {
                cut -= 1;
            }
            body.truncate(cut);
            body.push('…');
        }
        Self::Upstream {
            status,
            body_redacted: body,
        }
    }

    /// Classe une réponse HTTP d'erreur générique. Les adapters peuvent affiner
    /// (ex. reconnaître `context_length_exceeded` dans le corps).
    pub fn from_status(status: u16, body: &str, retry_after: Option<Duration>) -> Self {
        let lower = body.to_ascii_lowercase();
        match status {
            401 | 403 => Self::Auth,
            404 => Self::ModelNotFound(redact(body)),
            429 if lower.contains("quota") || lower.contains("insufficient") => Self::QuotaExceeded,
            429 => Self::RateLimited { retry_after },
            400 | 413 | 422
                if lower.contains("context_length")
                    || lower.contains("context length")
                    || lower.contains("too many tokens")
                    || lower.contains("prompt is too long") =>
            {
                Self::ContextTooLong
            }
            400 | 413 | 422 => Self::BadRequest(redact(body)),
            _ => Self::upstream(status, body),
        }
    }

    /// Erreur transitoire qui justifie un retry / fallback.
    pub fn is_retryable(&self) -> bool {
        match self {
            Self::RateLimited { .. } | Self::Network(_) | Self::Timeout => true,
            Self::Upstream { status, .. } => *status >= 500 || *status == 408,
            _ => false,
        }
    }

    /// Erreur qui justifie de passer à la cible suivante (fallback) sans retry.
    /// Une erreur d'auth ou de modèle absent sur une cible n'empêche pas d'en
    /// essayer une autre ; une requête invalide, si.
    pub fn allows_fallback(&self) -> bool {
        self.is_retryable()
            || matches!(
                self,
                Self::Auth | Self::QuotaExceeded | Self::ModelNotFound(_) | Self::Unsupported(_)
            )
    }

    pub fn retry_after(&self) -> Option<Duration> {
        match self {
            Self::RateLimited { retry_after } => *retry_after,
            _ => None,
        }
    }

    /// Code d'erreur stable (utilisé par l'API OpenAI locale et l'UI).
    pub fn code(&self) -> &'static str {
        match self {
            Self::Auth => "invalid_api_key",
            Self::RateLimited { .. } => "rate_limit_exceeded",
            Self::QuotaExceeded => "insufficient_quota",
            Self::ModelNotFound(_) => "model_not_found",
            Self::ContextTooLong => "context_length_exceeded",
            Self::Network(_) => "network_error",
            Self::Timeout => "timeout",
            Self::BadRequest(_) => "invalid_request_error",
            Self::Upstream { .. } => "upstream_error",
            Self::Decode(_) => "decode_error",
            Self::Unsupported(_) => "unsupported",
            Self::Cancelled => "cancelled",
        }
    }

    /// Statut HTTP à renvoyer par le gateway local.
    pub fn http_status(&self) -> u16 {
        match self {
            Self::Auth => 401,
            Self::RateLimited { .. } | Self::QuotaExceeded => 429,
            Self::ModelNotFound(_) => 404,
            Self::ContextTooLong | Self::BadRequest(_) => 400,
            Self::Unsupported(_) => 501,
            Self::Timeout => 504,
            Self::Cancelled => 499,
            Self::Network(_) | Self::Upstream { .. } | Self::Decode(_) => 502,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classification() {
        assert_eq!(
            ProviderError::from_status(401, "", None),
            ProviderError::Auth
        );
        let rl = ProviderError::from_status(429, "slow down", Some(Duration::from_secs(3)));
        assert!(rl.is_retryable());
        assert_eq!(rl.retry_after(), Some(Duration::from_secs(3)));
        assert_eq!(
            ProviderError::from_status(429, "You exceeded your current quota", None),
            ProviderError::QuotaExceeded
        );
        assert_eq!(
            ProviderError::from_status(400, r#"{"code":"context_length_exceeded"}"#, None),
            ProviderError::ContextTooLong
        );
        assert!(ProviderError::from_status(503, "", None).is_retryable());
        assert!(!ProviderError::from_status(400, "bad", None).is_retryable());
        assert!(!ProviderError::Auth.is_retryable());
        assert!(ProviderError::Auth.allows_fallback());
        assert!(!ProviderError::BadRequest("x".into()).allows_fallback());
    }

    #[test]
    fn upstream_body_is_redacted() {
        let e = ProviderError::upstream(500, "boom key=sk-abcdefghijklmnopqrstuvwxyz123456");
        assert!(
            !e.to_string()
                .contains("sk-abcdefghijklmnopqrstuvwxyz123456")
        );
    }
}
