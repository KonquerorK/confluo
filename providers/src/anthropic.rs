//! Adapter Anthropic (API Messages native, `/v1/messages`, `/v1/models`).
//!
//! Vérifié sur la doc officielle (2026-12) : en-têtes `x-api-key` et
//! `anthropic-version`, `max_tokens` obligatoire, événements SSE
//! `message_start`, `content_block_start|delta|stop` (`text_delta`,
//! `input_json_delta`, `thinking_delta`, `signature_delta`), `message_delta`,
//! `message_stop`, `ping`, `error`.

use std::collections::{BTreeMap, HashMap};

use async_trait::async_trait;
use confluo_core::{
    ChatChunk, ChatRequest, ChatResponse, ChatStream, ContentBlock, FinishReason, ImageSource,
    Message, ModelInfo, Provider, ProviderError, Role, Secret, SourceKind, Usage,
};
use reqwest::header::HeaderValue;
use serde_json::{Map, Value, json};

use crate::capabilities;
use crate::http;
use crate::stream::{ChunkDecoder, SseEvent, drive, lines, sse_events};

/// Version d'API documentée. Surchargeable via l'en-tête `anthropic-version`
/// dans la configuration du provider.
pub const API_VERSION: &str = "2026-10-21";
/// `max_tokens` par défaut (obligatoire chez Anthropic).
pub const DEFAULT_MAX_TOKENS: u32 = 8192;

pub struct Anthropic {
    id: String,
    base_url: String,
    client: reqwest::Client,
    missing_key: bool,
}

impl Anthropic {
    pub fn new(
        id: impl Into<String>,
        base_url: impl Into<String>,
        api_key: Option<Secret>,
        extra_headers: &BTreeMap<String, String>,
    ) -> Result<Self, ProviderError> {
        let mut headers = http::header_map(extra_headers)?;
        if !headers.contains_key("anthropic-version") {
            headers.insert("anthropic-version", HeaderValue::from_static(API_VERSION));
        }
        if !headers.contains_key(reqwest::header::ACCEPT) {
            headers.insert(
                reqwest::header::ACCEPT,
                HeaderValue::from_static("application/json, text/event-stream"),
            );
        }
        let key = api_key.filter(|k| !k.is_empty());
        if let Some(k) = &key {
            headers.insert("x-api-key", http::sensitive(k.expose())?);
        }
        Ok(Self {
            id: id.into(),
            base_url: base_url.into(),
            client: http::client(headers)?,
            missing_key: key.is_none(),
        })
    }

    fn url(&self, path: &str) -> String {
        http::join(&self.base_url, path)
    }

    fn ensure_key(&self) -> Result<(), ProviderError> {
        if self.missing_key {
            Err(ProviderError::Auth)
        } else {
            Ok(())
        }
    }

    async fn post_messages(&self, body: &Value) -> Result<reqwest::Response, ProviderError> {
        self.ensure_key()?;
        let resp = self
            .client
            .post(self.url("v1/messages"))
            .json(body)
            .send()
            .await
            .map_err(http::map_reqwest)?;
        http::check(resp).await
    }
}

// ---------- Traduction interne → wire ----------

fn wire_block(b: &ContentBlock) -> Option<Value> {
    Some(match b {
        ContentBlock::Text { text } if text.is_empty() => return None,
        ContentBlock::Text { text } => json!({"type": "text", "text": text}),
        ContentBlock::Image { source } => match source {
            ImageSource::Base64 { media_type, data } => json!({
                "type": "image", "source": {"type": "base64", "media_type": media_type, "data": data}
            }),
            ImageSource::Url { url } => {
                json!({"type": "image", "source": {"type": "url", "url": url}})
            }
        },
        ContentBlock::ToolUse { id, name, input } => {
            let input = if input.is_object() {
                input.clone()
            } else {
                json!({})
            };
            json!({"type": "tool_use", "id": id, "name": name, "input": input})
        }
        ContentBlock::ToolResult {
            tool_use_id,
            content,
            is_error,
        } => json!({
            "type": "tool_result", "tool_use_id": tool_use_id, "content": content, "is_error": is_error
        }),
        // Un bloc thinking sans signature serait rejeté : on l'omet.
        ContentBlock::Thinking {
            text,
            signature: Some(sig),
        } => {
            json!({"type": "thinking", "thinking": text, "signature": sig})
        }
        ContentBlock::Thinking {
            signature: None, ..
        } => return None,
    })
}

/// Corps de requête `/v1/messages`.
pub fn build_body(req: &ChatRequest, stream: bool) -> Value {
    let mut system: Vec<String> = req
        .system
        .iter()
        .filter(|s| !s.trim().is_empty())
        .cloned()
        .collect();
    let mut messages: Vec<Value> = Vec::new();
    for m in &req.messages {
        let role = match m.role {
            Role::System => {
                system.push(m.text_content());
                continue;
            }
            Role::Assistant => "assistant",
            Role::User | Role::Tool => "user",
        };
        let content: Vec<Value> = m.content.iter().filter_map(wire_block).collect();
        if content.is_empty() {
            continue;
        }
        // Fusion des messages consécutifs de même rôle (ex. résultats d'outils + texte).
        if let Some(last) = messages.last_mut().filter(|l| l["role"] == role) {
            if let Some(arr) = last["content"].as_array_mut() {
                arr.extend(content);
                continue;
            }
        }
        messages.push(json!({"role": role, "content": content}));
    }

    let mut body = Map::new();
    body.insert("model".into(), req.model.clone().into());
    body.insert(
        "max_tokens".into(),
        json!(req.params.max_tokens.unwrap_or(DEFAULT_MAX_TOKENS)),
    );
    if !system.is_empty() {
        body.insert("system".into(), system.join("\n\n").into());
    }
    body.insert("messages".into(), Value::Array(messages));
    if !req.tools.is_empty() {
        let tools: Vec<Value> = req
            .tools
            .iter()
            .map(|t| json!({"name": t.name, "description": t.description, "input_schema": t.parameters}))
            .collect();
        body.insert("tools".into(), Value::Array(tools));
    }
    let p = &req.params;
    if let Some(t) = p.temperature {
        body.insert("temperature".into(), json!(t));
    }
    if let Some(t) = p.top_p {
        body.insert("top_p".into(), json!(t));
    }
    if let Some(k) = p.top_k {
        body.insert("top_k".into(), json!(k));
    }
    if !p.stop.is_empty() {
        body.insert("stop_sequences".into(), json!(p.stop));
    }
    // Réflexion étendue : budget selon l'effort ; `max_tokens` doit le dépasser
    // et l'échantillonnage personnalisé est refusé dans ce mode.
    if let Some(e) = req.reasoning {
        let budget = e.thinking_budget();
        body.insert(
            "thinking".into(),
            json!({"type": "enabled", "budget_tokens": budget}),
        );
        let max = req
            .params
            .max_tokens
            .unwrap_or(DEFAULT_MAX_TOKENS)
            .max(budget + DEFAULT_MAX_TOKENS);
        body.insert("max_tokens".into(), json!(max));
        for k in ["temperature", "top_p", "top_k"] {
            body.remove(k);
        }
    }
    if stream {
        body.insert("stream".into(), Value::Bool(true));
    }
    Value::Object(body)
}

// ---------- Traduction wire → interne ----------

fn as_u32(v: &Value) -> Option<u32> {
    v.as_u64().map(|n| n.min(u32::MAX as u64) as u32)
}

/// Erreur `{"type":"error","error":{"type","message"}}`.
fn api_error(v: &Value) -> ProviderError {
    let err = v.get("error").unwrap_or(v);
    let kind = err["type"].as_str().unwrap_or_default();
    let msg = err["message"].as_str().unwrap_or("erreur inconnue");
    match kind {
        "rate_limit_error" => ProviderError::RateLimited { retry_after: None },
        "overloaded_error" => ProviderError::upstream(529, msg),
        "authentication_error" | "permission_error" => ProviderError::Auth,
        "not_found_error" => ProviderError::ModelNotFound(msg.to_string()),
        "invalid_request_error" if msg.contains("prompt is too long") => {
            ProviderError::ContextTooLong
        }
        "invalid_request_error" => ProviderError::BadRequest(msg.to_string()),
        _ => ProviderError::upstream(500, msg),
    }
}

pub fn parse_response(v: &Value) -> Result<ChatResponse, ProviderError> {
    if v["type"] == "error" {
        return Err(api_error(v));
    }
    let mut content = Vec::new();
    let mut has_tools = false;
    for b in v["content"]
        .as_array()
        .map(|a| a.as_slice())
        .unwrap_or_default()
    {
        match b["type"].as_str() {
            Some("text") => {
                content.push(ContentBlock::text(b["text"].as_str().unwrap_or_default()))
            }
            Some("thinking") => content.push(ContentBlock::Thinking {
                text: b["thinking"].as_str().unwrap_or_default().to_string(),
                signature: b["signature"].as_str().map(str::to_string),
            }),
            Some("tool_use") => {
                has_tools = true;
                content.push(ContentBlock::ToolUse {
                    id: b["id"].as_str().unwrap_or_default().to_string(),
                    name: b["name"].as_str().unwrap_or_default().to_string(),
                    input: b.get("input").cloned().unwrap_or_else(|| json!({})),
                });
            }
            _ => {}
        }
    }
    let mut finish = v["stop_reason"]
        .as_str()
        .map(FinishReason::from_provider)
        .unwrap_or(FinishReason::Stop);
    if has_tools && finish == FinishReason::Stop {
        finish = FinishReason::ToolCalls;
    }
    let u = &v["usage"];
    Ok(ChatResponse {
        message: Message::new(Role::Assistant, content),
        usage: u.is_object().then(|| Usage {
            input_tokens: as_u32(&u["input_tokens"]).unwrap_or(0),
            output_tokens: as_u32(&u["output_tokens"]).unwrap_or(0),
            cached_tokens: as_u32(&u["cache_read_input_tokens"]),
        }),
        finish_reason: finish,
    })
}

/// Décodeur SSE Anthropic.
#[derive(Default)]
pub struct Decoder {
    done: bool,
    finish: Option<FinishReason>,
    usage: Usage,
    saw_usage: bool,
    /// index de bloc Anthropic → index de tool call (compteur dédié)
    tool_index: HashMap<u64, u32>,
    next_tool: u32,
}

impl ChunkDecoder for Decoder {
    type Input = SseEvent;

    fn decode(&mut self, ev: SseEvent) -> Result<Vec<ChatChunk>, ProviderError> {
        if ev.data.trim().is_empty() {
            return Ok(Vec::new());
        }
        let v: Value = serde_json::from_str(&ev.data)
            .map_err(|e| ProviderError::Decode(format!("événement SSE invalide : {e}")))?;
        let kind = v["type"]
            .as_str()
            .or(ev.event.as_deref())
            .unwrap_or_default();
        let mut out = Vec::new();
        match kind {
            "message_start" => {
                let u = &v["message"]["usage"];
                if u.is_object() {
                    self.saw_usage = true;
                    self.usage.input_tokens = as_u32(&u["input_tokens"]).unwrap_or(0);
                    self.usage.cached_tokens = as_u32(&u["cache_read_input_tokens"]);
                    self.usage.output_tokens = as_u32(&u["output_tokens"]).unwrap_or(0);
                }
            }
            "content_block_start" => {
                let idx = v["index"].as_u64().unwrap_or(0);
                let block = &v["content_block"];
                match block["type"].as_str() {
                    Some("tool_use") => {
                        let t = self.next_tool;
                        self.next_tool += 1;
                        self.tool_index.insert(idx, t);
                        out.push(ChatChunk::ToolCallDelta {
                            index: t,
                            id: block["id"].as_str().map(str::to_string),
                            name: block["name"].as_str().map(str::to_string),
                            arguments_delta: String::new(),
                        });
                    }
                    Some("text") => {
                        if let Some(t) = block["text"].as_str().filter(|t| !t.is_empty()) {
                            out.push(ChatChunk::TextDelta {
                                text: t.to_string(),
                            });
                        }
                    }
                    Some("thinking") => {
                        if let Some(t) = block["thinking"].as_str().filter(|t| !t.is_empty()) {
                            out.push(ChatChunk::ThinkingDelta {
                                text: t.to_string(),
                            });
                        }
                    }
                    _ => {}
                }
            }
            "content_block_delta" => {
                let idx = v["index"].as_u64().unwrap_or(0);
                let d = &v["delta"];
                match d["type"].as_str() {
                    Some("text_delta") => {
                        if let Some(t) = d["text"].as_str().filter(|t| !t.is_empty()) {
                            out.push(ChatChunk::TextDelta {
                                text: t.to_string(),
                            });
                        }
                    }
                    Some("thinking_delta") => {
                        if let Some(t) = d["thinking"].as_str().filter(|t| !t.is_empty()) {
                            out.push(ChatChunk::ThinkingDelta {
                                text: t.to_string(),
                            });
                        }
                    }
                    Some("input_json_delta") => {
                        let index = *self.tool_index.get(&idx).unwrap_or(&0);
                        out.push(ChatChunk::ToolCallDelta {
                            index,
                            id: None,
                            name: None,
                            arguments_delta: d["partial_json"]
                                .as_str()
                                .unwrap_or_default()
                                .to_string(),
                        });
                    }
                    // signature_delta : nécessaire seulement pour renvoyer le
                    // raisonnement au tour suivant (phase 3, boucle d'outils).
                    _ => {}
                }
            }
            "message_delta" => {
                if let Some(r) = v["delta"]["stop_reason"].as_str() {
                    self.finish = Some(FinishReason::from_provider(r));
                }
                if let Some(o) = as_u32(&v["usage"]["output_tokens"]) {
                    self.saw_usage = true;
                    self.usage.output_tokens = o;
                }
            }
            "message_stop" => self.done = true,
            "error" => return Err(api_error(&v)),
            _ => {} // ping, content_block_stop, événements futurs
        }
        Ok(out)
    }

    fn is_done(&self) -> bool {
        self.done
    }

    fn flush(&mut self) -> Vec<ChatChunk> {
        let mut out = Vec::new();
        if self.saw_usage {
            out.push(ChatChunk::Usage { usage: self.usage });
        }
        let mut reason = self.finish.take().unwrap_or(FinishReason::Stop);
        if self.next_tool > 0 && reason == FinishReason::Stop {
            reason = FinishReason::ToolCalls;
        }
        out.push(ChatChunk::Finish { reason });
        out
    }
}

#[async_trait]
impl Provider for Anthropic {
    fn id(&self) -> &str {
        &self.id
    }

    fn kind(&self) -> SourceKind {
        SourceKind::Cloud
    }

    async fn list_models(&self) -> Result<Vec<ModelInfo>, ProviderError> {
        self.ensure_key()?;
        let resp = self
            .client
            .get(self.url("v1/models?limit=1000"))
            .send()
            .await
            .map_err(http::map_reqwest)?;
        let v: Value = http::check(resp)
            .await?
            .json()
            .await
            .map_err(http::map_reqwest)?;
        Ok(v["data"]
            .as_array()
            .map(|a| a.as_slice())
            .unwrap_or_default()
            .iter()
            .filter_map(|m| {
                let id = m["id"].as_str()?;
                let mut caps = capabilities::guess(id);
                caps.vision = true;
                caps.tools = true;
                caps.max_context = caps.max_context.or(Some(200_000));
                let mut info = ModelInfo::new(id).with_capabilities(caps);
                if let Some(name) = m["display_name"].as_str() {
                    info.display_name = name.to_string();
                }
                Some(info)
            })
            .collect())
    }

    async fn chat(&self, req: ChatRequest) -> Result<ChatResponse, ProviderError> {
        let v: Value = self
            .post_messages(&build_body(&req, false))
            .await?
            .json()
            .await
            .map_err(http::map_reqwest)?;
        parse_response(&v)
    }

    async fn chat_stream(&self, req: ChatRequest) -> Result<ChatStream, ProviderError> {
        let resp = self.post_messages(&build_body(&req, true)).await?;
        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|v| v.to_ascii_lowercase())
            .unwrap_or_default();
        if content_type.contains("application/json") && !content_type.contains("event-stream") {
            let v: Value = resp.json().await.map_err(http::map_reqwest)?;
            let parsed = parse_response(&v)?;
            return Ok(crate::stream::chunks_stream(
                crate::stream::response_chunks(parsed),
            ));
        }
        Ok(drive(
            sse_events(lines(resp.bytes_stream())),
            Decoder::default(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn translation_to_wire() {
        let req = ChatRequest {
            model: "claude-sonnet-4-5".into(),
            system: Some("sys".into()),
            messages: vec![
                Message::system("sys2"),
                Message::user("salut"),
                Message::new(
                    Role::Assistant,
                    vec![
                        ContentBlock::Thinking {
                            text: "t".into(),
                            signature: None,
                        },
                        ContentBlock::ToolUse {
                            id: "tu1".into(),
                            name: "f".into(),
                            input: json!({"x": 1}),
                        },
                    ],
                ),
                Message::new(
                    Role::Tool,
                    vec![ContentBlock::ToolResult {
                        tool_use_id: "tu1".into(),
                        content: "r".into(),
                        is_error: false,
                    }],
                ),
                Message::user("et ensuite ?"),
            ],
            ..Default::default()
        };
        let body = build_body(&req, true);
        assert_eq!(body["system"], "sys\n\nsys2");
        assert_eq!(body["max_tokens"], DEFAULT_MAX_TOKENS);
        let msgs = body["messages"].as_array().expect("messages");
        assert_eq!(
            msgs.len(),
            3,
            "tool_result + texte fusionnés dans un seul message user"
        );
        assert_eq!(
            msgs[1]["content"].as_array().map(Vec::len),
            Some(1),
            "thinking sans signature omis"
        );
        assert_eq!(msgs[2]["content"][0]["type"], "tool_result");
        assert_eq!(msgs[2]["content"][1]["text"], "et ensuite ?");
        assert_eq!(body["stream"], true);
    }

    #[test]
    fn error_mapping() {
        let e = api_error(
            &json!({"type": "error", "error": {"type": "overloaded_error", "message": "busy"}}),
        );
        assert!(e.is_retryable());
        let e = api_error(
            &json!({"type": "error", "error": {"type": "invalid_request_error", "message": "prompt is too long: 300000 tokens"}}),
        );
        assert_eq!(e, ProviderError::ContextTooLong);
    }
}
