//! Journal des requêtes du serveur local (usage, latence, statut).
//! Ne contient jamais de prompt ni de clé.

use std::sync::Arc;
use std::time::Instant;

use confluo_core::Usage;
use confluo_core::redact::redact;

#[derive(Debug, Clone, PartialEq)]
pub struct RequestLog {
    pub source: String,
    pub model: String,
    pub input_tokens: Option<u32>,
    pub output_tokens: Option<u32>,
    pub latency_ms: u64,
    /// `ok`, `error` ou `cancelled`.
    pub status: String,
    pub error: Option<String>,
    /// Client appelant (User-Agent tronqué).
    pub client: Option<String>,
}

pub trait RequestSink: Send + Sync {
    fn record(&self, log: RequestLog);
}

/// Sink qui ne fait rien.
pub struct NoopSink;

impl RequestSink for NoopSink {
    fn record(&self, _log: RequestLog) {}
}

/// Enregistre la requête une seule fois ; si le flux est abandonné (client
/// déconnecté), l'enregistre comme `cancelled` au drop.
pub(crate) struct Recorder {
    sink: Arc<dyn RequestSink>,
    started: Instant,
    pub source: String,
    pub model: String,
    pub client: Option<String>,
    pub usage: Option<Usage>,
    done: bool,
}

impl Recorder {
    pub fn new(sink: Arc<dyn RequestSink>, client: Option<String>) -> Self {
        Self {
            sink,
            started: Instant::now(),
            source: String::new(),
            model: String::new(),
            client,
            usage: None,
            done: false,
        }
    }

    pub fn finish(&mut self, status: &str, error: Option<&str>) {
        if self.done {
            return;
        }
        self.done = true;
        self.sink.record(RequestLog {
            source: self.source.clone(),
            model: self.model.clone(),
            input_tokens: self.usage.map(|u| u.input_tokens),
            output_tokens: self.usage.map(|u| u.output_tokens),
            latency_ms: u64::try_from(self.started.elapsed().as_millis()).unwrap_or(u64::MAX),
            status: status.to_string(),
            error: error.map(redact),
            client: self.client.clone(),
        });
    }
}

impl Drop for Recorder {
    fn drop(&mut self) {
        if !self.done {
            tracing::info!(model = %self.model, "requête annulée (client déconnecté)");
            self.finish("cancelled", None);
        }
    }
}
