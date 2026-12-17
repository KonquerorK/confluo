//! Rovo Dev (`acli rovodev`) : diagnostic de l'installation et configuration de
//! Confluo comme serveur MCP dans `~/.rovodev/mcp.json`.
//!
//! Rovo Dev n'accepte pas d'endpoint de modèle personnalisé : Confluo ne peut
//! pas être son fournisseur de modèles. En revanche, Rovo Dev lit
//! `~/.rovodev/mcp.json` (clé `mcpServers`, transport `stdio`) : on y ajoute
//! `confluo` → `confluo mcp`, ce qui donne accès aux modèles et conversations
//! Confluo depuis Rovo Dev.

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{Map, Value, json};

use crate::error::{CmdError, CmdResult};

const MCP_SERVER_NAME: &str = "confluo";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RovoStatus {
    pub acli_path: Option<String>,
    pub acli_found: bool,
    pub account: Option<String>,
    pub config_path: String,
    pub mcp_path: String,
    pub mcp_configured: bool,
    /// Dernière erreur de quota détectée dans les logs (ex. quota Atlassian épuisé).
    pub quota_issue: Option<String>,
    pub last_error: Option<String>,
}

fn find_in_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        for candidate in [dir.join(name), dir.join(format!("{name}.exe"))] {
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

pub fn find_acli(home: &Path) -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("ACLI_PATH")
        .map(PathBuf::from)
        .filter(|p| p.is_file())
    {
        return Some(p);
    }
    for candidate in [
        home.join("src").join("rovo").join("acli.exe"),
        home.join(".local").join("bin").join("acli.exe"),
    ] {
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    find_in_path("acli")
}

/// Retire le balisage `[blue]`, `[link=…]` des messages Rich.
fn strip_rich(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut depth = 0usize;
    for c in s.chars() {
        match c {
            '[' => depth += 1,
            ']' => depth = depth.saturating_sub(1),
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn clip_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max).collect();
    out.push('…');
    out
}

fn read_account(home: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(
        home.join(".config")
            .join("acli")
            .join("rovodev_config.yaml"),
    )
    .ok()?;
    raw.lines().find_map(|l| {
        l.trim()
            .strip_prefix("email:")
            .map(|v| v.trim().trim_matches('"').trim_matches('\'').to_string())
            .filter(|v| !v.is_empty())
    })
}

/// Dernière erreur/limite trouvée dans le log Rovo Dev (quota épuisé, etc.).
fn scan_rovo_log(log_path: &Path) -> (Option<String>, Option<String>) {
    let Ok(raw) = std::fs::read_to_string(log_path) else {
        return (None, None);
    };
    let lines: Vec<&str> = raw.lines().collect();
    let tail = &lines[lines.len().saturating_sub(600)..];
    let mut quota = None;
    let mut last_error = None;
    for line in tail {
        let clean = strip_rich(line);
        if clean.contains("RateLimitExceededError") || clean.contains("usage resets in") {
            quota = Some(clip_chars(clean.trim(), 280));
        } else if clean.contains("ERROR") || clean.contains("WARNING") || clean.contains("Error:") {
            last_error = Some(clip_chars(clean.trim(), 220));
        }
    }
    (quota, last_error)
}

fn mcp_configured(path: &Path) -> bool {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| {
            v.get("mcpServers")
                .and_then(|m| m.get(MCP_SERVER_NAME))
                .map(|_| ())
        })
        .is_some()
}

pub fn rovodev_status(home: &Path) -> RovoStatus {
    let acli = find_acli(home);
    let dir = home.join(".rovodev");
    let config_path = dir.join("config.yml");
    let mcp_path = dir.join("mcp.json");
    let (quota_issue, last_error) = scan_rovo_log(&dir.join("logs").join("rovodev.log"));
    RovoStatus {
        acli_found: acli.is_some(),
        acli_path: acli.map(|p| p.display().to_string()),
        account: read_account(home),
        config_path: config_path.display().to_string(),
        mcp_path: mcp_path.display().to_string(),
        mcp_configured: mcp_configured(&mcp_path),
        quota_issue,
        last_error,
    }
}

/// Ajoute (ou met à jour) Confluo comme serveur MCP stdio dans `~/.rovodev/mcp.json`.
pub fn configure_rovodev_mcp(home: &Path, command: &str) -> CmdResult<RovoStatus> {
    let command = command.trim();
    if command.is_empty() || command.len() > 1024 || command.contains(['\n', '\r', '\0']) {
        return Err(CmdError::invalid("commande MCP invalide"));
    }
    let dir = home.join(".rovodev");
    std::fs::create_dir_all(&dir)
        .map_err(|e| CmdError::new("io", format!("dossier Rovo Dev : {e}")))?;
    let path = dir.join("mcp.json");
    let existing_raw = std::fs::read_to_string(&path).ok();
    if let Some(raw) = &existing_raw {
        let bak = dir.join("mcp.json.bak");
        if !bak.exists() {
            let _ = std::fs::write(bak, raw);
        }
    }
    let mut root: Map<String, Value> = match &existing_raw {
        Some(raw) if !raw.trim().is_empty() => serde_json::from_str::<Value>(raw)
            .ok()
            .and_then(|v| v.as_object().cloned())
            .ok_or_else(|| {
                CmdError::new(
                    "invalid_config",
                    format!("{} n'est pas un objet JSON valide", path.display()),
                )
            })?,
        _ => Map::new(),
    };
    let servers = root
        .entry("mcpServers".to_string())
        .or_insert_with(|| json!({}));
    let Some(servers) = servers.as_object_mut() else {
        return Err(CmdError::new(
            "invalid_config",
            "« mcpServers » doit être un objet dans mcp.json",
        ));
    };
    servers.insert(
        MCP_SERVER_NAME.to_string(),
        json!({
            "command": command,
            "args": ["mcp"],
            "transport": "stdio"
        }),
    );
    let text = serde_json::to_string_pretty(&Value::Object(root))
        .map_err(|e| CmdError::new("internal", format!("sérialisation mcp.json : {e}")))?;
    std::fs::write(&path, text)
        .map_err(|e| CmdError::new("io", format!("écriture de {} : {e}", path.display())))?;
    Ok(rovodev_status(home))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_home() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("confluo-rovo-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("dossier");
        dir
    }

    #[test]
    fn status_detects_quota_and_account() {
        let home = tmp_home();
        let logs = home.join(".rovodev").join("logs");
        std::fs::create_dir_all(&logs).expect("logs");
        std::fs::write(
            logs.join("rovodev.log"),
            "INFO start\nrovodev.common.exceptions.RateLimitExceededError: Your Rovo Dev usage resets in 27d 9h 36m. [blue][link=https://admin.atlassian.com/x]Increase[/link]\nWARNING Agent turn failed.\n",
        )
        .expect("log");
        let accli_dir = home.join(".config").join("acli");
        std::fs::create_dir_all(&accli_dir).expect("acli");
        std::fs::write(
            accli_dir.join("rovodev_config.yaml"),
            "version: 1\nprofile:\n    email: someone@example.test\n",
        )
        .expect("cfg");
        let st = rovodev_status(&home);
        assert!(!st.mcp_configured);
        assert_eq!(st.account.as_deref(), Some("someone@example.test"));
        let quota = st.quota_issue.expect("quota");
        assert!(quota.contains("resets in 27d"));
        assert!(!quota.contains("[blue]"));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn configure_mcp_merges_backs_up_and_validates() {
        let home = tmp_home();
        let dir = home.join(".rovodev");
        std::fs::create_dir_all(&dir).expect("dir");
        std::fs::write(
            dir.join("mcp.json"),
            r#"{"mcpServers":{"autre":{"command":"x","args":[],"transport":"stdio"}}}"#,
        )
        .expect("write");
        let st = configure_rovodev_mcp(&home, "confluo").expect("configure");
        assert!(st.mcp_configured);
        let v: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("mcp.json")).expect("read"))
                .expect("json");
        assert!(v["mcpServers"]["autre"].is_object());
        assert_eq!(v["mcpServers"]["confluo"]["command"], "confluo");
        assert_eq!(v["mcpServers"]["confluo"]["args"], json!(["mcp"]));
        assert_eq!(v["mcpServers"]["confluo"]["transport"], "stdio");
        assert!(dir.join("mcp.json.bak").exists());
        assert_eq!(
            configure_rovodev_mcp(&home, "  ").expect_err("vide").code,
            "invalid_request"
        );
        std::fs::write(dir.join("mcp.json"), "[1,2]").expect("bad");
        assert_eq!(
            configure_rovodev_mcp(&home, "confluo")
                .expect_err("json")
                .code,
            "invalid_config"
        );
        let _ = std::fs::remove_dir_all(&home);
    }
}
