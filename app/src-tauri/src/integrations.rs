//! Intégration des clients CLI compatibles « pi » (free-pi-cli, pi) : ils
//! lisent `~/.<dir>/agent/models.json`. On y fusionne un provider `confluo`
//! pointant sur le serveur local, sans toucher aux autres entrées.

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::error::{CmdError, CmdResult};

pub const PROVIDER_ID: &str = "confluo";

/// Clients configurables automatiquement : (id, dossier sous le home).
pub const CLIENTS: &[(&str, &str)] = &[("free-pi", ".free-pi"), ("pi", ".pi")];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationInfo {
    pub id: String,
    pub config_path: String,
    /// Le dossier de l'agent existe (client installé et lancé au moins une fois).
    pub detected: bool,
    /// Le provider `confluo` est présent dans models.json.
    pub configured: bool,
}

/// Modèle exposé au client.
pub struct ClientModel {
    pub id: String,
    pub name: String,
    pub context_window: Option<u32>,
    pub reasoning: bool,
}

pub fn home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

fn agent_dir(home: &Path, id: &str) -> CmdResult<PathBuf> {
    let dir = CLIENTS
        .iter()
        .find(|(cid, _)| *cid == id)
        .map(|(_, d)| *d)
        .ok_or_else(|| CmdError::invalid(format!("intégration inconnue : {id}")))?;
    Ok(home.join(dir).join("agent"))
}

fn read_json(path: &Path) -> CmdResult<Map<String, Value>> {
    match std::fs::read_to_string(path) {
        Ok(s) if s.trim().is_empty() => Ok(Map::new()),
        Ok(s) => match serde_json::from_str::<Value>(&s) {
            Ok(Value::Object(m)) => Ok(m),
            _ => Err(CmdError::new(
                "invalid_config",
                format!(
                    "{} n'est pas un objet JSON valide : corrigez-le ou supprimez-le",
                    path.display()
                ),
            )),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Map::new()),
        Err(e) => Err(CmdError::new(
            "io",
            format!("lecture de {} impossible : {e}", path.display()),
        )),
    }
}

pub fn status(home: &Path, id: &str) -> CmdResult<IntegrationInfo> {
    let dir = agent_dir(home, id)?;
    let path = dir.join("models.json");
    let configured = read_json(&path)
        .ok()
        .and_then(|m| {
            m.get("providers")
                .and_then(|p| p.get(PROVIDER_ID))
                .map(|_| ())
        })
        .is_some();
    Ok(IntegrationInfo {
        id: id.to_string(),
        config_path: path.display().to_string(),
        detected: dir.is_dir(),
        configured,
    })
}

pub fn list(home: &Path) -> Vec<IntegrationInfo> {
    CLIENTS
        .iter()
        .filter_map(|(id, _)| status(home, id).ok())
        .collect()
}

/// Résultat d'un contrôle de santé d'une intégration (affiché par carte).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationCheck {
    /// Clé i18n du contrôle : `config`, `provider`, `models`, `acli`, `mcp`, `quota`.
    pub key: String,
    pub ok: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationTestResult {
    pub id: String,
    pub ok: bool,
    pub checks: Vec<IntegrationCheck>,
}

/// Teste l'intégration d'un client CLI : config lisible, provider `confluo`
/// présent avec son URL de base, et au moins un modèle déclaré.
pub fn test(home: &Path, id: &str) -> CmdResult<IntegrationTestResult> {
    let dir = agent_dir(home, id)?;
    let path = dir.join("models.json");
    let mut checks = Vec::new();
    let read = read_json(&path);
    let (root, config_detail) = match &read {
        Ok(map) => (Some(map), path.display().to_string()),
        Err(e) => (None, e.message.clone()),
    };
    checks.push(IntegrationCheck {
        key: "config".into(),
        ok: read.is_ok() && path.is_file(),
        detail: if path.is_file() {
            config_detail
        } else {
            format!("{} (absent)", path.display())
        },
    });
    let provider = root
        .and_then(|m| m.get("providers"))
        .and_then(|p| p.get(PROVIDER_ID));
    let base_url = provider
        .and_then(|p| p.get("baseUrl"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    checks.push(IntegrationCheck {
        key: "provider".into(),
        ok: provider.is_some(),
        detail: if provider.is_some() {
            base_url.to_string()
        } else {
            String::new()
        },
    });
    let model_count = provider
        .and_then(|p| p.get("models"))
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    checks.push(IntegrationCheck {
        key: "models".into(),
        ok: model_count > 0,
        detail: model_count.to_string(),
    });
    let ok = checks.iter().all(|c| c.ok);
    Ok(IntegrationTestResult {
        id: id.to_string(),
        ok,
        checks,
    })
}

/// Bloc provider au format pi (`openai-completions`).
pub fn provider_block(base_url: &str, api_key: &str, models: &[ClientModel]) -> Value {
    let models: Vec<Value> = models
        .iter()
        .map(|m| {
            json!({
                "id": m.id,
                "name": m.name,
                "reasoning": m.reasoning,
                "input": ["text"],
                "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 },
                "contextWindow": m.context_window.unwrap_or(32_768),
                "maxTokens": 8192
            })
        })
        .collect();
    json!({
        "baseUrl": base_url,
        "apiKey": api_key,
        "api": "openai-completions",
        "models": models
    })
}

/// Fusionne le provider `confluo` dans models.json (sauvegarde `.bak`).
pub fn configure(
    home: &Path,
    id: &str,
    base_url: &str,
    api_key: &str,
    models: &[ClientModel],
) -> CmdResult<IntegrationInfo> {
    if models.is_empty() {
        return Err(CmdError::new(
            "no_models",
            "aucun modèle disponible : ajoutez un provider ou lancez Ollama avant de configurer",
        ));
    }
    let dir = agent_dir(home, id)?;
    let path = dir.join("models.json");
    let mut root = read_json(&path)?;
    if path.exists() {
        let _ = std::fs::copy(&path, dir.join("models.json.bak"));
    }
    let providers = root
        .entry("providers")
        .or_insert_with(|| Value::Object(Map::new()));
    let Value::Object(providers) = providers else {
        return Err(CmdError::new(
            "invalid_config",
            "« providers » doit être un objet dans models.json",
        ));
    };
    providers.insert(
        PROVIDER_ID.into(),
        provider_block(base_url, api_key, models),
    );
    std::fs::create_dir_all(&dir).map_err(|e| {
        CmdError::new(
            "io",
            format!("création de {} impossible : {e}", dir.display()),
        )
    })?;
    let text = serde_json::to_string_pretty(&Value::Object(root))
        .map_err(|e| CmdError::new("internal", e.to_string()))?;
    let tmp = dir.join("models.json.tmp");
    std::fs::write(&tmp, text + "\n")
        .and_then(|()| std::fs::rename(&tmp, &path))
        .map_err(|e| {
            CmdError::new(
                "io",
                format!("écriture de {} impossible : {e}", path.display()),
            )
        })?;
    status(home, id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_home() -> PathBuf {
        let d = std::env::temp_dir().join(format!("confluo-int-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).expect("tmp");
        d
    }

    fn model() -> ClientModel {
        ClientModel {
            id: "ollama/llama3.2:3b".into(),
            name: "llama3.2:3b".into(),
            context_window: Some(131_072),
            reasoning: false,
        }
    }

    #[test]
    fn configure_merges_and_preserves_other_providers() {
        let home = tmp_home();
        let dir = home.join(".free-pi").join("agent");
        std::fs::create_dir_all(&dir).expect("dir");
        std::fs::write(
            dir.join("models.json"),
            r#"{"providers":{"autre":{"baseUrl":"x"}},"extra":1}"#,
        )
        .expect("w");
        assert!(!status(&home, "free-pi").expect("st").configured);

        let info = configure(
            &home,
            "free-pi",
            "http://127.0.0.1:11500/v1",
            "confluo-local",
            &[model()],
        )
        .expect("cfg");
        assert!(info.configured && info.detected);
        let v: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("models.json")).expect("r"))
                .expect("json");
        assert_eq!(v["providers"]["autre"]["baseUrl"], "x");
        assert_eq!(v["extra"], 1);
        assert_eq!(v["providers"]["confluo"]["api"], "openai-completions");
        assert_eq!(
            v["providers"]["confluo"]["models"][0]["id"],
            "ollama/llama3.2:3b"
        );
        assert!(dir.join("models.json.bak").exists());
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn configure_refuses_invalid_json_and_empty_models() {
        let home = tmp_home();
        let dir = home.join(".pi").join("agent");
        std::fs::create_dir_all(&dir).expect("dir");
        assert_eq!(
            configure(&home, "pi", "u", "k", &[])
                .expect_err("vide")
                .code,
            "no_models"
        );
        std::fs::write(dir.join("models.json"), "[1,2]").expect("w");
        assert_eq!(
            configure(&home, "pi", "u", "k", &[model()])
                .expect_err("json")
                .code,
            "invalid_config"
        );
        assert_eq!(
            configure(&home, "inconnu", "u", "k", &[model()])
                .expect_err("id")
                .code,
            "invalid_request"
        );
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn test_reports_missing_then_configured_checks() {
        let home = tmp_home();
        let dir = home.join(".free-pi").join("agent");
        std::fs::create_dir_all(&dir).expect("dir");
        let before = test(&home, "free-pi").expect("test");
        assert!(!before.ok);
        assert_eq!(before.checks.len(), 3);
        assert!(!before.checks[0].ok);

        configure(
            &home,
            "free-pi",
            "http://127.0.0.1:11500/v1",
            "confluo-local",
            &[model()],
        )
        .expect("cfg");
        let after = test(&home, "free-pi").expect("test");
        assert!(after.ok);
        assert!(after.checks.iter().all(|c| c.ok));
        assert_eq!(after.checks[1].detail, "http://127.0.0.1:11500/v1");
        assert_eq!(after.checks[2].detail, "1");
        let _ = std::fs::remove_dir_all(home);
    }
}
