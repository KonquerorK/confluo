//! Import de catalogues de modèles que `/models` n'expose pas.
//!
//! free-pi : `/v1/models` n'annonce qu'un modèle, mais le CLI obtient son
//! catalogue complet via `GET {issuer}/client-version` (JWT de
//! `~/.free-pi/agent/credentials.json`). La section `defense` est servie par un
//! autre endpoint : elle est ignorée.

use std::path::Path;

use confluo_providers::{ManualModel, http};
use reqwest::header::{AUTHORIZATION, HeaderMap, HeaderValue};
use serde::Deserialize;
use serde_json::Value;

use crate::error::{CmdError, CmdResult};

const FREE_PI_ISSUER: &str = "https://api.freepi.ai";

#[derive(Deserialize)]
struct Credentials {
    token: String,
    #[serde(default)]
    issuer: Option<String>,
}

/// Extrait les modèles utilisables de la réponse `/client-version`.
pub fn parse_free_pi(v: &Value) -> Vec<ManualModel> {
    let Some(models) = v.get("models").and_then(Value::as_array) else {
        return Vec::new();
    };
    let list: Vec<ManualModel> = models
        .iter()
        .filter(|m| m.get("section").and_then(Value::as_str) != Some("defense"))
        .filter(|m| m.get("unavailable").and_then(Value::as_bool) != Some(true))
        .filter_map(|m| {
            let id = m.get("id")?.as_str()?.trim();
            (!id.is_empty()).then(|| ManualModel {
                id: id.to_string(),
                display_name: m
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|n| !n.is_empty())
                    .map(str::to_string),
            })
        })
        .collect();
    confluo_providers::manual::normalize(&list)
}

fn read_credentials(home: &Path) -> CmdResult<Credentials> {
    let path = home.join(".free-pi").join("agent").join("credentials.json");
    let raw = std::fs::read_to_string(&path).map_err(|_| {
        CmdError::new(
            "not_found",
            "free-pi n'est pas connecté : lancez `free-pi` une fois pour vous identifier",
        )
    })?;
    serde_json::from_str(&raw)
        .map_err(|e| CmdError::new("invalid", format!("credentials.json illisible : {e}")))
}

/// Récupère le catalogue d'un client connu.
pub async fn fetch(home: &Path, id: &str) -> CmdResult<Vec<ManualModel>> {
    match id {
        "free-pi" => {
            let creds = read_credentials(home)?;
            let issuer = creds
                .issuer
                .as_deref()
                .filter(|u| u.starts_with("https://"))
                .unwrap_or(FREE_PI_ISSUER)
                .trim_end_matches('/');
            let mut headers = HeaderMap::new();
            let mut auth = HeaderValue::from_str(&format!("Bearer {}", creds.token))
                .map_err(|_| CmdError::new("invalid", "jeton free-pi invalide"))?;
            auth.set_sensitive(true);
            headers.insert(AUTHORIZATION, auth);
            let resp = http::client(headers)?
                .get(format!("{issuer}/client-version"))
                .send()
                .await
                .map_err(http::map_reqwest)?;
            let body: Value = http::check(resp)
                .await?
                .json()
                .await
                .map_err(|e| CmdError::new("upstream", format!("catalogue illisible : {e}")))?;
            let models = parse_free_pi(&body);
            if models.is_empty() {
                return Err(CmdError::new("upstream", "catalogue free-pi vide"));
            }
            Ok(models)
        }
        other => Err(CmdError::new(
            "not_found",
            format!("catalogue inconnu « {other} »"),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_free_pi_catalog() {
        let v = json!({"min":"1","latest":"2","models":[
            {"id":"particle","name":"Particle-1 · free"},
            {"id":"deepseek-v4-pro","name":"DeepSeek V4 Pro","access":"premium_only"},
            {"id":"uncensored-1.2","name":"U","section":"defense"},
            {"id":"gone","name":"G","unavailable":true},
            {"id":"particle","name":"dup"},
            {"id":"  ","name":"blank"}
        ]});
        let ids: Vec<_> = parse_free_pi(&v).into_iter().map(|m| m.id).collect();
        assert_eq!(ids, vec!["particle", "deepseek-v4-pro"]);
        assert!(parse_free_pi(&json!({})).is_empty());
    }

    #[tokio::test]
    async fn missing_credentials_is_clear_error() {
        let dir = std::env::temp_dir().join(format!("confluo-cat-{}", uuid::Uuid::new_v4()));
        let err = fetch(&dir, "free-pi").await.expect_err("err");
        assert_eq!(err.code, "not_found");
        assert!(fetch(&dir, "nope").await.is_err());
    }
}
