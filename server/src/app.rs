//! Routes axum et handlers de l'API OpenAI.

use std::collections::VecDeque;
use std::convert::Infallible;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::Json;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Request, State};
use axum::http::header::{AUTHORIZATION, CONTENT_TYPE, USER_AGENT};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use confluo_core::router::Router;
use confluo_core::secret::subtle_eq::ct_eq;
use confluo_core::{ChatChunk, ChatStream, EmbeddingsRequest, ProviderError, Secret, Usage};
use futures::StreamExt;
use serde_json::{Map, Value, json};
use tower_http::cors::{AllowOrigin, CorsLayer};

use crate::sink::{Recorder, RequestSink};
use crate::wire;

/// Intervalle des commentaires keep-alive SSE.
pub const KEEP_ALIVE: Duration = Duration::from_secs(15);

pub struct AppState {
    pub router: Arc<Router>,
    pub token: Option<Secret>,
    pub sink: Arc<dyn RequestSink>,
    pub log_prompts: bool,
}

/// Construit l'application axum. `cors_origins` vide = CORS fermé.
pub fn app(
    state: AppState,
    cors_origins: &[String],
    max_body_bytes: usize,
) -> Result<axum::Router, String> {
    let state = Arc::new(state);
    let mut app = axum::Router::new()
        .route("/", get(root))
        .route("/health", get(health))
        .route("/v1/models", get(models))
        .route("/v1/chat/completions", post(chat_completions))
        .route("/v1/embeddings", post(embeddings))
        .layer(middleware::from_fn_with_state(state.clone(), auth))
        .layer(DefaultBodyLimit::max(max_body_bytes))
        .with_state(state);
    if !cors_origins.is_empty() {
        let origins = cors_origins
            .iter()
            .map(|o| HeaderValue::from_str(o).map_err(|_| format!("origine CORS invalide : {o}")))
            .collect::<Result<Vec<_>, _>>()?;
        app = app.layer(
            CorsLayer::new()
                .allow_origin(AllowOrigin::list(origins))
                .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
                .allow_headers([AUTHORIZATION, CONTENT_TYPE]),
        );
    }
    Ok(app)
}

fn error_response(e: &ProviderError) -> Response {
    let status = StatusCode::from_u16(e.http_status()).unwrap_or(StatusCode::BAD_GATEWAY);
    (status, Json(wire::error_json(e))).into_response()
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn client_of(headers: &HeaderMap) -> Option<String> {
    headers
        .get(USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.chars().take(100).collect())
}

async fn auth(State(st): State<Arc<AppState>>, req: Request, next: Next) -> Response {
    if let Some(token) = &st.token {
        if req.uri().path() != "/health" {
            let ok = req
                .headers()
                .get(AUTHORIZATION)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.strip_prefix("Bearer "))
                .is_some_and(|t| ct_eq(t.trim().as_bytes(), token.expose().as_bytes()));
            if !ok {
                return (
                    StatusCode::UNAUTHORIZED,
                    Json(json!({"error": {
                        "message": "Token invalide ou absent : envoyez « Authorization: Bearer <token> » (Réglages → Serveur local).",
                        "type": "authentication_error", "code": "invalid_api_key", "param": null,
                    }})),
                )
                    .into_response();
            }
        }
    }
    next.run(req).await
}

async fn root() -> Json<Value> {
    Json(json!({"name": "Confluo", "version": env!("CARGO_PKG_VERSION"), "api": "/v1"}))
}

async fn health() -> Json<Value> {
    Json(json!({"status": "ok"}))
}

async fn models(State(st): State<Arc<AppState>>) -> Json<Value> {
    let mut data: Vec<Value> = st
        .router
        .list_models()
        .await
        .into_iter()
        .map(|m| json!({"id": m.reference.to_string(), "object": "model", "created": 0, "owned_by": m.reference.source}))
        .collect();
    let mut aliases: Vec<String> = st.router.aliases().into_keys().collect();
    aliases.sort();
    data.extend(
        aliases.into_iter().map(
            |a| json!({"id": a, "object": "model", "created": 0, "owned_by": "confluo-alias"}),
        ),
    );
    Json(json!({"object": "list", "data": data}))
}

fn parse_body(body: &Bytes) -> Result<Value, ProviderError> {
    serde_json::from_slice(body)
        .map_err(|e| ProviderError::BadRequest(format!("JSON invalide : {e}")))
}

async fn chat_completions(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let mut rec = Recorder::new(st.sink.clone(), client_of(&headers));
    let parsed = match parse_body(&body).and_then(|v| wire::parse_chat(&v)) {
        Ok(p) => p,
        Err(e) => {
            rec.model = "?".into();
            rec.finish("error", Some(&e.to_string()));
            return error_response(&e);
        }
    };
    rec.model = parsed.request.model.clone();
    if st.log_prompts {
        tracing::info!(target: "confluo::prompts", body = %confluo_core::redact::redact(&String::from_utf8_lossy(&body)));
    }
    let id = format!("chatcmpl-{}", uuid::Uuid::new_v4().simple());
    let created = unix_now();

    if !parsed.stream {
        return match st.router.chat(parsed.request).await {
            Ok((mref, resp)) => {
                rec.source = mref.source.clone();
                rec.model = mref.model.clone();
                rec.usage = resp.usage;
                rec.finish("ok", None);
                Json(wire::completion_json(&id, created, &mref, &resp)).into_response()
            }
            Err(e) => {
                rec.finish("error", Some(&e.to_string()));
                error_response(&e)
            }
        };
    }

    match st.router.chat_stream(parsed.request).await {
        Ok((mref, stream)) => {
            rec.source = mref.source.clone();
            rec.model = mref.model.clone();
            let events = sse_stream(
                stream,
                SseCtx {
                    id,
                    created,
                    model: mref.to_string(),
                    include_usage: parsed.include_usage,
                },
                rec,
            );
            Sse::new(events)
                .keep_alive(KeepAlive::new().interval(KEEP_ALIVE))
                .into_response()
        }
        Err(e) => {
            rec.finish("error", Some(&e.to_string()));
            error_response(&e)
        }
    }
}

struct SseCtx {
    id: String,
    created: u64,
    model: String,
    include_usage: bool,
}

fn data_event(v: &Value) -> Event {
    Event::default().data(v.to_string())
}

/// Traduit le flux interne en flux SSE OpenAI. Le recorder vit dans l'état du
/// flux : si le client se déconnecte, le flux (et la requête amont) est droppé
/// et la requête est journalisée `cancelled`.
fn sse_stream(
    inner: ChatStream,
    ctx: SseCtx,
    rec: Recorder,
) -> impl futures::Stream<Item = Result<Event, Infallible>> + Send + 'static {
    struct St {
        inner: ChatStream,
        ctx: SseCtx,
        rec: Recorder,
        sent_role: bool,
        usage: Option<Usage>,
        pending: VecDeque<Event>,
        finished: bool,
    }
    impl St {
        fn delta(
            &mut self,
            mut delta: Map<String, Value>,
            finish: Option<&confluo_core::FinishReason>,
        ) {
            if !self.sent_role {
                self.sent_role = true;
                delta.insert("role".into(), "assistant".into());
            }
            let c = &self.ctx;
            self.pending.push_back(data_event(&wire::chunk_json(
                &c.id,
                c.created,
                &c.model,
                Value::Object(delta),
                finish,
            )));
        }
    }
    let st = St {
        inner,
        ctx,
        rec,
        sent_role: false,
        usage: None,
        pending: VecDeque::new(),
        finished: false,
    };
    futures::stream::unfold(st, |mut st| async move {
        loop {
            if let Some(ev) = st.pending.pop_front() {
                return Some((Ok(ev), st));
            }
            if st.finished {
                return None;
            }
            match st.inner.next().await {
                Some(Ok(chunk)) => match chunk {
                    ChatChunk::TextDelta { text } => {
                        let mut d = Map::new();
                        d.insert("content".into(), text.into());
                        st.delta(d, None);
                    }
                    ChatChunk::ThinkingDelta { text } => {
                        let mut d = Map::new();
                        d.insert("reasoning_content".into(), text.into());
                        st.delta(d, None);
                    }
                    ChatChunk::ToolCallDelta {
                        index,
                        id,
                        name,
                        arguments_delta,
                    } => {
                        let mut tc = Map::new();
                        tc.insert("index".into(), index.into());
                        if let Some(id) = id {
                            tc.insert("id".into(), id.into());
                            tc.insert("type".into(), "function".into());
                        }
                        let mut f = Map::new();
                        if let Some(n) = name {
                            f.insert("name".into(), n.into());
                        }
                        f.insert("arguments".into(), arguments_delta.into());
                        tc.insert("function".into(), Value::Object(f));
                        let mut d = Map::new();
                        d.insert("tool_calls".into(), Value::Array(vec![Value::Object(tc)]));
                        st.delta(d, None);
                    }
                    ChatChunk::Usage { usage } => {
                        st.usage = Some(usage);
                        st.rec.usage = Some(usage);
                    }
                    ChatChunk::Finish { reason } => st.delta(Map::new(), Some(&reason)),
                },
                Some(Err(e)) => {
                    st.finished = true;
                    st.pending.push_back(data_event(&wire::error_json(&e)));
                    st.pending.push_back(Event::default().data("[DONE]"));
                    st.rec.finish("error", Some(&e.to_string()));
                }
                None => {
                    st.finished = true;
                    if st.ctx.include_usage {
                        if let Some(u) = &st.usage {
                            let c = &st.ctx;
                            st.pending.push_back(data_event(&json!({
                                "id": c.id, "object": "chat.completion.chunk", "created": c.created,
                                "model": c.model, "choices": [], "usage": wire::usage_json(u),
                            })));
                        }
                    }
                    st.pending.push_back(Event::default().data("[DONE]"));
                    st.rec.finish("ok", None);
                }
            }
        }
    })
}

async fn embeddings(State(st): State<Arc<AppState>>, headers: HeaderMap, body: Bytes) -> Response {
    let mut rec = Recorder::new(st.sink.clone(), client_of(&headers));
    let req = parse_body(&body).and_then(|v| {
        let model = v["model"]
            .as_str()
            .filter(|m| !m.is_empty())
            .ok_or_else(|| ProviderError::BadRequest("champ `model` requis".into()))?;
        let input = match &v["input"] {
            Value::String(s) => vec![s.clone()],
            Value::Array(a) if a.iter().all(Value::is_string) => a
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect(),
            _ => {
                return Err(ProviderError::BadRequest(
                    "`input` doit être une chaîne ou un tableau de chaînes".into(),
                ));
            }
        };
        Ok(EmbeddingsRequest {
            model: model.to_string(),
            input,
        })
    });
    let req = match req {
        Ok(r) => r,
        Err(e) => {
            rec.finish("error", Some(&e.to_string()));
            return error_response(&e);
        }
    };
    rec.model = req.model.clone();
    match st.router.embeddings(req).await {
        Ok((mref, resp)) => {
            rec.source = mref.source.clone();
            rec.model = mref.model.clone();
            rec.usage = resp.usage;
            rec.finish("ok", None);
            let tokens = resp.usage.map(|u| u.input_tokens).unwrap_or(0);
            let data: Vec<Value> = resp
                .embeddings
                .into_iter()
                .enumerate()
                .map(|(i, e)| json!({"object": "embedding", "index": i, "embedding": e}))
                .collect();
            Json(
                json!({"object": "list", "data": data, "model": mref.to_string(),
                "usage": {"prompt_tokens": tokens, "total_tokens": tokens}}),
            )
            .into_response()
        }
        Err(e) => {
            rec.finish("error", Some(&e.to_string()));
            error_response(&e)
        }
    }
}
