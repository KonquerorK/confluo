//! Génération d'une réponse assistant : appel streamé via le routeur,
//! relais des chunks au frontend, reconstruction du contenu, sauvegarde
//! périodique, annulation et statut final.

use std::sync::Arc;
use std::time::{Duration, Instant};

use confluo_core::model_ref::ModelRef;
use confluo_core::router::Router;
use confluo_core::tool_accumulator::ToolCallAccumulator;
use confluo_core::{ChatChunk, ChatRequest, ContentBlock, Message, ReasoningEffort, Role, Usage};
use confluo_store::{ApiError, MessageNode, MessageStatus, RequestRecord, Store};
use futures::StreamExt;
use serde::Serialize;
use tokio_util::sync::CancellationToken;

/// Intervalle de sauvegarde du contenu partiel pendant le streaming.
const PERSIST_EVERY: Duration = Duration::from_millis(800);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkEvent {
    pub conversation_id: String,
    pub message_id: String,
    pub chunk: ChatChunk,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DoneEvent {
    pub conversation_id: String,
    pub message_id: String,
    pub status: MessageStatus,
    pub error: Option<ApiError>,
    pub usage: Option<Usage>,
    pub model: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TitleEvent {
    pub conversation_id: String,
    pub title: String,
}

/// Destination des événements (`chat:chunk`, `chat:done`, `chat:title`).
pub trait ChatEvents: Send + Sync + 'static {
    fn chunk(&self, e: ChunkEvent);
    fn done(&self, e: DoneEvent);
    fn title(&self, e: TitleEvent);
}

/// Reconstruit le contenu d'une réponse à partir des chunks, dans l'ordre.
#[derive(Default)]
pub struct ContentBuilder {
    blocks: Vec<ContentBlock>,
    tools: ToolCallAccumulator,
}

impl ContentBuilder {
    pub fn push(&mut self, chunk: &ChatChunk) {
        match chunk {
            ChatChunk::TextDelta { text } => match self.blocks.last_mut() {
                Some(ContentBlock::Text { text: t }) => t.push_str(text),
                _ => self.blocks.push(ContentBlock::Text { text: text.clone() }),
            },
            ChatChunk::ThinkingDelta { text } => match self.blocks.last_mut() {
                Some(ContentBlock::Thinking { text: t, .. }) => t.push_str(text),
                _ => self.blocks.push(ContentBlock::Thinking {
                    text: text.clone(),
                    signature: None,
                }),
            },
            ChatChunk::ToolCallDelta { .. } => self.tools.push(chunk),
            _ => {}
        }
    }

    /// Contenu partiel (sans les appels d'outils incomplets).
    pub fn snapshot(&self) -> Vec<ContentBlock> {
        self.blocks.clone()
    }

    pub fn finish(self) -> Vec<ContentBlock> {
        let mut blocks = self.blocks;
        blocks.extend(self.tools.finish());
        blocks
    }
}

/// Historique envoyé au modèle à partir du chemin racine → dernier message.
/// Les blocs de réflexion ne sont pas renvoyés ; les réponses en erreur ou
/// vides sont ignorées ; les messages système passent dans `system`.
pub fn history(path: &[MessageNode]) -> (Option<String>, Vec<Message>) {
    let mut system: Vec<String> = Vec::new();
    let mut messages = Vec::new();
    for node in path {
        let content: Vec<ContentBlock> = node
            .content
            .iter()
            .filter(|b| !matches!(b, ContentBlock::Thinking { .. }))
            .cloned()
            .collect();
        if node.role == Role::System {
            system.extend(content.iter().filter_map(|b| match b {
                ContentBlock::Text { text } => Some(text.clone()),
                _ => None,
            }));
            continue;
        }
        if node.role == Role::Assistant
            && (node.status == MessageStatus::Error || content.is_empty())
        {
            continue;
        }
        if content.is_empty() {
            continue;
        }
        messages.push(Message::new(node.role, content));
    }
    let system = (!system.is_empty()).then(|| system.join("\n\n"));
    (system, messages)
}

pub struct Generation {
    pub store: Store,
    pub router: Arc<Router>,
    pub events: Arc<dyn ChatEvents>,
    pub conversation_id: String,
    /// Message assistant (statut `streaming`) à remplir.
    pub message_id: String,
    /// Dernier message de l'historique (le message utilisateur).
    pub parent_id: String,
    pub model: String,
    pub effort: Option<ReasoningEffort>,
    pub cancel: CancellationToken,
}

enum Outcome {
    Complete,
    Cancelled,
    Failed(ApiError),
}

impl Generation {
    pub async fn run(self) {
        let started_at = Instant::now();
        let mut builder = ContentBuilder::default();
        let mut usage: Option<Usage> = None;
        let (outcome, resolved) = self.stream_into(&mut builder, &mut usage).await;
        let content = builder.finish();
        let (status, error) = match outcome {
            Outcome::Complete => (MessageStatus::Complete, None),
            Outcome::Cancelled => (MessageStatus::Cancelled, None),
            Outcome::Failed(e) => (MessageStatus::Error, Some(e)),
        };
        // Journal des requêtes (onglet Diagnostics) : source/modèle résolus,
        // latence, jetons, statut et erreur redactée par le stockage.
        let (source, model_name) = resolved
            .map(|r| (r.source, r.model))
            .or_else(|| {
                self.model
                    .split_once('/')
                    .map(|(s, m)| (s.to_string(), m.to_string()))
            })
            .unwrap_or_else(|| (self.model.clone(), self.model.clone()));
        let record = RequestRecord {
            id: uuid::Uuid::now_v7().to_string(),
            ts: confluo_store::db::now(),
            source,
            model: model_name,
            input_tokens: usage.map(|u| u.input_tokens),
            output_tokens: usage.map(|u| u.output_tokens),
            latency_ms: Some(started_at.elapsed().as_millis() as u64),
            status: match status {
                MessageStatus::Complete => "ok",
                MessageStatus::Cancelled => "cancelled",
                _ => "error",
            }
            .to_string(),
            error_redacted: error.as_ref().map(|e| format!("{}: {}", e.code, e.message)),
            client: Some("chat".into()),
        };
        if let Err(e) = self.store.log_request(&record).await {
            tracing::warn!(error = %e, "journal des requêtes indisponible");
        }
        if let Err(e) = self
            .store
            .finish_message(
                &self.message_id,
                status,
                error.as_ref(),
                usage,
                Some(&content),
            )
            .await
        {
            tracing::error!(error = %e, message = %self.message_id, "sauvegarde finale impossible");
        }
        self.events.done(DoneEvent {
            conversation_id: self.conversation_id.clone(),
            message_id: self.message_id.clone(),
            status,
            error,
            usage,
            model: self.model.clone(),
        });
    }

    async fn stream_into(
        &self,
        builder: &mut ContentBuilder,
        usage: &mut Option<Usage>,
    ) -> (Outcome, Option<ModelRef>) {
        let path = match self.store.path_to(&self.parent_id).await {
            Ok(p) => p,
            Err(e) => {
                return (
                    Outcome::Failed(ApiError {
                        code: "internal".into(),
                        message: e.to_string(),
                    }),
                    None,
                );
            }
        };
        let (system, messages) = history(&path);
        let req = ChatRequest {
            model: self.model.clone(),
            system,
            messages,
            reasoning: self.effort,
            ..Default::default()
        };
        let started = tokio::select! {
            biased;
            () = self.cancel.cancelled() => return (Outcome::Cancelled, None),
            r = self.router.chat_stream(req) => r,
        };
        let (resolved, mut stream) = match started {
            Ok(s) => s,
            Err(e) => return (Outcome::Failed(ApiError::from(&e)), None),
        };
        tracing::debug!(model = %resolved, message = %self.message_id, "génération démarrée");
        let mut last_save = Instant::now();
        loop {
            let item = tokio::select! {
                biased;
                () = self.cancel.cancelled() => return (Outcome::Cancelled, Some(resolved)),
                item = stream.next() => item,
            };
            match item {
                None => return (Outcome::Complete, Some(resolved)),
                Some(Err(e)) => return (Outcome::Failed(ApiError::from(&e)), Some(resolved)),
                Some(Ok(chunk)) => {
                    builder.push(&chunk);
                    if let ChatChunk::Usage { usage: u } = &chunk {
                        *usage = Some(*u);
                    }
                    self.events.chunk(ChunkEvent {
                        conversation_id: self.conversation_id.clone(),
                        message_id: self.message_id.clone(),
                        chunk,
                    });
                    if last_save.elapsed() >= PERSIST_EVERY {
                        last_save = Instant::now();
                        if let Err(e) = self
                            .store
                            .update_message_content(&self.message_id, &builder.snapshot())
                            .await
                        {
                            tracing::warn!(error = %e, "sauvegarde partielle impossible");
                        }
                    }
                }
            }
        }
    }
}

/// Titre automatique à partir du premier message (48 caractères max).
pub fn title_from(text: &str) -> String {
    let flat: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: String = flat.chars().take(48).collect();
    if flat.chars().count() > 48 {
        out.push('…');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(role: Role, content: Vec<ContentBlock>, status: MessageStatus) -> MessageNode {
        MessageNode {
            id: uuid::Uuid::new_v4().to_string(),
            parent_id: None,
            role,
            content,
            model: None,
            status,
            error: None,
            usage: None,
            created_at: String::new(),
        }
    }

    #[test]
    fn builder_keeps_order_and_merges() {
        let mut b = ContentBuilder::default();
        for c in [
            ChatChunk::ThinkingDelta { text: "je ".into() },
            ChatChunk::ThinkingDelta {
                text: "pense".into(),
            },
            ChatChunk::TextDelta { text: "Bon".into() },
            ChatChunk::TextDelta {
                text: "jour".into(),
            },
        ] {
            b.push(&c);
        }
        assert_eq!(
            b.finish(),
            vec![
                ContentBlock::Thinking {
                    text: "je pense".into(),
                    signature: None
                },
                ContentBlock::Text {
                    text: "Bonjour".into()
                },
            ]
        );
    }

    #[test]
    fn history_skips_thinking_errors_and_collects_system() {
        let path = vec![
            node(
                Role::System,
                vec![ContentBlock::text("Sois bref.")],
                MessageStatus::Complete,
            ),
            node(
                Role::User,
                vec![ContentBlock::text("Q1")],
                MessageStatus::Complete,
            ),
            node(
                Role::Assistant,
                vec![
                    ContentBlock::Thinking {
                        text: "...".into(),
                        signature: None,
                    },
                    ContentBlock::text("R1"),
                ],
                MessageStatus::Complete,
            ),
            node(
                Role::Assistant,
                vec![ContentBlock::text("partiel")],
                MessageStatus::Error,
            ),
            node(
                Role::User,
                vec![ContentBlock::text("Q2")],
                MessageStatus::Complete,
            ),
        ];
        let (system, msgs) = history(&path);
        assert_eq!(system.as_deref(), Some("Sois bref."));
        assert_eq!(msgs.len(), 3);
        assert_eq!(msgs[1].content, vec![ContentBlock::text("R1")]);
        assert_eq!(msgs[2].text_content(), "Q2");
    }

    #[test]
    fn titles_are_flattened_and_truncated() {
        assert_eq!(title_from("  Bonjour\n  toi "), "Bonjour toi");
        let long = "é".repeat(60);
        assert_eq!(title_from(&long).chars().count(), 49);
    }
}
