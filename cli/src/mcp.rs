//! Serveur MCP stdio exposant Confluo aux autres outils et IA.
//!
//! Protocole MCP (JSON-RPC 2.0, un message par ligne sur stdin/stdout).
//! Outils : `list_models`, `chat`, `list_conversations`, `get_conversation`.
//! Les logs vont sur stderr (jamais sur stdout, réservé au protocole).

use anyhow::{Result, bail};
use confluo_core::router::Router;
use confluo_core::{ChatRequest, Message};
use confluo_store::{SecretStore, Store, build_router};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

const PROTOCOL_VERSION: &str = "2025-03-26";

pub fn tools() -> Value {
    json!([
        {
            "name": "list_models",
            "description": "Liste tous les modèles disponibles dans Confluo (cloud et locaux), avec leurs capacités. L'identifiant renvoyé s'utilise tel quel dans l'outil chat (format source/modèle ou alias).",
            "inputSchema": {"type": "object", "properties": {}}
        },
        {
            "name": "chat",
            "description": "Envoie un message à un modèle de Confluo (cloud, local, alias) et renvoie la réponse texte complète.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "prompt": {"type": "string", "description": "Message de l'utilisateur"},
                    "model": {"type": "string", "description": "Modèle (source/modèle, alias, ex. fast). Absent = modèle par défaut de Confluo."},
                    "system": {"type": "string", "description": "Instructions système facultatives"}
                },
                "required": ["prompt"]
            }
        },
        {
            "name": "list_conversations",
            "description": "Liste les conversations enregistrées dans Confluo (plus récentes d'abord), avec recherche plein texte facultative.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Recherche dans les titres et le contenu"},
                    "limit": {"type": "integer", "description": "Nombre maximum (défaut 20)"}
                }
            }
        },
        {
            "name": "get_conversation",
            "description": "Renvoie une conversation Confluo au format Markdown (branche active).",
            "inputSchema": {
                "type": "object",
                "properties": {"id": {"type": "string", "description": "Identifiant de la conversation"}},
                "required": ["id"]
            }
        }
    ])
}

fn text_result(text: impl Into<String>, is_error: bool) -> Value {
    json!({"content": [{"type": "text", "text": text.into()}], "isError": is_error})
}

async fn list_models(router: &Router) -> Result<String> {
    let models = router.list_models().await;
    let items: Vec<Value> = models
        .into_iter()
        .map(|m| {
            json!({
                "id": m.reference.to_string(),
                "displayName": m.info.display_name,
                "local": m.kind.is_local(),
                "capabilities": m.info.capabilities,
            })
        })
        .collect();
    Ok(serde_json::to_string_pretty(&items)?)
}

async fn chat(store: &Store, router: &Router, args: &Value) -> Result<String> {
    let prompt = args["prompt"].as_str().unwrap_or("").trim();
    if prompt.is_empty() {
        bail!("paramètre « prompt » manquant");
    }
    let model = match args["model"]
        .as_str()
        .map(str::trim)
        .filter(|m| !m.is_empty())
    {
        Some(m) => m.to_string(),
        None => {
            let settings = store.get_settings().await?;
            match settings.default_model.filter(|m| !m.trim().is_empty()) {
                Some(m) => m,
                None => router
                    .list_models()
                    .await
                    .into_iter()
                    .next()
                    .map(|m| m.reference.to_string())
                    .ok_or_else(|| anyhow::anyhow!("aucun modèle disponible dans Confluo"))?,
            }
        }
    };
    let req = ChatRequest {
        model,
        system: args["system"].as_str().map(str::to_string),
        messages: vec![Message::user(prompt)],
        ..Default::default()
    };
    let (_mref, resp) = router.chat(req).await?;
    let text = resp.message.text_content();
    Ok(if text.trim().is_empty() {
        "(réponse vide)".to_string()
    } else {
        text
    })
}

async fn list_conversations(store: &Store, args: &Value) -> Result<String> {
    let query = args["query"]
        .as_str()
        .map(str::trim)
        .filter(|q| !q.is_empty());
    let limit = args["limit"]
        .as_u64()
        .map(|l| l.clamp(1, 100) as u32)
        .unwrap_or(20);
    let list = store.list_conversations(query, limit).await?;
    let items: Vec<Value> = list
        .into_iter()
        .map(|c| {
            json!({
                "id": c.id,
                "title": c.title,
                "model": c.model,
                "pinned": c.pinned,
                "tags": c.tags,
                "updatedAt": c.updated_at,
            })
        })
        .collect();
    Ok(serde_json::to_string_pretty(&items)?)
}

async fn call_tool(store: &Store, router: &Router, params: &Value) -> Value {
    let name = params["name"].as_str().unwrap_or("");
    let args = params.get("arguments").cloned().unwrap_or(json!({}));
    let result = match name {
        "list_models" => list_models(router).await,
        "chat" => chat(store, router, &args).await,
        "list_conversations" => list_conversations(store, &args).await,
        "get_conversation" => match args["id"].as_str().filter(|i| !i.trim().is_empty()) {
            Some(id) => store.export_markdown(id.trim()).await.map_err(Into::into),
            None => Err(anyhow::anyhow!("paramètre « id » manquant")),
        },
        other => Err(anyhow::anyhow!("outil inconnu : {other}")),
    };
    match result {
        Ok(text) => text_result(text, false),
        Err(e) => text_result(format!("Erreur : {e}"), true),
    }
}

fn ok_reply(id: &Value, result: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "result": result})
}

fn err_reply(id: &Value, code: i32, message: impl Into<String>) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message.into()}})
}

/// Boucle stdio : un message JSON-RPC par ligne, une réponse par requête.
pub async fn serve(store: Store, secrets: &dyn SecretStore) -> Result<()> {
    let router = build_router(&store, secrets).await?;
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let mut out = tokio::io::stdout();
    while let Some(line) = lines.next_line().await? {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<Value>(line) else {
            tracing::warn!("message MCP illisible ignoré");
            continue;
        };
        // Notifications (sans id) : aucune réponse.
        let Some(id) = msg.get("id").cloned() else {
            continue;
        };
        let method = msg["method"].as_str().unwrap_or("");
        let params = msg.get("params").cloned().unwrap_or(Value::Null);
        let reply = match method {
            "initialize" => {
                let version = params["protocolVersion"]
                    .as_str()
                    .unwrap_or(PROTOCOL_VERSION);
                ok_reply(
                    &id,
                    json!({
                        "protocolVersion": version,
                        "capabilities": {"tools": {}},
                        "serverInfo": {"name": "confluo", "version": env!("CARGO_PKG_VERSION")}
                    }),
                )
            }
            "ping" => ok_reply(&id, json!({})),
            "tools/list" => ok_reply(&id, json!({"tools": tools()})),
            "tools/call" => ok_reply(&id, call_tool(&store, &router, &params).await),
            "resources/list" => ok_reply(&id, json!({"resources": []})),
            "prompts/list" => ok_reply(&id, json!({"prompts": []})),
            other => err_reply(&id, -32601, format!("méthode inconnue : {other}")),
        };
        let mut text = reply.to_string();
        text.push('\n');
        out.write_all(text.as_bytes()).await?;
        out.flush().await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_catalog_is_valid_mcp() {
        let list = tools();
        let arr = list.as_array().expect("tableau d'outils");
        assert_eq!(arr.len(), 4);
        let names: Vec<&str> = arr.iter().filter_map(|t| t["name"].as_str()).collect();
        assert_eq!(
            names,
            vec![
                "list_models",
                "chat",
                "list_conversations",
                "get_conversation"
            ]
        );
        for t in arr {
            assert!(t["description"].as_str().is_some_and(|d| !d.is_empty()));
            assert_eq!(t["inputSchema"]["type"], "object");
        }
        let chat = arr.iter().find(|t| t["name"] == "chat").expect("chat");
        assert_eq!(chat["inputSchema"]["required"], json!(["prompt"]));
    }

    #[test]
    fn replies_are_jsonrpc() {
        let ok = ok_reply(&json!(3), json!({"tools": []}));
        assert_eq!(ok["jsonrpc"], "2.0");
        assert_eq!(ok["id"], 3);
        assert!(ok.get("result").is_some());
        let err = err_reply(&json!("a"), -32601, "inconnue");
        assert_eq!(err["error"]["code"], -32601);
        let r = text_result("bonjour", false);
        assert_eq!(r["content"][0]["text"], "bonjour");
        assert_eq!(r["isError"], false);
        let r = text_result("boum", true);
        assert_eq!(r["isError"], true);
    }
}
