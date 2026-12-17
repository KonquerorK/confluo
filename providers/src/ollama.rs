//! Adapter Ollama, API native (`/api/chat` en NDJSON, `/api/tags`, `/api/embed`).
//! Ollama expose aussi `/v1`, mais l'API native donne `thinking`, les compteurs
//! de tokens et les erreurs les plus précises.

use std::collections::{BTreeMap, HashMap};

use async_trait::async_trait;
use confluo_core::{
    ChatChunk, ChatRequest, ChatResponse, ChatStream, ContentBlock, EmbeddingsRequest,
    EmbeddingsResponse, FinishReason, ImageSource, Message, ModelInfo, Provider, ProviderError,
    Role, Secret, SourceKind, Usage,
};
use futures::StreamExt;
use reqwest::header::AUTHORIZATION;
use serde_json::{Map, Value, json};

use crate::capabilities;
use crate::http;
use crate::stream::{ChunkDecoder, drive, lines};

pub struct Ollama {
    id: String,
    base_url: String,
    client: reqwest::Client,
}

impl Ollama {
    pub fn new(
        id: impl Into<String>,
        base_url: impl Into<String>,
        api_key: Option<Secret>,
        extra_headers: &BTreeMap<String, String>,
    ) -> Result<Self, ProviderError> {
        let mut headers = http::header_map(extra_headers)?;
        if let Some(k) = api_key.filter(|k| !k.is_empty()) {
            headers.insert(
                AUTHORIZATION,
                http::sensitive(&format!("Bearer {}", k.expose()))?,
            );
        }
        Ok(Self {
            id: id.into(),
            base_url: base_url.into(),
            client: http::client(headers)?,
        })
    }

    fn url(&self, path: &str) -> String {
        http::join(&self.base_url, path)
    }

    async fn post(&self, path: &str, body: &Value) -> Result<reqwest::Response, ProviderError> {
        let resp = self
            .client
            .post(self.url(path))
            .json(body)
            .send()
            .await
            .map_err(http::map_reqwest)?;
        http::check(resp).await
    }
}

// ---------- Traduction interne → wire ----------

pub fn build_body(req: &ChatRequest, stream: bool) -> Value {
    let mut messages = Vec::new();
    if let Some(s) = req.system.as_ref().filter(|s| !s.trim().is_empty()) {
        messages.push(json!({"role": "system", "content": s}));
    }
    // Ollama attend le nom de l'outil dans les messages `tool` : on le retrouve
    // à partir de l'id de l'appel.
    let mut tool_names: HashMap<&str, &str> = HashMap::new();
    for m in &req.messages {
        match m.role {
            Role::System => messages.push(json!({"role": "system", "content": m.text_content()})),
            Role::Assistant => {
                let calls: Vec<Value> = m
                    .content
                    .iter()
                    .filter_map(|b| match b {
                        ContentBlock::ToolUse { id, name, input } => {
                            tool_names.insert(id.as_str(), name.as_str());
                            Some(json!({"function": {"name": name, "arguments": input}}))
                        }
                        _ => None,
                    })
                    .collect();
                let mut obj = Map::new();
                obj.insert("role".into(), "assistant".into());
                obj.insert("content".into(), m.text_content().into());
                if !calls.is_empty() {
                    obj.insert("tool_calls".into(), Value::Array(calls));
                }
                messages.push(Value::Object(obj));
            }
            Role::User | Role::Tool => {
                for b in &m.content {
                    if let ContentBlock::ToolResult {
                        tool_use_id,
                        content,
                        ..
                    } = b
                    {
                        let mut obj = json!({"role": "tool", "content": content});
                        if let Some(name) = tool_names.get(tool_use_id.as_str()) {
                            obj["tool_name"] = json!(name);
                        }
                        messages.push(obj);
                    }
                }
                let text = m.text_content();
                let images: Vec<&str> = m
                    .content
                    .iter()
                    .filter_map(|b| match b {
                        ContentBlock::Image {
                            source: ImageSource::Base64 { data, .. },
                        } => Some(data.as_str()),
                        ContentBlock::Image {
                            source: ImageSource::Url { .. },
                        } => {
                            tracing::warn!(
                                "Ollama n'accepte pas les images par URL : image ignorée"
                            );
                            None
                        }
                        _ => None,
                    })
                    .collect();
                if !text.is_empty() || !images.is_empty() {
                    let mut obj = json!({"role": "user", "content": text});
                    if !images.is_empty() {
                        obj["images"] = json!(images);
                    }
                    messages.push(obj);
                }
            }
        }
    }

    let mut body = Map::new();
    body.insert("model".into(), req.model.clone().into());
    body.insert("messages".into(), Value::Array(messages));
    body.insert("stream".into(), Value::Bool(stream));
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
    let mut options = Map::new();
    if let Some(v) = p.temperature {
        options.insert("temperature".into(), json!(v));
    }
    if let Some(v) = p.top_p {
        options.insert("top_p".into(), json!(v));
    }
    if let Some(v) = p.top_k {
        options.insert("top_k".into(), json!(v));
    }
    if let Some(v) = p.max_tokens {
        options.insert("num_predict".into(), json!(v));
    }
    if !p.stop.is_empty() {
        options.insert("stop".into(), json!(p.stop));
    }
    if let Some(v) = p.seed {
        options.insert("seed".into(), json!(v));
    }
    if !options.is_empty() {
        body.insert("options".into(), Value::Object(options));
    }
    // response_format OpenAI → `format` Ollama ("json" ou schéma JSON).
    if let Some(rf) = &req.response_format {
        match rf["type"].as_str() {
            Some("json_object") => {
                body.insert("format".into(), "json".into());
            }
            Some("json_schema") => {
                if let Some(schema) = rf.pointer("/json_schema/schema") {
                    body.insert("format".into(), schema.clone());
                }
            }
            _ => {}
        }
    }
    // `think` : niveau texte pour gpt-oss, booléen pour les autres modèles à réflexion.
    if let Some(e) = req.reasoning {
        let think = if req.model.to_ascii_lowercase().contains("gpt-oss") {
            Value::from(e.three_level())
        } else {
            Value::Bool(true)
        };
        body.insert("think".into(), think);
    }
    Value::Object(body)
}

// ---------- Traduction wire → interne ----------

fn as_u32(v: &Value) -> Option<u32> {
    v.as_u64().map(|n| n.min(u32::MAX as u64) as u32)
}

fn usage_of(v: &Value) -> Option<Usage> {
    if v.get("prompt_eval_count").is_none() && v.get("eval_count").is_none() {
        return None;
    }
    Some(Usage {
        input_tokens: as_u32(&v["prompt_eval_count"]).unwrap_or(0),
        output_tokens: as_u32(&v["eval_count"]).unwrap_or(0),
        cached_tokens: None,
    })
}

fn error_of(msg: &str) -> ProviderError {
    let lower = msg.to_ascii_lowercase();
    if lower.contains("not found") {
        ProviderError::ModelNotFound(msg.to_string())
    } else if lower.contains("context") && lower.contains("exceed") {
        ProviderError::ContextTooLong
    } else {
        ProviderError::upstream(500, msg)
    }
}

pub fn parse_response(v: &Value) -> Result<ChatResponse, ProviderError> {
    if let Some(e) = v["error"].as_str() {
        return Err(error_of(e));
    }
    let msg = &v["message"];
    let mut content = Vec::new();
    if let Some(t) = msg["thinking"].as_str().filter(|t| !t.is_empty()) {
        content.push(ContentBlock::Thinking {
            text: t.to_string(),
            signature: None,
        });
    }
    if let Some(t) = msg["content"].as_str().filter(|t| !t.is_empty()) {
        content.push(ContentBlock::text(t));
    }
    let calls = msg["tool_calls"]
        .as_array()
        .map(|a| a.as_slice())
        .unwrap_or_default();
    for (i, c) in calls.iter().enumerate() {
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
            input: c
                .pointer("/function/arguments")
                .cloned()
                .unwrap_or_else(|| json!({})),
        });
    }
    let mut finish = v["done_reason"]
        .as_str()
        .map(FinishReason::from_provider)
        .unwrap_or(FinishReason::Stop);
    if !calls.is_empty() && finish == FinishReason::Stop {
        finish = FinishReason::ToolCalls;
    }
    Ok(ChatResponse {
        message: Message::new(Role::Assistant, content),
        usage: usage_of(v),
        finish_reason: finish,
    })
}

/// Décodeur NDJSON Ollama : une ligne JSON par chunk, la dernière a `done: true`.
#[derive(Default)]
pub struct Decoder {
    done: bool,
    finish: Option<FinishReason>,
    usage: Option<Usage>,
    next_tool: u32,
}

impl ChunkDecoder for Decoder {
    type Input = String;

    fn decode(&mut self, line: String) -> Result<Vec<ChatChunk>, ProviderError> {
        let line = line.trim();
        if line.is_empty() {
            return Ok(Vec::new());
        }
        let v: Value = serde_json::from_str(line)
            .map_err(|e| ProviderError::Decode(format!("ligne NDJSON invalide : {e}")))?;
        if let Some(e) = v["error"].as_str() {
            return Err(error_of(e));
        }
        let mut out = Vec::new();
        let msg = &v["message"];
        if let Some(t) = msg["thinking"].as_str().filter(|t| !t.is_empty()) {
            out.push(ChatChunk::ThinkingDelta {
                text: t.to_string(),
            });
        }
        if let Some(t) = msg["content"].as_str().filter(|t| !t.is_empty()) {
            out.push(ChatChunk::TextDelta {
                text: t.to_string(),
            });
        }
        for c in msg["tool_calls"]
            .as_array()
            .map(|a| a.as_slice())
            .unwrap_or_default()
        {
            let index = self.next_tool;
            self.next_tool += 1;
            let args = c
                .pointer("/function/arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            out.push(ChatChunk::ToolCallDelta {
                index,
                id: Some(
                    c["id"]
                        .as_str()
                        .map(str::to_string)
                        .unwrap_or_else(|| format!("call_{index}")),
                ),
                name: c
                    .pointer("/function/name")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                arguments_delta: args.to_string(),
            });
        }
        if v["done"].as_bool() == Some(true) {
            self.done = true;
            self.usage = usage_of(&v);
            self.finish = v["done_reason"].as_str().map(FinishReason::from_provider);
        }
        Ok(out)
    }

    fn is_done(&self) -> bool {
        self.done
    }

    fn flush(&mut self) -> Vec<ChatChunk> {
        let mut out = Vec::new();
        if let Some(usage) = self.usage.take() {
            out.push(ChatChunk::Usage { usage });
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
impl Provider for Ollama {
    fn id(&self) -> &str {
        &self.id
    }

    fn kind(&self) -> SourceKind {
        SourceKind::LocalServer
    }

    async fn list_models(&self) -> Result<Vec<ModelInfo>, ProviderError> {
        let resp = self
            .client
            .get(self.url("api/tags"))
            .send()
            .await
            .map_err(http::map_reqwest)?;
        let v: Value = http::check(resp)
            .await?
            .json()
            .await
            .map_err(http::map_reqwest)?;
        let mut models: Vec<ModelInfo> = v["models"]
            .as_array()
            .map(|a| a.as_slice())
            .unwrap_or_default()
            .iter()
            .filter_map(|m| m["name"].as_str().or_else(|| m["model"].as_str()))
            .map(|name| ModelInfo::new(name).with_capabilities(capabilities::guess(name)))
            .collect();
        models.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(models)
    }

    async fn chat(&self, req: ChatRequest) -> Result<ChatResponse, ProviderError> {
        let v: Value = self
            .post("api/chat", &build_body(&req, false))
            .await?
            .json()
            .await
            .map_err(http::map_reqwest)?;
        parse_response(&v)
    }

    async fn chat_stream(&self, req: ChatRequest) -> Result<ChatStream, ProviderError> {
        let resp = self.post("api/chat", &build_body(&req, true)).await?;
        Ok(drive(
            lines(resp.bytes_stream()).boxed(),
            Decoder::default(),
        ))
    }

    async fn embeddings(
        &self,
        req: EmbeddingsRequest,
    ) -> Result<EmbeddingsResponse, ProviderError> {
        let body = json!({"model": req.model, "input": req.input});
        let v: Value = self
            .post("api/embed", &body)
            .await?
            .json()
            .await
            .map_err(http::map_reqwest)?;
        if let Some(e) = v["error"].as_str() {
            return Err(error_of(e));
        }
        let embeddings = v["embeddings"]
            .as_array()
            .map(|a| a.as_slice())
            .unwrap_or_default()
            .iter()
            .map(|e| {
                e.as_array()
                    .map(|a| {
                        a.iter()
                            .filter_map(Value::as_f64)
                            .map(|f| f as f32)
                            .collect()
                    })
                    .unwrap_or_default()
            })
            .collect();
        Ok(EmbeddingsResponse {
            embeddings,
            usage: as_u32(&v["prompt_eval_count"]).map(|n| Usage {
                input_tokens: n,
                output_tokens: 0,
                cached_tokens: None,
            }),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn translation_to_wire() {
        let mut req = ChatRequest {
            model: "llama3.1".into(),
            messages: vec![
                Message::new(
                    Role::User,
                    vec![
                        ContentBlock::text("vois"),
                        ContentBlock::Image {
                            source: ImageSource::Base64 {
                                media_type: "image/png".into(),
                                data: "QQ==".into(),
                            },
                        },
                    ],
                ),
                Message::new(
                    Role::Assistant,
                    vec![ContentBlock::ToolUse {
                        id: "c0".into(),
                        name: "meteo".into(),
                        input: json!({"v": "Paris"}),
                    }],
                ),
                Message::new(
                    Role::Tool,
                    vec![ContentBlock::ToolResult {
                        tool_use_id: "c0".into(),
                        content: "12°C".into(),
                        is_error: false,
                    }],
                ),
            ],
            response_format: Some(json!({"type": "json_object"})),
            ..Default::default()
        };
        req.params.max_tokens = Some(64);
        let body = build_body(&req, true);
        assert_eq!(body["messages"][0]["images"][0], "QQ==");
        assert_eq!(
            body["messages"][1]["tool_calls"][0]["function"]["arguments"]["v"],
            "Paris"
        );
        assert_eq!(body["messages"][2]["tool_name"], "meteo");
        assert_eq!(body["options"]["num_predict"], 64);
        assert_eq!(body["format"], "json");
    }
}
