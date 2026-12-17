//! Adapter générique OpenAI-compatible (`/chat/completions`, `/models`,
//! `/embeddings`). Couvre OpenAI, DeepSeek, Groq, Mistral, xAI, Together,
//! Fireworks, Perplexity, OpenRouter, LM Studio, llama.cpp server, vLLM…
//! Les écarts entre implémentations sont isolés dans [`Quirks`].

use std::collections::BTreeMap;

use async_trait::async_trait;
use confluo_core::{
    ChatChunk, ChatRequest, ChatResponse, ChatStream, ContentBlock, EmbeddingsRequest,
    EmbeddingsResponse, FinishReason, ImageSource, Message, ModelInfo, Provider, ProviderError,
    Role, Secret, SourceKind, Usage,
};
use reqwest::header::AUTHORIZATION;
use serde_json::{Map, Value, json};

use crate::capabilities;
use crate::http;
use crate::stream::{
    ChunkDecoder, SseEvent, chunks_stream, drive, lines, response_chunks, sse_events,
};

/// Écarts de comportement entre serveurs « compatibles ».
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Quirks {
    /// Envoyer `stream_options.include_usage` (rejeté par certains serveurs).
    pub include_usage_in_stream: bool,
    /// `max_completion_tokens` (OpenAI récent) plutôt que `max_tokens`.
    pub use_max_completion_tokens: bool,
    /// Masquer les modèles non-chat de `/models` (embeddings, tts…).
    pub filter_non_chat: bool,
}

impl Quirks {
    pub const OPENAI: Self = Self {
        include_usage_in_stream: true,
        use_max_completion_tokens: true,
        filter_non_chat: true,
    };
    pub const COMPATIBLE: Self = Self {
        include_usage_in_stream: true,
        use_max_completion_tokens: false,
        filter_non_chat: false,
    };
}

/// Options de construction.
pub struct OpenAiCompatOptions {
    pub id: String,
    pub kind: SourceKind,
    pub base_url: String,
    pub api_key: Option<Secret>,
    pub headers: BTreeMap<String, String>,
    pub quirks: Quirks,
    /// Une clé est obligatoire (OpenAI) : sans clé, `Auth` immédiat.
    pub require_key: bool,
}

pub struct OpenAiCompat {
    id: String,
    kind: SourceKind,
    base_url: String,
    client: reqwest::Client,
    quirks: Quirks,
    missing_key: bool,
}

impl OpenAiCompat {
    pub fn new(opts: OpenAiCompatOptions) -> Result<Self, ProviderError> {
        let mut headers = http::header_map(&opts.headers)?;
        let key = opts.api_key.filter(|k| !k.is_empty());
        if let Some(k) = &key {
            headers.insert(
                AUTHORIZATION,
                http::sensitive(&format!("Bearer {}", k.expose()))?,
            );
        }
        Ok(Self {
            missing_key: opts.require_key && key.is_none(),
            id: opts.id,
            kind: opts.kind,
            base_url: opts.base_url,
            client: http::client(headers)?,
            quirks: opts.quirks,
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

    async fn post(&self, path: &str, body: &Value) -> Result<reqwest::Response, ProviderError> {
        self.ensure_key()?;
        let resp = self
            .client
            .post(self.url(path))
            .header(
                reqwest::header::ACCEPT,
                "application/json, text/event-stream",
            )
            .json(body)
            .send()
            .await
            .map_err(http::map_reqwest)?;
        http::check(resp).await
    }
}

// ---------- Traduction interne → wire ----------

fn image_url(source: &ImageSource) -> String {
    match source {
        ImageSource::Base64 { media_type, data } => format!("data:{media_type};base64,{data}"),
        ImageSource::Url { url } => url.clone(),
    }
}

fn user_content(blocks: &[&ContentBlock]) -> Value {
    let only_text = blocks
        .iter()
        .all(|b| matches!(b, ContentBlock::Text { .. }));
    if only_text {
        let text: String = blocks
            .iter()
            .filter_map(|b| match b {
                ContentBlock::Text { text } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        return Value::String(text);
    }
    Value::Array(
        blocks
            .iter()
            .filter_map(|b| match b {
                ContentBlock::Text { text } => Some(json!({"type": "text", "text": text})),
                ContentBlock::Image { source } => {
                    Some(json!({"type": "image_url", "image_url": {"url": image_url(source)}}))
                }
                _ => None,
            })
            .collect(),
    )
}

/// Messages au format OpenAI.
pub fn wire_messages(req: &ChatRequest) -> Vec<Value> {
    let mut out = Vec::new();
    if let Some(system) = req.system.as_ref().filter(|s| !s.trim().is_empty()) {
        out.push(json!({"role": "system", "content": system}));
    }
    for m in &req.messages {
        match m.role {
            Role::System => out.push(json!({"role": "system", "content": m.text_content()})),
            Role::Assistant => {
                let text = m.text_content();
                let calls: Vec<Value> = m
                    .content
                    .iter()
                    .filter_map(|b| match b {
                        ContentBlock::ToolUse { id, name, input } => Some(json!({
                            "id": id,
                            "type": "function",
                            "function": {"name": name, "arguments": input.to_string()},
                        })),
                        _ => None,
                    })
                    .collect();
                let mut obj = Map::new();
                obj.insert("role".into(), "assistant".into());
                obj.insert(
                    "content".into(),
                    if text.is_empty() && !calls.is_empty() {
                        Value::Null
                    } else {
                        Value::String(text)
                    },
                );
                if !calls.is_empty() {
                    obj.insert("tool_calls".into(), Value::Array(calls));
                }
                out.push(Value::Object(obj));
            }
            Role::User | Role::Tool => {
                for b in &m.content {
                    if let ContentBlock::ToolResult {
                        tool_use_id,
                        content,
                        ..
                    } = b
                    {
                        out.push(json!({"role": "tool", "tool_call_id": tool_use_id, "content": content}));
                    }
                }
                let rest: Vec<&ContentBlock> = m
                    .content
                    .iter()
                    .filter(|b| matches!(b, ContentBlock::Text { .. } | ContentBlock::Image { .. }))
                    .collect();
                if !rest.is_empty() {
                    out.push(json!({"role": "user", "content": user_content(&rest)}));
                }
            }
        }
    }
    out
}

/// Corps de requête `/chat/completions`.
pub fn build_body(req: &ChatRequest, stream: bool, quirks: Quirks) -> Value {
    let mut body = Map::new();
    body.insert("model".into(), req.model.clone().into());
    body.insert("messages".into(), Value::Array(wire_messages(req)));
    if !req.tools.is_empty() {
        let tools: Vec<Value> = req
            .tools
            .iter()
            .map(|t| {
                json!({"type": "function", "function": {
                    "name": t.name, "description": t.description, "parameters": t.parameters,
                }})
            })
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
    if let Some(m) = p.max_tokens {
        let field = if quirks.use_max_completion_tokens {
            "max_completion_tokens"
        } else {
            "max_tokens"
        };
        body.insert(field.into(), json!(m));
    }
    if !p.stop.is_empty() {
        body.insert("stop".into(), json!(p.stop));
    }
    if let Some(s) = p.seed {
        body.insert("seed".into(), json!(s));
    }
    if let Some(rf) = &req.response_format {
        body.insert("response_format".into(), rf.clone());
    }
    if let Some(e) = req.reasoning {
        body.insert("reasoning_effort".into(), e.three_level().into());
    }
    if stream {
        body.insert("stream".into(), Value::Bool(true));
        if quirks.include_usage_in_stream {
            body.insert("stream_options".into(), json!({"include_usage": true}));
        }
    }
    Value::Object(body)
}

// ---------- Traduction wire → interne ----------

fn as_u32(v: &Value) -> u32 {
    v.as_u64()
        .map(|n| n.min(u32::MAX as u64) as u32)
        .unwrap_or(0)
}

pub fn parse_usage(u: &Value) -> Option<Usage> {
    if !u.is_object() {
        return None;
    }
    Some(Usage {
        input_tokens: as_u32(&u["prompt_tokens"]),
        output_tokens: as_u32(&u["completion_tokens"]),
        cached_tokens: u
            .pointer("/prompt_tokens_details/cached_tokens")
            .and_then(Value::as_u64)
            .map(|n| n.min(u32::MAX as u64) as u32),
    })
}

fn parse_arguments(raw: &str) -> Value {
    if raw.trim().is_empty() {
        return Value::Object(Map::new());
    }
    serde_json::from_str(raw).unwrap_or_else(|_| json!({ "_raw": raw }))
}

/// Erreur reçue dans le corps d'un flux (`{"error": {...}}`).
fn stream_error(err: &Value) -> ProviderError {
    let msg = err
        .get("message")
        .and_then(Value::as_str)
        .or_else(|| err.as_str())
        .unwrap_or("erreur inconnue");
    let kind = err
        .get("type")
        .or_else(|| err.get("code"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    if kind.contains("rate_limit") {
        ProviderError::RateLimited { retry_after: None }
    } else {
        ProviderError::upstream(500, msg)
    }
}

/// Réponse non-stream → `ChatResponse`.
pub fn parse_response(v: &Value) -> Result<ChatResponse, ProviderError> {
    if let Some(err) = v.get("error") {
        return Err(stream_error(err));
    }
    let choice = v
        .pointer("/choices/0")
        .ok_or_else(|| ProviderError::Decode("réponse sans `choices`".into()))?;
    let msg = &choice["message"];
    let mut content = Vec::new();
    for key in ["reasoning_content", "reasoning"] {
        if let Some(t) = msg
            .get(key)
            .and_then(Value::as_str)
            .filter(|t| !t.is_empty())
        {
            content.push(ContentBlock::Thinking {
                text: t.to_string(),
                signature: None,
            });
            break;
        }
    }
    if let Some(t) = msg
        .get("content")
        .and_then(Value::as_str)
        .filter(|t| !t.is_empty())
    {
        content.push(ContentBlock::text(t));
    }
    let mut has_tools = false;
    if let Some(calls) = msg.get("tool_calls").and_then(Value::as_array) {
        for (i, c) in calls.iter().enumerate() {
            has_tools = true;
            content.push(ContentBlock::ToolUse {
                id: c["id"]
                    .as_str()
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("call_{i}")),
                name: c
                    .pointer("/function/name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                input: parse_arguments(
                    c.pointer("/function/arguments")
                        .and_then(Value::as_str)
                        .unwrap_or(""),
                ),
            });
        }
    }
    let mut finish = choice["finish_reason"]
        .as_str()
        .map(FinishReason::from_provider)
        .unwrap_or(FinishReason::Stop);
    if has_tools && finish == FinishReason::Stop {
        finish = FinishReason::ToolCalls;
    }
    Ok(ChatResponse {
        message: Message::new(Role::Assistant, content),
        usage: v.get("usage").and_then(parse_usage),
        finish_reason: finish,
    })
}

/// Décodeur SSE OpenAI.
#[derive(Default)]
pub struct Decoder {
    done: bool,
    finish: Option<FinishReason>,
    usage: Option<Usage>,
    saw_tool: bool,
}

impl ChunkDecoder for Decoder {
    type Input = SseEvent;

    fn decode(&mut self, ev: SseEvent) -> Result<Vec<ChatChunk>, ProviderError> {
        let data = ev.data.trim();
        if data == "[DONE]" {
            self.done = true;
            return Ok(Vec::new());
        }
        if data.is_empty() {
            return Ok(Vec::new());
        }
        let v: Value = serde_json::from_str(data)
            .map_err(|e| ProviderError::Decode(format!("chunk SSE invalide : {e}")))?;
        if let Some(err) = v.get("error") {
            return Err(stream_error(err));
        }
        if let Some(u) = v.get("usage").and_then(parse_usage) {
            self.usage = Some(u);
        }
        let mut out = Vec::new();
        let Some(choice) = v.pointer("/choices/0") else {
            return Ok(out);
        };
        let delta = &choice["delta"];
        for key in ["reasoning_content", "reasoning"] {
            if let Some(t) = delta
                .get(key)
                .and_then(Value::as_str)
                .filter(|t| !t.is_empty())
            {
                out.push(ChatChunk::ThinkingDelta {
                    text: t.to_string(),
                });
                break;
            }
        }
        if let Some(t) = delta
            .get("content")
            .and_then(Value::as_str)
            .filter(|t| !t.is_empty())
        {
            out.push(ChatChunk::TextDelta {
                text: t.to_string(),
            });
        }
        if let Some(calls) = delta.get("tool_calls").and_then(Value::as_array) {
            for (pos, c) in calls.iter().enumerate() {
                self.saw_tool = true;
                out.push(ChatChunk::ToolCallDelta {
                    index: c["index"].as_u64().map(|n| n as u32).unwrap_or(pos as u32),
                    id: c["id"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .map(str::to_string),
                    name: c
                        .pointer("/function/name")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string),
                    arguments_delta: c
                        .pointer("/function/arguments")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string(),
                });
            }
        }
        if let Some(r) = choice["finish_reason"].as_str() {
            self.finish = Some(FinishReason::from_provider(r));
        }
        Ok(out)
    }

    fn is_done(&self) -> bool {
        self.done
    }

    fn eof_ok(&self) -> bool {
        self.done || self.finish.is_some()
    }

    fn flush(&mut self) -> Vec<ChatChunk> {
        let mut out = Vec::new();
        if let Some(usage) = self.usage.take() {
            out.push(ChatChunk::Usage { usage });
        }
        let mut reason = self.finish.take().unwrap_or(FinishReason::Stop);
        if self.saw_tool && reason == FinishReason::Stop {
            reason = FinishReason::ToolCalls;
        }
        out.push(ChatChunk::Finish { reason });
        out
    }
}

#[async_trait]
impl Provider for OpenAiCompat {
    fn id(&self) -> &str {
        &self.id
    }

    fn kind(&self) -> SourceKind {
        self.kind
    }

    async fn list_models(&self) -> Result<Vec<ModelInfo>, ProviderError> {
        self.ensure_key()?;
        let resp = self
            .client
            .get(self.url("models"))
            .send()
            .await
            .map_err(http::map_reqwest)?;
        let v: Value = http::check(resp)
            .await?
            .json()
            .await
            .map_err(http::map_reqwest)?;
        let mut models: Vec<ModelInfo> = v["data"]
            .as_array()
            .map(|a| a.as_slice())
            .unwrap_or_default()
            .iter()
            .filter_map(|m| m["id"].as_str())
            .filter(|id| !(self.quirks.filter_non_chat && capabilities::is_non_chat(id)))
            .map(|id| ModelInfo::new(id).with_capabilities(capabilities::guess(id)))
            .collect();
        models.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(models)
    }

    async fn chat(&self, req: ChatRequest) -> Result<ChatResponse, ProviderError> {
        let body = build_body(&req, false, self.quirks);
        let v: Value = self
            .post("chat/completions", &body)
            .await?
            .json()
            .await
            .map_err(http::map_reqwest)?;
        parse_response(&v)
    }

    async fn chat_stream(&self, req: ChatRequest) -> Result<ChatStream, ProviderError> {
        let body = build_body(&req, true, self.quirks);
        let resp = match self.post("chat/completions", &body).await {
            Ok(r) => r,
            // Certains serveurs refusent `stream_options` : un nouvel essai sans.
            Err(ProviderError::BadRequest(_)) if self.quirks.include_usage_in_stream => {
                let quirks = Quirks {
                    include_usage_in_stream: false,
                    ..self.quirks
                };
                self.post("chat/completions", &build_body(&req, true, quirks))
                    .await?
            }
            Err(e) => return Err(e),
        };
        // Serveur qui ignore `stream: true` et répond en JSON complet : on
        // rejoue la réponse sous forme de chunks pour un affichage uniforme.
        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|v| v.to_ascii_lowercase())
            .unwrap_or_default();
        if content_type.contains("application/json") && !content_type.contains("event-stream") {
            let v: Value = resp.json().await.map_err(http::map_reqwest)?;
            let parsed = parse_response(&v)?;
            return Ok(chunks_stream(response_chunks(parsed)));
        }
        Ok(drive(
            sse_events(lines(resp.bytes_stream())),
            Decoder::default(),
        ))
    }

    async fn embeddings(
        &self,
        req: EmbeddingsRequest,
    ) -> Result<EmbeddingsResponse, ProviderError> {
        let body = json!({"model": req.model, "input": req.input});
        let v: Value = self
            .post("embeddings", &body)
            .await?
            .json()
            .await
            .map_err(http::map_reqwest)?;
        let mut items: Vec<(u64, Vec<f32>)> = v["data"]
            .as_array()
            .map(|a| a.as_slice())
            .unwrap_or_default()
            .iter()
            .map(|d| {
                let emb = d["embedding"]
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .filter_map(Value::as_f64)
                            .map(|f| f as f32)
                            .collect()
                    })
                    .unwrap_or_default();
                (d["index"].as_u64().unwrap_or(0), emb)
            })
            .collect();
        items.sort_by_key(|(i, _)| *i);
        Ok(EmbeddingsResponse {
            embeddings: items.into_iter().map(|(_, e)| e).collect(),
            usage: v.get("usage").map(|u| Usage {
                input_tokens: as_u32(&u["prompt_tokens"]),
                output_tokens: 0,
                cached_tokens: None,
            }),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use confluo_core::ToolDef;

    #[test]
    fn translation_to_wire() {
        let req = ChatRequest {
            model: "gpt-4o".into(),
            system: Some("sois bref".into()),
            messages: vec![
                Message::new(
                    Role::User,
                    vec![
                        ContentBlock::text("décris"),
                        ContentBlock::Image {
                            source: ImageSource::Base64 {
                                media_type: "image/png".into(),
                                data: "AAA".into(),
                            },
                        },
                    ],
                ),
                Message::new(
                    Role::Assistant,
                    vec![ContentBlock::ToolUse {
                        id: "c1".into(),
                        name: "f".into(),
                        input: json!({"a": 1}),
                    }],
                ),
                Message::new(
                    Role::Tool,
                    vec![ContentBlock::ToolResult {
                        tool_use_id: "c1".into(),
                        content: "ok".into(),
                        is_error: false,
                    }],
                ),
            ],
            tools: vec![ToolDef {
                name: "f".into(),
                description: "d".into(),
                parameters: json!({"type": "object"}),
            }],
            ..Default::default()
        };
        let mut req = req;
        req.params.max_tokens = Some(10);
        let body = build_body(&req, true, Quirks::OPENAI);
        let msgs = body["messages"].as_array().expect("messages");
        assert_eq!(msgs[0], json!({"role": "system", "content": "sois bref"}));
        assert_eq!(
            msgs[1]["content"][1]["image_url"]["url"],
            "data:image/png;base64,AAA"
        );
        assert_eq!(msgs[2]["content"], Value::Null);
        assert_eq!(
            msgs[2]["tool_calls"][0]["function"]["arguments"],
            r#"{"a":1}"#
        );
        assert_eq!(
            msgs[3],
            json!({"role": "tool", "tool_call_id": "c1", "content": "ok"})
        );
        assert_eq!(body["max_completion_tokens"], 10);
        assert_eq!(body["stream_options"]["include_usage"], true);
        assert_eq!(body["tools"][0]["function"]["name"], "f");
        let compat = build_body(&req, false, Quirks::COMPATIBLE);
        assert_eq!(compat["max_tokens"], 10);
        assert!(compat.get("stream").is_none());
    }

    #[test]
    fn non_stream_parsing() {
        let v = json!({
            "choices": [{"message": {"content": null, "reasoning_content": "hmm",
                "tool_calls": [{"id": "x", "function": {"name": "f", "arguments": "{\"q\":1}"}}]},
                "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 3, "completion_tokens": 4, "prompt_tokens_details": {"cached_tokens": 1}}
        });
        let r = parse_response(&v).expect("ok");
        assert_eq!(r.finish_reason, FinishReason::ToolCalls);
        assert_eq!(
            r.usage,
            Some(Usage {
                input_tokens: 3,
                output_tokens: 4,
                cached_tokens: Some(1)
            })
        );
        assert!(
            matches!(&r.message.content[0], ContentBlock::Thinking { text, .. } if text == "hmm")
        );
        assert!(
            matches!(&r.message.content[1], ContentBlock::ToolUse { input, .. } if input["q"] == 1)
        );
    }
}
