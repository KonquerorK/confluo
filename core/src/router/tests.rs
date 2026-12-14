use std::collections::VecDeque;
use std::sync::Mutex;
use std::sync::atomic::AtomicUsize;

use async_trait::async_trait;

use super::*;
use crate::chunk::{ChatChunk, FinishReason};
use crate::message::Message;

#[derive(Clone)]
enum Step {
    Fail(ProviderError),
    Stream(Vec<Result<ChatChunk, ProviderError>>),
}

struct Fake {
    id: String,
    kind: SourceKind,
    models: Vec<String>,
    script: Mutex<VecDeque<Step>>,
    calls: AtomicUsize,
}

impl Fake {
    fn new(id: &str, kind: SourceKind, models: &[&str], script: Vec<Step>) -> Arc<Self> {
        Arc::new(Self {
            id: id.into(),
            kind,
            models: models.iter().map(|s| s.to_string()).collect(),
            script: Mutex::new(script.into()),
            calls: AtomicUsize::new(0),
        })
    }
    fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }
    fn next(&self) -> Step {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.script
            .lock()
            .expect("lock")
            .pop_front()
            .unwrap_or_else(|| Step::Stream(vec![Ok(text(&self.id))]))
    }
}

fn text(t: &str) -> ChatChunk {
    ChatChunk::TextDelta { text: t.into() }
}

#[async_trait]
impl Provider for Fake {
    fn id(&self) -> &str {
        &self.id
    }
    fn kind(&self) -> SourceKind {
        self.kind
    }
    async fn list_models(&self) -> Result<Vec<ModelInfo>, ProviderError> {
        Ok(self.models.iter().map(ModelInfo::new).collect())
    }
    async fn chat(&self, _req: ChatRequest) -> Result<ChatResponse, ProviderError> {
        match self.next() {
            Step::Fail(e) => Err(e),
            Step::Stream(_) => Ok(ChatResponse {
                message: Message::assistant(self.id.clone()),
                usage: None,
                finish_reason: FinishReason::Stop,
            }),
        }
    }
    async fn chat_stream(&self, req: ChatRequest) -> Result<ChatStream, ProviderError> {
        assert!(
            !req.model.contains('/') || self.id == "hf",
            "préfixe source non retiré"
        );
        match self.next() {
            Step::Fail(e) => Err(e),
            Step::Stream(items) => Ok(Box::pin(futures::stream::iter(items))),
        }
    }
}

fn req(model: &str) -> ChatRequest {
    ChatRequest {
        model: model.into(),
        messages: vec![Message::user("salut")],
        ..Default::default()
    }
}

async fn collect(s: ChatStream) -> Vec<Result<ChatChunk, ProviderError>> {
    s.collect().await
}

fn fast_policy() -> RetryPolicy {
    RetryPolicy {
        max_retries: 2,
        base_delay: Duration::from_millis(10),
        max_delay: Duration::from_millis(100),
    }
}

#[tokio::test]
async fn resolves_source_model_and_strips_prefix() {
    let router = Router::new(fast_policy());
    let a = Fake::new("openai", SourceKind::Cloud, &["gpt-4o"], vec![]);
    router.register(a.clone());
    let (r, s) = router.chat_stream(req("openai/gpt-4o")).await.expect("ok");
    assert_eq!(r, ModelRef::new("openai", "gpt-4o"));
    assert_eq!(collect(s).await, vec![Ok(text("openai"))]);
}

#[tokio::test]
async fn unknown_model_is_model_not_found() {
    let router = Router::new(fast_policy());
    router.register(Fake::new("openai", SourceKind::Cloud, &[], vec![]));
    let err = router.chat_stream(req("nope/x")).await.err().expect("err");
    assert!(matches!(err, ProviderError::ModelNotFound(_)));
    let err = router
        .chat_stream(req("bare-model"))
        .await
        .err()
        .expect("err");
    assert!(matches!(err, ProviderError::ModelNotFound(_)));
}

#[tokio::test]
async fn bare_name_is_searched_in_local_sources() {
    let router = Router::new(fast_policy());
    router.register(Fake::new(
        "openai",
        SourceKind::Cloud,
        &["llama3.1"],
        vec![],
    ));
    router.register(Fake::new(
        "ollama",
        SourceKind::LocalServer,
        &["llama3.1"],
        vec![],
    ));
    let (r, _) = router.chat_stream(req("llama3.1")).await.expect("ok");
    assert_eq!(r, ModelRef::new("ollama", "llama3.1"));
}

#[tokio::test(start_paused = true)]
async fn retries_transient_errors_then_succeeds() {
    let router = Router::new(fast_policy());
    let a = Fake::new(
        "openai",
        SourceKind::Cloud,
        &["m"],
        vec![
            Step::Fail(ProviderError::Network("reset".into())),
            Step::Fail(ProviderError::RateLimited {
                retry_after: Some(Duration::from_millis(50)),
            }),
        ],
    );
    router.register(a.clone());
    let (_, s) = router.chat_stream(req("openai/m")).await.expect("ok");
    assert_eq!(collect(s).await, vec![Ok(text("openai"))]);
    assert_eq!(a.calls(), 3);
}

#[tokio::test(start_paused = true)]
async fn never_retries_auth_or_bad_request() {
    let router = Router::new(fast_policy());
    let a = Fake::new(
        "openai",
        SourceKind::Cloud,
        &["m"],
        vec![Step::Fail(ProviderError::BadRequest("x".into()))],
    );
    router.register(a.clone());
    let err = router
        .chat_stream(req("openai/m"))
        .await
        .err()
        .expect("err");
    assert!(matches!(err, ProviderError::BadRequest(_)));
    assert_eq!(a.calls(), 1);
}

#[tokio::test(start_paused = true)]
async fn alias_falls_back_before_first_chunk() {
    let router = Router::new(fast_policy());
    let a = Fake::new(
        "anthropic",
        SourceKind::Cloud,
        &["claude"],
        vec![Step::Fail(ProviderError::Auth)],
    );
    // Le flux de b échoue sur son PREMIER élément : encore avant le premier chunk.
    let b = Fake::new(
        "openai",
        SourceKind::Cloud,
        &["gpt"],
        vec![
            Step::Stream(vec![Err(ProviderError::Upstream {
                status: 503,
                body_redacted: String::new(),
            })]);
            3
        ]
        .into_iter()
        .collect(),
    );
    let c = Fake::new("ollama", SourceKind::LocalServer, &["llama"], vec![]);
    router.register(a.clone());
    router.register(b.clone());
    router.register(c.clone());
    router.set_alias(
        "smart",
        vec![
            ModelRef::new("anthropic", "claude"),
            ModelRef::new("openai", "gpt"),
            ModelRef::new("ollama", "llama"),
        ],
    );
    let (r, s) = router.chat_stream(req("smart")).await.expect("ok");
    assert_eq!(r.source, "ollama");
    assert_eq!(collect(s).await, vec![Ok(text("ollama"))]);
    assert_eq!(a.calls(), 1, "pas de retry sur Auth");
    assert_eq!(b.calls(), 3, "1 essai + 2 retries");
}

#[tokio::test(start_paused = true)]
async fn no_fallback_after_first_chunk() {
    let router = Router::new(fast_policy());
    let a = Fake::new(
        "openai",
        SourceKind::Cloud,
        &["gpt"],
        vec![Step::Stream(vec![
            Ok(text("début")),
            Err(ProviderError::Network("coupé".into())),
        ])],
    );
    let b = Fake::new("ollama", SourceKind::LocalServer, &["llama"], vec![]);
    router.register(a.clone());
    router.register(b.clone());
    router.set_alias(
        "fast",
        vec![
            ModelRef::new("openai", "gpt"),
            ModelRef::new("ollama", "llama"),
        ],
    );
    let (r, s) = router.chat_stream(req("fast")).await.expect("ok");
    assert_eq!(r.source, "openai");
    let items = collect(s).await;
    assert_eq!(items[0], Ok(text("début")));
    assert!(matches!(items[1], Err(ProviderError::Network(_))));
    assert_eq!(b.calls(), 0);
}

#[tokio::test]
async fn privacy_mode_blocks_cloud() {
    let router = Router::new(fast_policy());
    router.register(Fake::new("openai", SourceKind::Cloud, &["gpt"], vec![]));
    router.register(Fake::new(
        "ollama",
        SourceKind::LocalServer,
        &["llama"],
        vec![],
    ));
    router.set_alias(
        "smart",
        vec![
            ModelRef::new("openai", "gpt"),
            ModelRef::new("ollama", "llama"),
        ],
    );
    router.set_local_only(true);
    let err = router
        .chat_stream(req("openai/gpt"))
        .await
        .err()
        .expect("err");
    assert!(matches!(err, ProviderError::Unsupported(_)));
    let (r, _) = router.chat_stream(req("smart")).await.expect("ok");
    assert_eq!(r.source, "ollama");
    let models = router.list_models().await;
    assert!(models.iter().all(|m| m.kind.is_local()));
}

#[tokio::test]
async fn list_models_prefixes_sources() {
    let router = Router::new(fast_policy());
    router.register(Fake::new("openai", SourceKind::Cloud, &["gpt"], vec![]));
    router.register(Fake::new(
        "ollama",
        SourceKind::LocalServer,
        &["llama"],
        vec![],
    ));
    let mut ids: Vec<String> = router
        .list_models()
        .await
        .into_iter()
        .map(|m| m.reference.to_string())
        .collect();
    ids.sort();
    assert_eq!(ids, vec!["ollama/llama", "openai/gpt"]);
}

#[test]
fn backoff_is_bounded_and_honors_retry_after() {
    let p = fast_policy();
    let e = ProviderError::Network("x".into());
    for attempt in 0..10 {
        let d = p.delay(attempt, &e).expect("delay");
        assert!(d <= p.max_delay);
    }
    let ra = ProviderError::RateLimited {
        retry_after: Some(Duration::from_millis(70)),
    };
    assert_eq!(p.delay(0, &ra), Some(Duration::from_millis(70)));
    let huge = ProviderError::RateLimited {
        retry_after: Some(Duration::from_secs(3600)),
    };
    assert_eq!(p.delay(0, &huge), None);
}
