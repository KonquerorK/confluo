//! Format wire OpenAI ↔ format interne. Parsing tolérant (`serde_json::Value`)
//! avec erreurs explicites pour ce qui n'est pas supporté.

use confluo_core::{
    ChatRequest, ChatResponse, ContentBlock, FinishReason, ImageSource, Message, ModelRef,
    ProviderError, ReasoningEffort, Role, SamplingParams, ToolDef, Usage,
};
use serde_json::{Map, Value, json};

/// Requête OpenAI analysée.
#[derive(Debug, Clone, PartialEq)]
pub struct ParsedChat {
    pub request: ChatRequest,
    pub stream: bool,
    pub include_usage: bool,
}

fn bad(msg: impl Into<String>) -> ProviderError {
    ProviderError::BadRequest(msg.into())
}

/// `data:<media_type>;base64,<data>` → Base64, sinon URL.
pub fn image_source(url: &str) -> ImageSource {
    if let Some(rest) = url.strip_prefix("data:") {
        if let Some((meta, data)) = rest.split_once(',') {
            if let Some(media_type) = meta.strip_suffix(";base64") {
                return ImageSource::Base64 {
                    media_type: media_type.to_string(),
                    data: data.to_string(),
                };
            }
        }
    }
    ImageSource::Url {
        url: url.to_string(),
    }
}

/// Contenu texte d'un message (`string`, tableau de parts texte, ou null).
fn text_of(content: &Value) -> Result<String, ProviderError> {
    match content {
        Value::Null => Ok(String::new()),
        Value::String(s) => Ok(s.clone()),
        Value::Array(parts) => {
            let mut out = String::new();
            for p in parts {
                match p["type"].as_str() {
                    Some("text") => out.push_str(p["text"].as_str().unwrap_or_default()),
                    other => {
                        return Err(bad(format!(
                            "type de contenu non supporté ici : {}",
                            other.unwrap_or("?")
                        )));
                    }
                }
            }
            Ok(out)
        }
        _ => Err(bad("`content` doit être une chaîne ou un tableau")),
    }
}

fn user_blocks(content: &Value) -> Result<Vec<ContentBlock>, ProviderError> {
    match content {
        Value::Array(parts) => {
            let mut out = Vec::new();
            for p in parts {
                match p["type"].as_str() {
                    Some("text") => {
                        out.push(ContentBlock::text(p["text"].as_str().unwrap_or_default()))
                    }
                    Some("image_url") => {
                        let url = p["image_url"]["url"]
                            .as_str()
                            .or_else(|| p["image_url"].as_str())
                            .ok_or_else(|| bad("image_url sans url"))?;
                        out.push(ContentBlock::Image {
                            source: image_source(url),
                        });
                    }
                    other => {
                        return Err(bad(format!(
                            "type de contenu non supporté : {}",
                            other.unwrap_or("?")
                        )));
                    }
                }
            }
            Ok(out)
        }
        other => Ok(vec![ContentBlock::text(text_of(other)?)]),
    }
}

fn parse_arguments(raw: &Value) -> Value {
    match raw {
        Value::String(s) if s.trim().is_empty() => json!({}),
        Value::String(s) => serde_json::from_str(s).unwrap_or_else(|_| json!({ "_raw": s })),
        Value::Object(_) => raw.clone(),
        _ => json!({}),
    }
}

/// Corps `/v1/chat/completions` → requête interne.
pub fn parse_chat(v: &Value) -> Result<ParsedChat, ProviderError> {
    let model = v["model"]
        .as_str()
        .map(str::trim)
        .filter(|m| !m.is_empty())
        .ok_or_else(|| bad("champ `model` requis"))?
        .to_string();
    if v["n"].as_u64().is_some_and(|n| n > 1) {
        return Err(bad("`n` > 1 n'est pas supporté"));
    }
    let raw_messages = v["messages"]
        .as_array()
        .ok_or_else(|| bad("champ `messages` requis (tableau)"))?;

    let mut system: Vec<String> = Vec::new();
    let mut messages = Vec::new();
    for m in raw_messages {
        let role = m["role"].as_str().unwrap_or_default();
        match role {
            "system" | "developer" => {
                let t = text_of(&m["content"])?;
                if !t.is_empty() {
                    system.push(t);
                }
            }
            "user" => messages.push(Message::new(Role::User, user_blocks(&m["content"])?)),
            "assistant" => {
                let mut blocks = Vec::new();
                let text = text_of(&m["content"])?;
                if !text.is_empty() {
                    blocks.push(ContentBlock::text(text));
                }
                for (i, c) in m["tool_calls"]
                    .as_array()
                    .map(|a| a.as_slice())
                    .unwrap_or_default()
                    .iter()
                    .enumerate()
                {
                    blocks.push(ContentBlock::ToolUse {
                        id: c["id"]
                            .as_str()
                            .map(str::to_string)
                            .unwrap_or_else(|| format!("call_{i}")),
                        name: c["function"]["name"]
                            .as_str()
                            .unwrap_or_default()
                            .to_string(),
                        input: parse_arguments(&c["function"]["arguments"]),
                    });
                }
                messages.push(Message::new(Role::Assistant, blocks));
            }
            "tool" => {
                let id = m["tool_call_id"]
                    .as_str()
                    .ok_or_else(|| bad("message `tool` sans `tool_call_id`"))?;
                messages.push(Message::new(
                    Role::Tool,
                    vec![ContentBlock::ToolResult {
                        tool_use_id: id.to_string(),
                        content: text_of(&m["content"])?,
                        is_error: false,
                    }],
                ));
            }
            other => return Err(bad(format!("rôle de message non supporté : « {other} »"))),
        }
    }

    let mut tools = Vec::new();
    for t in v["tools"]
        .as_array()
        .map(|a| a.as_slice())
        .unwrap_or_default()
    {
        if t["type"].as_str().unwrap_or("function") != "function" {
            continue;
        }
        let f = &t["function"];
        tools.push(ToolDef {
            name: f["name"]
                .as_str()
                .ok_or_else(|| bad("outil sans `name`"))?
                .to_string(),
            description: f["description"].as_str().unwrap_or_default().to_string(),
            parameters: if f["parameters"].is_object() {
                f["parameters"].clone()
            } else {
                json!({"type": "object", "properties": {}})
            },
        });
    }

    let stop = match &v["stop"] {
        Value::String(s) => vec![s.clone()],
        Value::Array(a) => a
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect(),
        _ => Vec::new(),
    };
    let max_tokens = v["max_completion_tokens"]
        .as_u64()
        .or_else(|| v["max_tokens"].as_u64());
    let params = SamplingParams {
        temperature: v["temperature"].as_f64().map(|f| f as f32),
        top_p: v["top_p"].as_f64().map(|f| f as f32),
        top_k: v["top_k"].as_u64().map(|k| k.min(u32::MAX as u64) as u32),
        max_tokens: max_tokens.map(|m| m.min(u32::MAX as u64) as u32),
        stop,
        seed: v["seed"].as_u64(),
    };

    Ok(ParsedChat {
        request: ChatRequest {
            model,
            system: (!system.is_empty()).then(|| system.join("\n\n")),
            messages,
            tools,
            params,
            response_format: v.get("response_format").filter(|r| r.is_object()).cloned(),
            // `reasoning_effort` (OpenAI) ou `reasoning.effort` (OpenRouter).
            reasoning: v["reasoning_effort"]
                .as_str()
                .or_else(|| v["reasoning"]["effort"].as_str())
                .and_then(ReasoningEffort::parse),
        },
        stream: v["stream"].as_bool().unwrap_or(false),
        include_usage: v["stream_options"]["include_usage"]
            .as_bool()
            .unwrap_or(false),
    })
}

pub fn usage_json(u: &Usage) -> Value {
    let mut obj = json!({
        "prompt_tokens": u.input_tokens,
        "completion_tokens": u.output_tokens,
        "total_tokens": u.input_tokens.saturating_add(u.output_tokens),
    });
    if let Some(c) = u.cached_tokens {
        obj["prompt_tokens_details"] = json!({ "cached_tokens": c });
    }
    obj
}

/// Réponse complète au format `chat.completion`.
pub fn completion_json(id: &str, created: u64, model: &ModelRef, resp: &ChatResponse) -> Value {
    let mut text = String::new();
    let mut reasoning = String::new();
    let mut calls = Vec::new();
    for b in &resp.message.content {
        match b {
            ContentBlock::Text { text: t } => text.push_str(t),
            ContentBlock::Thinking { text: t, .. } => reasoning.push_str(t),
            ContentBlock::ToolUse { id, name, input } => calls.push(json!({
                "id": id, "type": "function", "function": {"name": name, "arguments": input.to_string()},
            })),
            _ => {}
        }
    }
    let mut message = Map::new();
    message.insert("role".into(), "assistant".into());
    message.insert(
        "content".into(),
        if text.is_empty() && !calls.is_empty() {
            Value::Null
        } else {
            Value::String(text)
        },
    );
    if !reasoning.is_empty() {
        message.insert("reasoning_content".into(), reasoning.into());
    }
    if !calls.is_empty() {
        message.insert("tool_calls".into(), Value::Array(calls));
    }
    let mut out = json!({
        "id": id,
        "object": "chat.completion",
        "created": created,
        "model": model.to_string(),
        "choices": [{"index": 0, "message": Value::Object(message), "finish_reason": resp.finish_reason.as_openai()}],
    });
    if let Some(u) = &resp.usage {
        out["usage"] = usage_json(u);
    }
    out
}

/// Chunk `chat.completion.chunk`.
pub fn chunk_json(
    id: &str,
    created: u64,
    model: &str,
    delta: Value,
    finish: Option<&FinishReason>,
) -> Value {
    json!({
        "id": id,
        "object": "chat.completion.chunk",
        "created": created,
        "model": model,
        "choices": [{"index": 0, "delta": delta, "finish_reason": finish.map(FinishReason::as_openai)}],
    })
}

/// Erreur au format OpenAI.
pub fn error_json(e: &ProviderError) -> Value {
    let kind = match e.http_status() {
        400 | 404 => "invalid_request_error",
        401 => "authentication_error",
        429 => "rate_limit_error",
        _ => "server_error",
    };
    json!({"error": {"message": e.to_string(), "type": kind, "code": e.code(), "param": null}})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_full_request() {
        let v = json!({
            "model": "smart",
            "stream": true,
            "stream_options": {"include_usage": true},
            "max_tokens": 50,
            "stop": "FIN",
            "messages": [
                {"role": "system", "content": "s1"},
                {"role": "developer", "content": [{"type": "text", "text": "s2"}]},
                {"role": "user", "content": [
                    {"type": "text", "text": "vois"},
                    {"type": "image_url", "image_url": {"url": "data:image/png;base64,QUJD"}}
                ]},
                {"role": "assistant", "content": null, "tool_calls": [
                    {"id": "c1", "type": "function", "function": {"name": "f", "arguments": "{\"a\":1}"}}
                ]},
                {"role": "tool", "tool_call_id": "c1", "content": "42"}
            ],
            "tools": [{"type": "function", "function": {"name": "f", "parameters": {"type": "object"}}}]
        });
        let p = parse_chat(&v).expect("parse");
        assert!(p.stream && p.include_usage);
        let r = p.request;
        assert_eq!(r.system.as_deref(), Some("s1\n\ns2"));
        assert_eq!(r.params.max_tokens, Some(50));
        assert_eq!(r.params.stop, vec!["FIN"]);
        assert_eq!(r.messages.len(), 3);
        assert!(
            matches!(&r.messages[0].content[1], ContentBlock::Image { source: ImageSource::Base64 { media_type, data } } if media_type == "image/png" && data == "QUJD")
        );
        assert!(
            matches!(&r.messages[1].content[0], ContentBlock::ToolUse { input, .. } if input["a"] == 1)
        );
        assert!(
            matches!(&r.messages[2].content[0], ContentBlock::ToolResult { tool_use_id, content, .. } if tool_use_id == "c1" && content == "42")
        );
        assert_eq!(r.tools[0].name, "f");
    }

    #[test]
    fn rejects_invalid_requests() {
        assert!(parse_chat(&json!({"messages": []})).is_err());
        assert!(parse_chat(&json!({"model": "m"})).is_err());
        assert!(
            parse_chat(&json!({"model": "m", "messages": [{"role": "wizard", "content": "x"}]}))
                .is_err()
        );
        assert!(parse_chat(&json!({"model": "m", "n": 2, "messages": []})).is_err());
        assert!(parse_chat(&json!({"model": "m", "messages": [{"role": "user", "content": [{"type": "input_audio"}]}]})).is_err());
    }

    #[test]
    fn image_urls() {
        assert_eq!(
            image_source("https://x/y.png"),
            ImageSource::Url {
                url: "https://x/y.png".into()
            }
        );
    }
}
