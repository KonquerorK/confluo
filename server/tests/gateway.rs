//! Tests d'intégration du gateway : vrai serveur (port 0), faux provider, client HTTP.

use std::net::{Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use confluo_core::router::{RetryPolicy, Router};
use confluo_core::{
    ChatChunk, ChatRequest, ChatResponse, ChatStream, FinishReason, Message, ModelInfo, ModelRef,
    Provider, ProviderError, Secret, SourceKind, Usage,
};
use confluo_server::{RequestLog, RequestSink, ServerConfig, ServerHandle, serve};
use serde_json::{Value, json};

struct Fake;

fn ok(c: ChatChunk) -> Result<ChatChunk, ProviderError> {
    Ok(c)
}

#[async_trait]
impl Provider for Fake {
    fn id(&self) -> &str {
        "fake"
    }
    fn kind(&self) -> SourceKind {
        SourceKind::Cloud
    }
    async fn list_models(&self) -> Result<Vec<ModelInfo>, ProviderError> {
        Ok(vec![ModelInfo::new("echo"), ModelInfo::new("tool")])
    }
    async fn chat(&self, req: ChatRequest) -> Result<ChatResponse, ProviderError> {
        match req.model.as_str() {
            "fail" => Err(ProviderError::Auth),
            _ => Ok(ChatResponse {
                message: Message::assistant(format!(
                    "écho: {}",
                    req.messages
                        .last()
                        .map(Message::text_content)
                        .unwrap_or_default()
                )),
                usage: Some(Usage {
                    input_tokens: 3,
                    output_tokens: 2,
                    cached_tokens: None,
                }),
                finish_reason: FinishReason::Stop,
            }),
        }
    }
    async fn chat_stream(&self, req: ChatRequest) -> Result<ChatStream, ProviderError> {
        let items = match req.model.as_str() {
            "fail" => return Err(ProviderError::Auth),
            "tool" => vec![
                ok(ChatChunk::ToolCallDelta {
                    index: 0,
                    id: Some("call_1".into()),
                    name: Some("meteo".into()),
                    arguments_delta: String::new(),
                }),
                ok(ChatChunk::ToolCallDelta {
                    index: 0,
                    id: None,
                    name: None,
                    arguments_delta: "{\"v\":\"Paris\"}".into(),
                }),
                ok(ChatChunk::Finish {
                    reason: FinishReason::ToolCalls,
                }),
            ],
            "mid" => vec![
                ok(ChatChunk::TextDelta {
                    text: "début".into(),
                }),
                Err(ProviderError::Network("coupé".into())),
            ],
            _ => vec![
                ok(ChatChunk::ThinkingDelta { text: "hmm".into() }),
                ok(ChatChunk::TextDelta { text: "Bon".into() }),
                ok(ChatChunk::TextDelta {
                    text: "jour".into(),
                }),
                ok(ChatChunk::Usage {
                    usage: Usage {
                        input_tokens: 5,
                        output_tokens: 2,
                        cached_tokens: None,
                    },
                }),
                ok(ChatChunk::Finish {
                    reason: FinishReason::Stop,
                }),
            ],
        };
        Ok(Box::pin(futures::stream::iter(items)))
    }
}

#[derive(Default)]
struct Sink(Mutex<Vec<RequestLog>>);
impl RequestSink for Sink {
    fn record(&self, log: RequestLog) {
        if let Ok(mut v) = self.0.lock() {
            v.push(log);
        }
    }
}

async fn start(token: Option<&str>, max_body: Option<usize>) -> (ServerHandle, Arc<Sink>) {
    let router = Arc::new(Router::new(RetryPolicy {
        max_retries: 0,
        ..Default::default()
    }));
    router.register(Arc::new(Fake));
    router.set_alias(
        "smart",
        vec![ModelRef::new("fake", "fail"), ModelRef::new("fake", "echo")],
    );
    let sink = Arc::new(Sink::default());
    let mut cfg = ServerConfig {
        bind: SocketAddr::from((Ipv4Addr::LOCALHOST, 0)),
        token: token.map(Secret::new),
        ..Default::default()
    };
    if let Some(m) = max_body {
        cfg.max_body_bytes = m;
    }
    let h = serve(cfg, router, sink.clone()).await.expect("serve");
    (h, sink)
}

fn body(model: &str, stream: bool) -> Value {
    json!({"model": model, "stream": stream, "stream_options": {"include_usage": true},
        "messages": [{"role": "user", "content": "salut"}]})
}

/// Corps SSE → liste des `data:`.
fn sse_data(text: &str) -> Vec<String> {
    text.lines()
        .filter_map(|l| l.strip_prefix("data: ").or_else(|| l.strip_prefix("data:")))
        .map(|s| s.trim().to_string())
        .collect()
}

async fn post(h: &ServerHandle, path: &str, v: &Value) -> reqwest::Response {
    reqwest::Client::new()
        .post(format!("http://{}{path}", h.addr()))
        .json(v)
        .send()
        .await
        .expect("send")
}

#[tokio::test]
async fn non_stream_completion() {
    let (h, sink) = start(None, None).await;
    let r = post(&h, "/v1/chat/completions", &body("fake/echo", false)).await;
    assert_eq!(r.status(), 200);
    let v: Value = r.json().await.expect("json");
    assert_eq!(v["object"], "chat.completion");
    assert_eq!(v["model"], "fake/echo");
    assert_eq!(v["choices"][0]["message"]["content"], "écho: salut");
    assert_eq!(v["usage"]["total_tokens"], 5);
    let logs = sink.0.lock().expect("lock").clone();
    assert_eq!(
        (logs[0].status.as_str(), logs[0].source.as_str()),
        ("ok", "fake")
    );
    h.shutdown().await;
}

#[tokio::test]
async fn streaming_completion_with_usage_and_done() {
    let (h, _) = start(None, None).await;
    let r = post(&h, "/v1/chat/completions", &body("fake/echo", true)).await;
    assert_eq!(r.status(), 200);
    assert!(
        r.headers()["content-type"]
            .to_str()
            .unwrap_or_default()
            .starts_with("text/event-stream")
    );
    let data = sse_data(&r.text().await.expect("text"));
    assert_eq!(data.last().map(String::as_str), Some("[DONE]"));
    let chunks: Vec<Value> = data
        .iter()
        .filter(|d| *d != "[DONE]")
        .map(|d| serde_json::from_str(d).expect("chunk"))
        .collect();
    assert_eq!(chunks[0]["choices"][0]["delta"]["role"], "assistant");
    assert_eq!(chunks[0]["choices"][0]["delta"]["reasoning_content"], "hmm");
    let text: String = chunks
        .iter()
        .filter_map(|c| c["choices"][0]["delta"]["content"].as_str())
        .collect();
    assert_eq!(text, "Bonjour");
    let finish: Vec<&str> = chunks
        .iter()
        .filter_map(|c| c["choices"][0]["finish_reason"].as_str())
        .collect();
    assert_eq!(finish, vec!["stop"]);
    let last = chunks.last().expect("usage chunk");
    assert_eq!(last["choices"], json!([]));
    assert_eq!(last["usage"]["prompt_tokens"], 5);
    h.shutdown().await;
}

#[tokio::test]
async fn streamed_tool_call() {
    let (h, _) = start(None, None).await;
    let data = sse_data(
        &post(&h, "/v1/chat/completions", &body("fake/tool", true))
            .await
            .text()
            .await
            .expect("text"),
    );
    let chunks: Vec<Value> = data
        .iter()
        .filter(|d| *d != "[DONE]")
        .map(|d| serde_json::from_str(d).expect("chunk"))
        .collect();
    let first = &chunks[0]["choices"][0]["delta"]["tool_calls"][0];
    assert_eq!(first["id"], "call_1");
    assert_eq!(first["type"], "function");
    assert_eq!(first["function"]["name"], "meteo");
    let args: String = chunks
        .iter()
        .filter_map(|c| c["choices"][0]["delta"]["tool_calls"][0]["function"]["arguments"].as_str())
        .collect();
    assert_eq!(args, "{\"v\":\"Paris\"}");
    assert!(
        chunks
            .iter()
            .any(|c| c["choices"][0]["finish_reason"] == "tool_calls")
    );
    h.shutdown().await;
}

#[tokio::test]
async fn alias_falls_back_and_models_list_includes_it() {
    let (h, _) = start(None, None).await;
    let v: Value = post(&h, "/v1/chat/completions", &body("smart", false))
        .await
        .json()
        .await
        .expect("json");
    assert_eq!(v["model"], "fake/echo", "fallback après Auth sur fake/fail");
    let m: Value = reqwest::get(format!("http://{}/v1/models", h.addr()))
        .await
        .expect("get")
        .json()
        .await
        .expect("json");
    let ids: Vec<&str> = m["data"]
        .as_array()
        .expect("data")
        .iter()
        .filter_map(|d| d["id"].as_str())
        .collect();
    assert_eq!(ids, vec!["fake/echo", "fake/tool", "smart"]);
    h.shutdown().await;
}

#[tokio::test]
async fn errors_use_openai_format() {
    let (h, _) = start(None, None).await;
    let r = post(&h, "/v1/chat/completions", &body("nope/x", false)).await;
    assert_eq!(r.status(), 404);
    let v: Value = r.json().await.expect("json");
    assert_eq!(v["error"]["code"], "model_not_found");
    assert_eq!(v["error"]["type"], "invalid_request_error");
    let r = post(&h, "/v1/chat/completions", &json!({"messages": []})).await;
    assert_eq!(r.status(), 400);
    // Erreur après le début du flux : événement d'erreur puis [DONE].
    let data = sse_data(
        &post(&h, "/v1/chat/completions", &body("fake/mid", true))
            .await
            .text()
            .await
            .expect("text"),
    );
    assert_eq!(data.last().map(String::as_str), Some("[DONE]"));
    let err: Value = serde_json::from_str(&data[data.len() - 2]).expect("error event");
    assert_eq!(err["error"]["code"], "network_error");
    h.shutdown().await;
}

#[tokio::test]
async fn token_auth() {
    let (h, _) = start(Some("tok-0123456789"), None).await;
    let url = format!("http://{}/v1/models", h.addr());
    let c = reqwest::Client::new();
    assert_eq!(c.get(&url).send().await.expect("send").status(), 401);
    assert_eq!(
        c.get(&url)
            .bearer_auth("wrong-token-xx")
            .send()
            .await
            .expect("send")
            .status(),
        401
    );
    assert_eq!(
        c.get(&url)
            .bearer_auth("tok-0123456789")
            .send()
            .await
            .expect("send")
            .status(),
        200
    );
    assert_eq!(
        c.get(format!("http://{}/health", h.addr()))
            .send()
            .await
            .expect("send")
            .status(),
        200
    );
    h.shutdown().await;
}

#[tokio::test]
async fn body_limit_and_insecure_bind() {
    let (h, _) = start(None, Some(1024)).await;
    let big =
        json!({"model": "fake/echo", "messages": [{"role": "user", "content": "x".repeat(4096)}]});
    assert_eq!(post(&h, "/v1/chat/completions", &big).await.status(), 413);
    h.shutdown().await;

    let router = Arc::new(Router::default());
    let cfg = ServerConfig {
        bind: SocketAddr::from((Ipv4Addr::UNSPECIFIED, 0)),
        ..Default::default()
    };
    let err = serve(cfg, router, Arc::new(confluo_server::NoopSink))
        .await
        .err()
        .expect("refus");
    assert!(matches!(err, confluo_server::ServerError::InsecureBind(_)));
}

#[tokio::test]
async fn port_in_use_is_reported() {
    let (h, _) = start(None, None).await;
    let cfg = ServerConfig {
        bind: h.addr(),
        ..Default::default()
    };
    let err = serve(
        cfg,
        Arc::new(Router::default()),
        Arc::new(confluo_server::NoopSink),
    )
    .await
    .err()
    .expect("occupé");
    assert!(
        matches!(err, confluo_server::ServerError::PortInUse(_)),
        "{err}"
    );
    h.shutdown().await;
}
