//! Test de contrat commun : les mêmes scénarios sont joués contre chaque
//! adapter (serveur simulé wiremock) et doivent produire les mêmes `ChatChunk`.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use confluo_core::tool_accumulator::ToolCallAccumulator;
use confluo_core::{
    ChatChunk, ChatRequest, ContentBlock, FinishReason, Message, Provider, ProviderError, Secret,
    Usage,
};
use confluo_providers::{ProviderConfig, ProviderKind, build_provider};
use futures::StreamExt;
use serde_json::json;
use wiremock::matchers::{body_partial_json, header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

#[derive(Clone, Copy, Debug)]
enum Kind {
    OpenAi,
    Anthropic,
    Ollama,
}

const ALL: [Kind; 3] = [Kind::OpenAi, Kind::Anthropic, Kind::Ollama];

impl Kind {
    fn chat_path(self) -> &'static str {
        match self {
            Kind::OpenAi => "/chat/completions",
            Kind::Anthropic => "/v1/messages",
            Kind::Ollama => "/api/chat",
        }
    }

    fn provider(self, base: &str) -> Arc<dyn Provider> {
        let (kind, base_url) = match self {
            // OpenAI-compatible : base = racine du serveur simulé.
            Kind::OpenAi => (ProviderKind::OpenAiCompatible, base.to_string()),
            Kind::Anthropic => (ProviderKind::Anthropic, base.to_string()),
            Kind::Ollama => (ProviderKind::Ollama, base.to_string()),
        };
        let cfg = ProviderConfig {
            id: "test".into(),
            kind,
            display_name: "Test".into(),
            base_url: Some(base_url),
            headers: BTreeMap::new(),
            enabled: true,
            local: false,
            models: Vec::new(),
        };
        build_provider(&cfg, Some(Secret::new("test-key-0123456789"))).expect("build")
    }

    fn content_type(self) -> &'static str {
        match self {
            Kind::Ollama => "application/x-ndjson",
            _ => "text/event-stream",
        }
    }

    /// Flux : « Bon » + « jour », usage 5/2, fin normale.
    fn text_stream(self, complete: bool) -> String {
        match self {
            Kind::OpenAi => {
                let mut s = String::new();
                s += "data: {\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"\"}}]}\n\n";
                s += "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Bon\"}}]}\n\n";
                s += "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"jour\"}}]}\n\n";
                if complete {
                    s += "data: {\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n";
                    s += "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":2}}\n\n";
                    s += "data: [DONE]\n\n";
                }
                s
            }
            Kind::Anthropic => {
                let mut s = String::new();
                s += "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":5,\"output_tokens\":1}}}\n\n";
                s += "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n";
                s += "event: ping\ndata: {\"type\":\"ping\"}\n\n";
                s += "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"Bon\"}}\n\n";
                s += "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"jour\"}}\n\n";
                if complete {
                    s += "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n";
                    s += "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":2}}\n\n";
                    s += "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n";
                }
                s
            }
            Kind::Ollama => {
                let mut s = String::new();
                s += "{\"message\":{\"role\":\"assistant\",\"content\":\"Bon\"},\"done\":false}\n";
                s += "{\"message\":{\"role\":\"assistant\",\"content\":\"jour\"},\"done\":false}\n";
                if complete {
                    s += "{\"message\":{\"role\":\"assistant\",\"content\":\"\"},\"done\":true,\"done_reason\":\"stop\",\"prompt_eval_count\":5,\"eval_count\":2}\n";
                }
                s
            }
        }
    }

    /// Flux sans usage.
    fn stream_without_usage(self) -> String {
        match self {
            Kind::OpenAi => "data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n".into(),
            Kind::Anthropic => "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"ok\"}}\n\nevent: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"}}\n\nevent: message_stop\ndata: {\"type\":\"message_stop\"}\n\n".into(),
            Kind::Ollama => "{\"message\":{\"content\":\"ok\"},\"done\":false}\n{\"message\":{\"content\":\"\"},\"done\":true,\"done_reason\":\"stop\"}\n".into(),
        }
    }

    /// Flux avec un appel d'outil `get_weather({"city":"Paris"})`, fragmenté
    /// quand le format le permet.
    fn tool_stream(self) -> String {
        match self {
            Kind::OpenAi => {
                let mut s = String::new();
                s += "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"type\":\"function\",\"function\":{\"name\":\"get_weather\",\"arguments\":\"\"}}]}}]}\n\n";
                s += "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"{\\\"city\\\":\"}}]}}]}\n\n";
                s += "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"\\\"Paris\\\"}\"}}]}}]}\n\n";
                s += "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\ndata: [DONE]\n\n";
                s
            }
            Kind::Anthropic => {
                let mut s = String::new();
                s += "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"tool_use\",\"id\":\"call_1\",\"name\":\"get_weather\",\"input\":{}}}\n\n";
                s += "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"city\\\":\"}}\n\n";
                s += "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"\\\"Paris\\\"}\"}}\n\n";
                s += "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"tool_use\"}}\n\nevent: message_stop\ndata: {\"type\":\"message_stop\"}\n\n";
                s
            }
            Kind::Ollama => "{\"message\":{\"content\":\"\",\"tool_calls\":[{\"id\":\"call_1\",\"function\":{\"name\":\"get_weather\",\"arguments\":{\"city\":\"Paris\"}}}]},\"done\":false}\n{\"message\":{\"content\":\"\"},\"done\":true,\"done_reason\":\"stop\"}\n".into(),
        }
    }

    fn non_stream(self) -> serde_json::Value {
        match self {
            Kind::OpenAi => {
                json!({"choices":[{"message":{"role":"assistant","content":"Bonjour"},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2}})
            }
            Kind::Anthropic => {
                json!({"type":"message","content":[{"type":"text","text":"Bonjour"}],"stop_reason":"end_turn","usage":{"input_tokens":5,"output_tokens":2}})
            }
            Kind::Ollama => {
                json!({"message":{"role":"assistant","content":"Bonjour"},"done":true,"done_reason":"stop","prompt_eval_count":5,"eval_count":2})
            }
        }
    }
}

#[test]
fn reasoning_effort_translated_per_provider() {
    use confluo_core::ReasoningEffort;
    let mut r = req();
    r.reasoning = Some(ReasoningEffort::Max);
    r.params.temperature = Some(0.3);

    let oa = confluo_providers::openai_compat::build_body(
        &r,
        false,
        confluo_providers::openai_compat::Quirks::OPENAI,
    );
    assert_eq!(oa["reasoning_effort"], "high");

    let an = confluo_providers::anthropic::build_body(&r, false);
    assert_eq!(an["thinking"]["type"], "enabled");
    assert_eq!(an["thinking"]["budget_tokens"], 32_768);
    assert!(an["max_tokens"].as_u64().unwrap_or_default() > 32_768);
    assert!(an.get("temperature").is_none());

    let ol = confluo_providers::ollama::build_body(&r, false);
    assert_eq!(ol["think"], true);
    r.model = "gpt-oss:20b".into();
    r.reasoning = Some(ReasoningEffort::Low);
    assert_eq!(
        confluo_providers::ollama::build_body(&r, false)["think"],
        "low"
    );

    r.reasoning = None;
    assert!(
        confluo_providers::ollama::build_body(&r, false)
            .get("think")
            .is_none()
    );
    assert!(
        confluo_providers::anthropic::build_body(&r, false)
            .get("thinking")
            .is_none()
    );
}

fn req() -> ChatRequest {
    ChatRequest {
        model: "m".into(),
        messages: vec![Message::user("salut")],
        ..Default::default()
    }
}

async fn serve(kind: Kind, template: ResponseTemplate) -> (MockServer, Arc<dyn Provider>) {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path(kind.chat_path()))
        .respond_with(template)
        .mount(&server)
        .await;
    let p = kind.provider(&server.uri());
    (server, p)
}

async fn stream_items(kind: Kind, body: String) -> Vec<Result<ChatChunk, ProviderError>> {
    let (_server, p) = serve(
        kind,
        ResponseTemplate::new(200).set_body_raw(body.into_bytes(), kind.content_type()),
    )
    .await;
    p.chat_stream(req()).await.expect("stream").collect().await
}

fn text_of(items: &[Result<ChatChunk, ProviderError>]) -> String {
    items
        .iter()
        .filter_map(|c| match c {
            Ok(ChatChunk::TextDelta { text }) => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

#[tokio::test]
async fn normal_stream() {
    for kind in ALL {
        let items = stream_items(kind, kind.text_stream(true)).await;
        assert_eq!(text_of(&items), "Bonjour", "{kind:?}");
        let n = items.len();
        assert_eq!(
            items[n - 2],
            Ok(ChatChunk::Usage {
                usage: Usage {
                    input_tokens: 5,
                    output_tokens: 2,
                    cached_tokens: None
                }
            }),
            "{kind:?}"
        );
        assert_eq!(
            items[n - 1],
            Ok(ChatChunk::Finish {
                reason: FinishReason::Stop
            }),
            "{kind:?}"
        );
    }
}

#[tokio::test]
async fn truncated_stream_ends_with_network_error() {
    for kind in ALL {
        let items = stream_items(kind, kind.text_stream(false)).await;
        assert_eq!(text_of(&items), "Bonjour", "{kind:?}");
        assert!(
            matches!(items.last(), Some(Err(ProviderError::Network(_)))),
            "{kind:?}: {items:?}"
        );
    }
}

#[tokio::test]
async fn missing_usage_is_fine() {
    for kind in ALL {
        let items = stream_items(kind, kind.stream_without_usage()).await;
        assert_eq!(
            items,
            vec![
                Ok(ChatChunk::TextDelta { text: "ok".into() }),
                Ok(ChatChunk::Finish {
                    reason: FinishReason::Stop
                })
            ],
            "{kind:?}"
        );
    }
}

#[tokio::test]
async fn fragmented_tool_call() {
    for kind in ALL {
        let items = stream_items(kind, kind.tool_stream()).await;
        let mut acc = ToolCallAccumulator::new();
        for c in items.iter().flatten() {
            acc.push(c);
        }
        assert_eq!(
            acc.finish(),
            vec![ContentBlock::ToolUse {
                id: "call_1".into(),
                name: "get_weather".into(),
                input: json!({"city": "Paris"})
            }],
            "{kind:?}"
        );
        assert_eq!(
            items.last(),
            Some(&Ok(ChatChunk::Finish {
                reason: FinishReason::ToolCalls
            })),
            "{kind:?}"
        );
    }
}

#[tokio::test]
async fn non_stream_response() {
    for kind in ALL {
        let (_s, p) = serve(
            kind,
            ResponseTemplate::new(200).set_body_json(kind.non_stream()),
        )
        .await;
        let r = p.chat(req()).await.expect("chat");
        assert_eq!(r.message.text_content(), "Bonjour", "{kind:?}");
        assert_eq!(r.finish_reason, FinishReason::Stop);
        assert_eq!(
            r.usage.map(|u| (u.input_tokens, u.output_tokens)),
            Some((5, 2))
        );
    }
}

#[tokio::test]
async fn http_401_is_auth() {
    for kind in ALL {
        let (_s, p) = serve(
            kind,
            ResponseTemplate::new(401).set_body_json(json!({"error": {"message": "invalid key"}})),
        )
        .await;
        let err = p.chat_stream(req()).await.err().expect("erreur");
        assert_eq!(err, ProviderError::Auth, "{kind:?}");
    }
}

#[tokio::test]
async fn http_429_honors_retry_after() {
    for kind in ALL {
        let (_s, p) = serve(
            kind,
            ResponseTemplate::new(429)
                .insert_header("retry-after", "7")
                .set_body_json(json!({"error": {"message": "slow down"}})),
        )
        .await;
        let err = p.chat(req()).await.expect_err("erreur");
        assert_eq!(
            err,
            ProviderError::RateLimited {
                retry_after: Some(Duration::from_secs(7))
            },
            "{kind:?}"
        );
        assert!(err.is_retryable());
    }
}

#[tokio::test]
async fn server_errors_are_retryable_and_redacted() {
    for kind in ALL {
        let (_s, p) = serve(
            kind,
            ResponseTemplate::new(503).set_body_string("boom sk-proj-AAAAAAAAAAAAAAAAAAAAAAAA"),
        )
        .await;
        let err = p.chat(req()).await.expect_err("erreur");
        assert!(err.is_retryable(), "{kind:?}");
        assert!(!err.to_string().contains("sk-proj-AAAA"), "{kind:?}: {err}");
    }
}

#[tokio::test]
async fn auth_headers_are_sent() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/v1/messages"))
        .and(header("x-api-key", "test-key-0123456789"))
        .and(header(
            "anthropic-version",
            confluo_providers::anthropic::API_VERSION,
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(Kind::Anthropic.non_stream()))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/chat/completions"))
        .and(header("authorization", "Bearer test-key-0123456789"))
        .respond_with(ResponseTemplate::new(200).set_body_json(Kind::OpenAi.non_stream()))
        .mount(&server)
        .await;
    for kind in [Kind::Anthropic, Kind::OpenAi] {
        let p = kind.provider(&server.uri());
        assert!(
            p.chat(req()).await.is_ok(),
            "{kind:?} : en-têtes d'auth absents"
        );
    }
}

#[tokio::test]
async fn ollama_error_in_stream_and_model_not_found() {
    let items = stream_items(
        Kind::Ollama,
        "{\"message\":{\"content\":\"a\"},\"done\":false}\n{\"error\":\"model 'x' not found\"}\n"
            .into(),
    )
    .await;
    assert!(
        matches!(items.last(), Some(Err(ProviderError::ModelNotFound(_)))),
        "{items:?}"
    );

    let (_s, p) = serve(
        Kind::Ollama,
        ResponseTemplate::new(404)
            .set_body_json(json!({"error": "model \"x\" not found, try pulling it first"})),
    )
    .await;
    let err = p.chat(req()).await.expect_err("erreur");
    assert!(matches!(err, ProviderError::ModelNotFound(m) if m.contains("pulling")));
}

#[tokio::test]
async fn list_models_per_adapter() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/models"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!({"data": [{"id": "gpt-4o"}, {"id": "deepseek-r1"}]})),
        )
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/v1/models"))
        .respond_with(ResponseTemplate::new(200).set_body_json(
            json!({"data": [{"id": "claude-sonnet-4-5", "display_name": "Claude Sonnet 4.5"}]}),
        ))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/tags"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(json!({"models": [{"name": "llama3.1:8b"}]})),
        )
        .mount(&server)
        .await;

    let m = Kind::OpenAi
        .provider(&server.uri())
        .list_models()
        .await
        .expect("openai");
    assert_eq!(
        m.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
        vec!["deepseek-r1", "gpt-4o"]
    );
    assert!(m[0].capabilities.reasoning);
    let m = Kind::Anthropic
        .provider(&server.uri())
        .list_models()
        .await
        .expect("anthropic");
    assert_eq!(m[0].display_name, "Claude Sonnet 4.5");
    assert!(m[0].capabilities.vision && m[0].capabilities.tools);
    let m = Kind::Ollama
        .provider(&server.uri())
        .list_models()
        .await
        .expect("ollama");
    assert_eq!(m[0].id, "llama3.1:8b");
    assert!(m[0].capabilities.tools);
}

#[tokio::test]
async fn openai_requires_key_and_filters_models() {
    let server = MockServer::start().await;
    // Base sans /v1 : le format OpenAI natif ajoute le préfixe /v1.
    Mock::given(method("GET"))
        .and(path("/v1/models"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"data": [{"id": "gpt-4.1"}, {"id": "text-embedding-3-small"}, {"id": "whisper-1"}]})))
        .mount(&server)
        .await;
    let mut cfg = ProviderConfig {
        id: "openai".into(),
        kind: ProviderKind::OpenAi,
        display_name: "OpenAI".into(),
        base_url: Some(server.uri()),
        headers: BTreeMap::new(),
        enabled: true,
        local: false,
        models: Vec::new(),
    };
    let p = build_provider(&cfg, None).expect("build");
    assert_eq!(p.list_models().await.err(), Some(ProviderError::Auth));
    let p = build_provider(&cfg, Some(Secret::new("sk-test-0000000000000000"))).expect("build");
    let ids: Vec<String> = p
        .list_models()
        .await
        .expect("models")
        .into_iter()
        .map(|m| m.id)
        .collect();
    assert_eq!(ids, vec!["gpt-4.1"]);
    cfg.headers.insert("bad header".into(), "x".into());
    assert!(build_provider(&cfg, None).is_err());
}

#[tokio::test]
async fn thinking_is_streamed() {
    let openai = "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"je réfléchis\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"42\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
    let anthropic = "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"je réfléchis\"}}\n\nevent: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"42\"}}\n\nevent: message_stop\ndata: {\"type\":\"message_stop\"}\n\n";
    let ollama = "{\"message\":{\"thinking\":\"je réfléchis\",\"content\":\"\"},\"done\":false}\n{\"message\":{\"content\":\"42\"},\"done\":true,\"done_reason\":\"stop\"}\n";
    for (kind, body) in [
        (Kind::OpenAi, openai),
        (Kind::Anthropic, anthropic),
        (Kind::Ollama, ollama),
    ] {
        let items = stream_items(kind, body.into()).await;
        assert_eq!(
            items[0],
            Ok(ChatChunk::ThinkingDelta {
                text: "je réfléchis".into()
            }),
            "{kind:?}"
        );
        assert_eq!(text_of(&items), "42", "{kind:?}");
    }
}

#[tokio::test]
async fn json_reply_to_stream_request_is_replayed_as_chunks() {
    // Serveur qui ignore `stream: true` et répond en JSON complet : la réponse
    // est rejouée en chunks (même rendu que les modèles locaux).
    for kind in [Kind::OpenAi, Kind::Anthropic] {
        let body = match kind {
            Kind::OpenAi => json!({
                "choices": [{"message": {"role": "assistant", "content": "Bonjour"}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 5, "completion_tokens": 2}
            })
            .to_string(),
            Kind::Anthropic => json!({
                "type": "message",
                "role": "assistant",
                "content": [{"type": "text", "text": "Bonjour"}],
                "stop_reason": "end_turn",
                "usage": {"input_tokens": 5, "output_tokens": 2}
            })
            .to_string(),
            Kind::Ollama => unreachable!(),
        };
        let (_server, p) = serve(
            kind,
            ResponseTemplate::new(200).set_body_raw(body.into_bytes(), "application/json"),
        )
        .await;
        let items: Vec<Result<ChatChunk, ProviderError>> =
            p.chat_stream(req()).await.expect("stream").collect().await;
        assert_eq!(text_of(&items), "Bonjour", "{kind:?}");
        assert!(
            matches!(items.last(), Some(Ok(ChatChunk::Finish { .. }))),
            "{kind:?}"
        );
    }
}

#[tokio::test]
async fn stream_options_rejected_is_retried_without() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/chat/completions"))
        .respond_with(ResponseTemplate::new(200).set_body_raw(
            Kind::OpenAi.text_stream(true).into_bytes(),
            "text/event-stream",
        ))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/chat/completions"))
        .and(body_partial_json(
            json!({"stream_options": {"include_usage": true}}),
        ))
        .respond_with(ResponseTemplate::new(400).set_body_json(json!({
            "error": {"message": "unknown field stream_options", "type": "invalid_request_error"}
        })))
        .mount(&server)
        .await;
    let p = Kind::OpenAi.provider(&server.uri());
    let items: Vec<Result<ChatChunk, ProviderError>> =
        p.chat_stream(req()).await.expect("stream").collect().await;
    assert_eq!(text_of(&items), "Bonjour");
}

#[tokio::test]
async fn anthropic_base_with_v1_does_not_double_path() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/v1/messages"))
        .respond_with(ResponseTemplate::new(200).set_body_raw(
            Kind::Anthropic.text_stream(true).into_bytes(),
            "text/event-stream",
        ))
        .mount(&server)
        .await;
    let cfg = ProviderConfig {
        id: "a".into(),
        kind: ProviderKind::Anthropic,
        display_name: "A".into(),
        base_url: Some(format!("{}/v1", server.uri())),
        headers: BTreeMap::new(),
        enabled: true,
        local: false,
        models: Vec::new(),
    };
    let p = build_provider(&cfg, Some(Secret::new("test-key-0123456789"))).expect("build");
    let items: Vec<Result<ChatChunk, ProviderError>> =
        p.chat_stream(req()).await.expect("stream").collect().await;
    assert_eq!(text_of(&items), "Bonjour");
}
