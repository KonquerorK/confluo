//! Import des sessions d'autres clients : free-pi / pi (JSONL) et Rovo Dev
//! (`session_context.json`). Les sessions sont lues sans être modifiées et
//! recopiées dans une conversation Confluo (arbre linéaire, blocs texte,
//! réflexion, appels et résultats d'outils). Un tag `import:<source>:<id>`
//! évite les doublons : réimporter renvoie la conversation existante.

use std::fs;
use std::path::{Path, PathBuf};

use confluo_core::{ContentBlock, Role};
use confluo_store::{ConversationSummary, MessageStatus, NewMessage, Store};
use serde::Serialize;
use serde_json::Value;

use crate::error::{CmdError, CmdResult};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    /// `free-pi`, `pi` ou `rovodev`.
    pub source: String,
    /// Identifiant stable dans la source (stem du fichier ou dossier).
    pub id: String,
    pub title: String,
    pub cwd: Option<String>,
    pub updated_at: Option<String>,
    pub message_count: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedMessage {
    pub role: Role,
    pub content: Vec<ContentBlock>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ParsedSession {
    pub title: Option<String>,
    pub cwd: Option<String>,
    pub updated_at: Option<String>,
    pub messages: Vec<ParsedMessage>,
}

fn clean_title(s: &str) -> String {
    let line = s
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    let mut out: String = line.chars().take(80).collect();
    if line.chars().count() > 80 {
        out.push('…');
    }
    out
}

fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && !id.contains("..")
}

/// Texte d'un contenu de message pi : chaîne ou tableau de blocs `{type:text}`.
fn pi_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Array(items) => items
            .iter()
            .filter(|b| b["type"] == "text")
            .filter_map(|b| b["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// Analyse un fichier `.jsonl` pi / free-pi.
pub fn parse_pi(jsonl: &str) -> ParsedSession {
    let mut out = ParsedSession::default();
    for line in jsonl.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        if let Some(ts) = v["timestamp"].as_str() {
            out.updated_at = Some(ts.to_string());
        }
        match v["type"].as_str() {
            Some("session") => {
                if let Some(cwd) = v["cwd"].as_str() {
                    out.cwd = Some(cwd.to_string());
                }
            }
            Some("message") => {
                let m = &v["message"];
                let role = m["role"].as_str().unwrap_or_default();
                let content = match role {
                    "user" => {
                        let blocks: Vec<ContentBlock> = match &m["content"] {
                            Value::Array(items) => items
                                .iter()
                                .filter_map(|b| match b["type"].as_str() {
                                    Some("text") => {
                                        let t = b["text"].as_str().unwrap_or("");
                                        if t.is_empty() {
                                            None
                                        } else {
                                            Some(ContentBlock::text(t))
                                        }
                                    }
                                    _ => None,
                                })
                                .collect(),
                            _ => {
                                let t = pi_text(&m["content"]);
                                if t.is_empty() {
                                    Vec::new()
                                } else {
                                    vec![ContentBlock::text(t)]
                                }
                            }
                        };
                        if out.title.is_none() {
                            let t = pi_text(&m["content"]);
                            if !t.is_empty() {
                                out.title = Some(clean_title(&t));
                            }
                        }
                        blocks
                    }
                    "assistant" => m["content"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|b| match b["type"].as_str() {
                            Some("text") => b["text"]
                                .as_str()
                                .filter(|t| !t.is_empty())
                                .map(ContentBlock::text),
                            Some("thinking") => b["thinking"]
                                .as_str()
                                .filter(|t| !t.is_empty())
                                .map(|t| ContentBlock::Thinking {
                                    text: t.to_string(),
                                    signature: None,
                                }),
                            Some("toolCall") | Some("tool_call") => Some(ContentBlock::ToolUse {
                                id: b["id"].as_str().unwrap_or_default().to_string(),
                                name: b["name"].as_str().unwrap_or_default().to_string(),
                                input: b["arguments"].clone(),
                            }),
                            _ => None,
                        })
                        .collect(),
                    "toolResult" | "tool_result" | "tool" => {
                        let content_text = pi_text(&m["content"]);
                        vec![ContentBlock::ToolResult {
                            tool_use_id: m["toolCallId"].as_str().unwrap_or_default().to_string(),
                            content: content_text,
                            is_error: m["isError"].as_bool().unwrap_or(false),
                        }]
                    }
                    _ => continue,
                };
                if content.is_empty() {
                    continue;
                }
                let role = match role {
                    "user" => Role::User,
                    "assistant" => Role::Assistant,
                    "toolResult" | "tool_result" | "tool" => Role::Tool,
                    _ => continue,
                };
                out.messages.push(ParsedMessage { role, content });
            }
            _ => {}
        }
    }
    out
}

/// Analyse `session_context.json` de Rovo Dev.
pub fn parse_rovo(ctx: &Value, meta_title: Option<&str>) -> ParsedSession {
    let mut out = ParsedSession::default();
    if let Some(cwd) = ctx["workspace_path"].as_str() {
        out.cwd = Some(cwd.to_string());
    }
    for m in ctx["message_history"].as_array().into_iter().flatten() {
        let kind = m["kind"].as_str().unwrap_or_default();
        let parts = m["parts"].as_array().cloned().unwrap_or_default();
        let mut content: Vec<ContentBlock> = Vec::new();
        let mut tool_content: Vec<ContentBlock> = Vec::new();
        let role = match kind {
            "request" => Role::User,
            "response" => Role::Assistant,
            _ => continue,
        };
        for p in &parts {
            if let Some(ts) = p["timestamp"].as_str() {
                out.updated_at = Some(ts.to_string());
            }
            let pk = p["part_kind"].as_str().unwrap_or_default();
            match pk {
                "user-prompt" => {
                    let t = p["content"].as_str().unwrap_or("").trim();
                    if !t.is_empty() {
                        if out.title.is_none() {
                            out.title = Some(clean_title(t));
                        }
                        content.push(ContentBlock::text(t));
                    }
                }
                "text" if matches!(kind, "response") => {
                    let t = p["content"].as_str().unwrap_or("");
                    if !t.is_empty() {
                        content.push(ContentBlock::text(t));
                    }
                }
                "thinking" if matches!(kind, "response") => {
                    let t = p["content"].as_str().unwrap_or("");
                    if !t.is_empty() {
                        content.push(ContentBlock::Thinking {
                            text: t.to_string(),
                            signature: None,
                        });
                    }
                }
                "tool-call" if matches!(kind, "response") => {
                    let raw = p["args"].as_str().unwrap_or("{}");
                    let input = serde_json::from_str::<Value>(raw)
                        .unwrap_or_else(|_| serde_json::json!({ "raw": raw }));
                    content.push(ContentBlock::ToolUse {
                        id: p["tool_call_id"].as_str().unwrap_or_default().to_string(),
                        name: p["tool_name"].as_str().unwrap_or_default().to_string(),
                        input,
                    });
                }
                "tool-return" if matches!(kind, "request") => {
                    tool_content.push(ContentBlock::ToolResult {
                        tool_use_id: p["tool_call_id"].as_str().unwrap_or_default().to_string(),
                        content: p["content"].as_str().unwrap_or("").to_string(),
                        is_error: p["outcome"].as_str().is_some_and(|o| o != "success"),
                    });
                }
                _ => {}
            }
        }
        if !tool_content.is_empty() {
            out.messages.push(ParsedMessage {
                role: Role::Tool,
                content: tool_content,
            });
        }
        if !content.is_empty() {
            out.messages.push(ParsedMessage { role, content });
        }
    }
    if let Some(t) = meta_title.map(str::trim).filter(|t| !t.is_empty()) {
        out.title = Some(clean_title(t));
    }
    if out.title.is_none() {
        if let Some(p) = ctx["initial_prompt"].as_str() {
            if !p.trim().is_empty() {
                out.title = Some(clean_title(p));
            }
        }
    }
    out
}

fn walk(dir: &Path, depth: u8, out: &mut Vec<PathBuf>) {
    if depth == 0 {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else {
        return;
    };
    for entry in rd.flatten() {
        let path = entry.path();
        if path.is_dir() {
            walk(&path, depth - 1, out);
        } else {
            out.push(path);
        }
    }
}

fn is_jsonl(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()) == Some("jsonl")
}

fn session_dir(home: &Path, source: &str) -> Option<PathBuf> {
    match source {
        "free-pi" => Some(home.join(".free-pi").join("agent").join("sessions")),
        "pi" => Some(home.join(".pi").join("agent").join("sessions")),
        "rovodev" => Some(home.join(".rovodev").join("sessions")),
        _ => None,
    }
}

fn scan_pi(home: &Path, source: &str) -> Vec<SessionInfo> {
    let Some(dir) = session_dir(home, source) else {
        return Vec::new();
    };
    let mut files = Vec::new();
    walk(&dir, 5, &mut files);
    files
        .into_iter()
        .filter(|p| is_jsonl(p))
        .filter_map(|path| {
            let id = path.file_stem()?.to_str()?.to_string();
            let raw = fs::read_to_string(&path).ok()?;
            let parsed = parse_pi(&raw);
            if parsed.messages.is_empty() {
                return None;
            }
            let updated = parsed.updated_at.clone().or_else(|| {
                fs::metadata(&path)
                    .ok()?
                    .modified()
                    .ok()
                    .map(|_| String::new())
            });
            Some(SessionInfo {
                source: source.to_string(),
                id,
                title: parsed.title.unwrap_or_else(|| format!("Session {source}")),
                cwd: parsed.cwd,
                updated_at: updated.filter(|s| !s.is_empty()),
                message_count: parsed.messages.len(),
            })
        })
        .collect()
}

fn scan_rovo(home: &Path) -> Vec<SessionInfo> {
    let Some(dir) = session_dir(home, "rovodev") else {
        return Vec::new();
    };
    let Ok(rd) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    rd.flatten()
        .filter(|e| e.path().is_dir())
        .filter_map(|e| {
            let id = e.file_name().to_str()?.to_string();
            let raw = fs::read_to_string(e.path().join("session_context.json")).ok()?;
            let ctx: Value = serde_json::from_str(&raw).ok()?;
            let meta: Option<Value> = fs::read_to_string(e.path().join("metadata.json"))
                .ok()
                .and_then(|m| serde_json::from_str(&m).ok());
            let meta_title = meta.as_ref().and_then(|m| m["title"].as_str());
            let parsed = parse_rovo(&ctx, meta_title);
            if parsed.messages.is_empty() {
                return None;
            }
            Some(SessionInfo {
                source: "rovodev".to_string(),
                id,
                title: parsed
                    .title
                    .unwrap_or_else(|| "Session rovodev".to_string()),
                cwd: parsed.cwd,
                updated_at: parsed.updated_at,
                message_count: parsed.messages.len(),
            })
        })
        .collect()
}

/// Toutes les sessions importables, les plus récentes d'abord.
pub fn scan(home: &Path) -> Vec<SessionInfo> {
    let mut out = scan_pi(home, "free-pi");
    out.extend(scan_pi(home, "pi"));
    out.extend(scan_rovo(home));
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    out
}

fn load(home: &Path, source: &str, id: &str) -> CmdResult<ParsedSession> {
    if !safe_id(id) {
        return Err(CmdError::invalid("identifiant de session invalide"));
    }
    let dir = session_dir(home, source)
        .ok_or_else(|| CmdError::invalid("source de sessions inconnue"))?;
    match source {
        "free-pi" | "pi" => {
            let mut files = Vec::new();
            walk(&dir, 5, &mut files);
            let path = files
                .into_iter()
                .filter(|p| is_jsonl(p))
                .find(|p| p.file_stem().and_then(|s| s.to_str()) == Some(id))
                .ok_or_else(|| CmdError::new("not_found", "session introuvable"))?;
            let raw = fs::read_to_string(&path)
                .map_err(|e| CmdError::new("io", format!("session illisible : {e}")))?;
            Ok(parse_pi(&raw))
        }
        "rovodev" => {
            let base = dir.join(id);
            let raw = fs::read_to_string(base.join("session_context.json"))
                .map_err(|_| CmdError::new("not_found", "session introuvable"))?;
            let ctx: Value = serde_json::from_str(&raw)
                .map_err(|e| CmdError::new("invalid", format!("session illisible : {e}")))?;
            let meta: Option<Value> = fs::read_to_string(base.join("metadata.json"))
                .ok()
                .and_then(|m| serde_json::from_str(&m).ok());
            let meta_title = meta.as_ref().and_then(|m| m["title"].as_str());
            Ok(parse_rovo(&ctx, meta_title))
        }
        _ => Err(CmdError::invalid("source de sessions inconnue")),
    }
}

/// Importe une session dans le store (idempotent via le tag `import:`).
pub async fn import(
    store: &Store,
    home: &Path,
    source: &str,
    id: &str,
) -> CmdResult<ConversationSummary> {
    if !safe_id(id) {
        return Err(CmdError::invalid("identifiant de session invalide"));
    }
    let tag = format!("import:{source}:{id}");
    if let Some(found) = store
        .list_conversations(None, 1000)
        .await?
        .into_iter()
        .find(|c| c.tags.iter().any(|t| t == &tag))
    {
        return Ok(found);
    }
    let parsed = load(home, source, id)?;
    if parsed.messages.is_empty() {
        return Err(CmdError::invalid("cette session ne contient aucun message"));
    }
    let conv = store.create_conversation(None).await?;
    let title = parsed
        .title
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| format!("Session {source}"));
    store.rename_conversation(&conv.id, &title).await?;
    store.set_tags(&conv.id, &[tag]).await?;
    let mut parent: Option<String> = None;
    for m in parsed.messages {
        let node = store
            .insert_message(NewMessage {
                conversation_id: conv.id.clone(),
                parent_id: parent.clone(),
                role: m.role,
                content: m.content,
                model: None,
                status: MessageStatus::Complete,
            })
            .await?;
        parent = Some(node.id);
    }
    Ok(store.get_conversation(&conv.id).await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const PI: &str = r##"{"type":"session","version":3,"id":"s1","timestamp":"2026-12-14T09:36:54.136Z","cwd":"C:\\work"}
{"type":"model_change","id":"m1","timestamp":"2026-12-14T09:36:54.883Z","provider":"free-pi","modelId":"particle"}
{"type":"message","id":"u1","parentId":"m1","timestamp":"2026-12-14T09:37:00.000Z","message":{"role":"user","content":[{"type":"text","text":"Lis README"}]}}
{"type":"message","id":"a1","parentId":"u1","timestamp":"2026-12-14T09:37:05.000Z","message":{"role":"assistant","content":[{"type":"thinking","thinking":"je réfléchis"},{"type":"text","text":"OK"},{"type":"toolCall","id":"c1","name":"read","arguments":{"path":"README.md"}}]}}
{"type":"message","id":"t1","parentId":"a1","timestamp":"2026-12-14T09:37:06.000Z","message":{"role":"toolResult","toolCallId":"c1","toolName":"read","content":[{"type":"text","text":"# Titre"}],"isError":false}}
"##;

    #[test]
    fn pi_session_becomes_blocks() {
        let s = parse_pi(PI);
        assert_eq!(s.cwd.as_deref(), Some("C:\\work"));
        assert_eq!(s.title.as_deref(), Some("Lis README"));
        assert_eq!(s.updated_at.as_deref(), Some("2026-12-14T09:37:06.000Z"));
        assert_eq!(s.messages.len(), 3);
        assert_eq!(s.messages[0].role, Role::User);
        assert_eq!(s.messages[1].role, Role::Assistant);
        assert!(matches!(
            s.messages[1].content[0],
            ContentBlock::Thinking { .. }
        ));
        assert!(matches!(
            s.messages[1].content[2],
            ContentBlock::ToolUse { .. }
        ));
        assert_eq!(s.messages[2].role, Role::Tool);
        match &s.messages[2].content[0] {
            ContentBlock::ToolResult {
                tool_use_id,
                content,
                is_error,
            } => {
                assert_eq!(tool_use_id, "c1");
                assert_eq!(content, "# Titre");
                assert!(!is_error);
            }
            other => panic!("attendu ToolResult, reçu {other:?}"),
        }
    }

    #[test]
    fn rovo_session_becomes_blocks() {
        let ctx = json!({
            "workspace_path": "C:\\ws",
            "message_history": [
                {"kind": "request", "parts": [
                    {"part_kind": "system-prompt", "content": "gros prompt"},
                    {"part_kind": "user-prompt", "content": "Bonjour", "timestamp": "2026-12-15T12:53:15.000Z"}
                ]},
                {"kind": "response", "parts": [
                    {"part_kind": "thinking", "content": "hmm"},
                    {"part_kind": "tool-call", "tool_name": "powershell", "args": "{'command': 'ls'}", "tool_call_id": "t1"},
                    {"part_kind": "text", "content": "Voilà", "timestamp": "2026-12-15T12:53:21.000Z"}
                ]},
                {"kind": "request", "parts": [
                    {"part_kind": "tool-return", "tool_name": "powershell", "content": "fichier.txt", "tool_call_id": "t1", "outcome": "success"}
                ]}
            ]
        });
        let s = parse_rovo(&ctx, None);
        assert_eq!(s.cwd.as_deref(), Some("C:\\ws"));
        assert_eq!(s.title.as_deref(), Some("Bonjour"));
        assert_eq!(s.updated_at.as_deref(), Some("2026-12-15T12:53:21.000Z"));
        assert_eq!(s.messages.len(), 3);
        assert_eq!(s.messages[0].role, Role::User);
        assert_eq!(s.messages[1].role, Role::Assistant);
        assert_eq!(s.messages[1].content.len(), 3);
        assert!(matches!(
            s.messages[1].content[1],
            ContentBlock::ToolUse { .. }
        ));
        assert_eq!(s.messages[2].role, Role::Tool);
        let t = parse_rovo(&json!({"message_history": []}), Some("Titre manuel"));
        assert_eq!(t.title.as_deref(), Some("Titre manuel"));
    }

    #[tokio::test]
    async fn scan_and_import_are_idempotent() {
        let home = std::env::temp_dir().join(format!("confluo-sess-{}", uuid::Uuid::new_v4()));
        let dir = home
            .join(".free-pi")
            .join("agent")
            .join("sessions")
            .join("--proj--");
        fs::create_dir_all(&dir).expect("dossier de test");
        fs::write(dir.join("2026-12-14T09-36-54-136Z_abc.jsonl"), PI).expect("écriture session");
        let rdir = home.join(".rovodev").join("sessions").join("rovo-1");
        fs::create_dir_all(&rdir).expect("dossier rovo");
        fs::write(
            rdir.join("session_context.json"),
            r#"{"workspace_path":"C:\\ws","message_history":[{"kind":"request","parts":[{"part_kind":"user-prompt","content":"Salut"}]}]}"#,
        )
        .expect("écriture contexte");
        fs::write(rdir.join("metadata.json"), r#"{"title":null}"#).expect("metadata");

        let list = scan(&home);
        assert_eq!(list.len(), 2);
        assert!(
            list.iter()
                .any(|s| s.source == "free-pi" && s.message_count == 3)
        );

        let store = Store::open_in_memory().await.expect("store");
        let conv = import(&store, &home, "free-pi", "2026-12-14T09-36-54-136Z_abc")
            .await
            .expect("import");
        assert_eq!(conv.title, "Lis README");
        assert_eq!(
            conv.tags,
            vec!["import:free-pi:2026-12-14T09-36-54-136Z_abc"]
        );
        let detail = store.conversation_detail(&conv.id).await.expect("détail");
        assert_eq!(detail.messages.len(), 3);
        let again = import(&store, &home, "free-pi", "2026-12-14T09-36-54-136Z_abc")
            .await
            .expect("réimport");
        assert_eq!(again.id, conv.id);
        assert!(import(&store, &home, "free-pi", "../x").await.is_err());
        assert!(import(&store, &home, "pi", "absent").await.is_err());
        let _ = fs::remove_dir_all(&home);
    }
}
