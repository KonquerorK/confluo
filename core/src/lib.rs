//! Cœur de Confluo : format interne unique, trait [`Provider`], erreurs typées,
//! nommage `source/modèle`, routeur (alias, retries, fallback) et sécurité
//! (secrets, redaction des logs).
//!
//! Rien de spécifique à un provider ne doit apparaître ici.

pub mod chunk;
pub mod error;
pub mod message;
pub mod model;
pub mod model_ref;
pub mod provider;
pub mod redact;
pub mod router;
pub mod secret;
pub mod tool_accumulator;

pub use chunk::{ChatChunk, ChatResponse, FinishReason, Usage};
pub use error::ProviderError;
pub use message::{
    ChatRequest, ContentBlock, ImageSource, Message, ReasoningEffort, Role, SamplingParams, ToolDef,
};
pub use model::{Capabilities, ModelInfo, SourceKind};
pub use model_ref::ModelRef;
pub use provider::{ChatStream, EmbeddingsRequest, EmbeddingsResponse, Provider};
pub use secret::Secret;
