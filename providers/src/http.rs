//! Client HTTP partagé et classification des erreurs HTTP.

use std::collections::BTreeMap;
use std::time::Duration;

use confluo_core::ProviderError;
use confluo_core::redact::redact;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, RETRY_AFTER};

/// Délai de connexion.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Délai d'inactivité entre deux lectures (s'applique aussi aux streams).
/// Pas de timeout global : une génération longue reste possible.
pub const READ_TIMEOUT: Duration = Duration::from_secs(120);

pub fn user_agent() -> String {
    format!("confluo/{}", env!("CARGO_PKG_VERSION"))
}

/// Construit un client reqwest avec les en-têtes par défaut fournis.
pub fn client(default_headers: HeaderMap) -> Result<reqwest::Client, ProviderError> {
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .read_timeout(READ_TIMEOUT)
        .user_agent(user_agent())
        .default_headers(default_headers)
        .build()
        .map_err(|e| ProviderError::Network(redact(&e.to_string())))
}

/// Convertit des en-têtes de configuration en `HeaderMap` validée.
pub fn header_map(headers: &BTreeMap<String, String>) -> Result<HeaderMap, ProviderError> {
    let mut map = HeaderMap::new();
    for (k, v) in headers {
        let name = HeaderName::from_bytes(k.trim().as_bytes())
            .map_err(|_| ProviderError::BadRequest(format!("nom d'en-tête invalide : {k}")))?;
        let value = HeaderValue::from_str(v.trim()).map_err(|_| {
            ProviderError::BadRequest(format!("valeur d'en-tête invalide pour {k}"))
        })?;
        map.insert(name, value);
    }
    Ok(map)
}

/// Valeur d'en-tête marquée sensible (jamais affichée par `Debug`).
pub fn sensitive(value: &str) -> Result<HeaderValue, ProviderError> {
    let mut v = HeaderValue::from_str(value).map_err(|_| {
        ProviderError::BadRequest("clé API contenant des caractères invalides".into())
    })?;
    v.set_sensitive(true);
    Ok(v)
}

/// Erreur reqwest → erreur typée.
pub fn map_reqwest(e: reqwest::Error) -> ProviderError {
    if e.is_timeout() {
        ProviderError::Timeout
    } else if e.is_decode() {
        ProviderError::Decode(redact(&e.to_string()))
    } else {
        ProviderError::Network(redact(&e.to_string()))
    }
}

/// `Retry-After` en secondes (la forme date HTTP est ignorée).
pub fn retry_after(headers: &HeaderMap) -> Option<Duration> {
    headers
        .get(RETRY_AFTER)?
        .to_str()
        .ok()?
        .trim()
        .parse::<f64>()
        .ok()
        .filter(|s| s.is_finite() && *s >= 0.0)
        .map(Duration::from_secs_f64)
}

/// Extrait un message lisible d'un corps d'erreur JSON courant
/// (`{"error":{"message":..}}`, `{"error":".."}`, `{"message":..}`).
pub fn error_message(body: &str) -> String {
    let parsed: Option<serde_json::Value> = serde_json::from_str(body).ok();
    let msg = parsed.as_ref().and_then(|v| {
        v.pointer("/error/message")
            .or_else(|| v.get("error").filter(|e| e.is_string()))
            .or_else(|| v.get("message"))
            .and_then(|m| m.as_str())
            .map(str::to_string)
    });
    redact(msg.as_deref().unwrap_or(body).trim())
}

/// Vérifie le statut HTTP ; en cas d'échec, lit le corps et classe l'erreur.
pub async fn check(resp: reqwest::Response) -> Result<reqwest::Response, ProviderError> {
    let status = resp.status();
    if status.is_success() {
        return Ok(resp);
    }
    let ra = retry_after(resp.headers());
    let body = resp.text().await.unwrap_or_default();
    Err(classify(status.as_u16(), &body, ra))
}

/// Classe une erreur HTTP en gardant le message du provider quand il est utile.
pub fn classify(status: u16, body: &str, retry_after: Option<Duration>) -> ProviderError {
    match ProviderError::from_status(status, body, retry_after) {
        ProviderError::BadRequest(_) => ProviderError::BadRequest(error_message(body)),
        ProviderError::ModelNotFound(_) => ProviderError::ModelNotFound(error_message(body)),
        ProviderError::Upstream { status, .. } => {
            ProviderError::upstream(status, &error_message(body))
        }
        other => other,
    }
}

/// Joint une URL de base et un chemin sans doubler les `/` ni répéter le
/// dernier segment (ex. base `…/v1` + chemin `v1/messages` → `…/v1/messages`).
pub fn join(base: &str, path: &str) -> String {
    let b = base.trim().trim_end_matches('/');
    let p = path.trim().trim_start_matches('/');
    if p.is_empty() {
        return b.to_string();
    }
    let last = b.rsplit('/').next().unwrap_or("");
    let (first, rest) = match p.split_once('/') {
        Some((f, r)) => (f, Some(r)),
        None => (p, None),
    };
    if !last.is_empty() && last.eq_ignore_ascii_case(first) {
        return match rest {
            Some(r) => format!("{b}/{r}"),
            None => b.to_string(),
        };
    }
    format!("{b}/{p}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_after_seconds() {
        let mut h = HeaderMap::new();
        h.insert(RETRY_AFTER, HeaderValue::from_static("3"));
        assert_eq!(retry_after(&h), Some(Duration::from_secs(3)));
        h.insert(
            RETRY_AFTER,
            HeaderValue::from_static("Wed, 21 Oct 2015 07:28:00 GMT"),
        );
        assert_eq!(retry_after(&h), None);
    }

    #[test]
    fn messages_are_extracted() {
        assert_eq!(
            error_message(r#"{"error":{"message":"bad model"}}"#),
            "bad model"
        );
        assert_eq!(
            error_message(r#"{"error":"model 'x' not found"}"#),
            "model 'x' not found"
        );
        assert_eq!(error_message("plain"), "plain");
        assert!(matches!(
            classify(400, r#"{"error":{"message":"oops"}}"#, None),
            ProviderError::BadRequest(m) if m == "oops"
        ));
    }

    #[test]
    fn join_urls() {
        assert_eq!(join("http://a/v1/", "/models"), "http://a/v1/models");
        // Pas de doublon quand le chemin répète le segment final de la base.
        assert_eq!(join("http://a/v1", "v1/messages"), "http://a/v1/messages");
        assert_eq!(
            join("https://x/v1/", "v1/models?limit=1"),
            "https://x/v1/models?limit=1"
        );
        assert_eq!(join("https://x/v1", "v1"), "https://x/v1");
        assert_eq!(
            join("https://x", "chat/completions"),
            "https://x/chat/completions"
        );
    }
}
