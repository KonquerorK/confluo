//! Format interne unique des messages. Chaque adapter traduit vers et depuis ce format.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Rôle d'un message.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    System,
    #[default]
    User,
    Assistant,
    Tool,
}

/// Source d'une image : données encodées en base64 ou URL distante.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ImageSource {
    Base64 { media_type: String, data: String },
    Url { url: String },
}

/// Bloc de contenu d'un message.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ContentBlock {
    Text {
        text: String,
    },
    Image {
        source: ImageSource,
    },
    /// Appel d'outil demandé par le modèle. `input` est un objet JSON déjà parsé.
    ToolUse {
        id: String,
        name: String,
        input: Value,
    },
    /// Résultat d'outil renvoyé au modèle. Donnée non fiable.
    ToolResult {
        tool_use_id: String,
        content: String,
        #[serde(default)]
        is_error: bool,
    },
    /// Bloc de raisonnement exposé par certains modèles.
    Thinking {
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        signature: Option<String>,
    },
}

impl ContentBlock {
    pub fn text(text: impl Into<String>) -> Self {
        Self::Text { text: text.into() }
    }
}

/// Message du format interne.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Message {
    pub role: Role,
    pub content: Vec<ContentBlock>,
}

impl Message {
    pub fn new(role: Role, content: Vec<ContentBlock>) -> Self {
        Self { role, content }
    }

    pub fn user(text: impl Into<String>) -> Self {
        Self::new(Role::User, vec![ContentBlock::text(text)])
    }

    pub fn assistant(text: impl Into<String>) -> Self {
        Self::new(Role::Assistant, vec![ContentBlock::text(text)])
    }

    pub fn system(text: impl Into<String>) -> Self {
        Self::new(Role::System, vec![ContentBlock::text(text)])
    }

    /// Concatène tous les blocs texte (utile pour les providers texte seul).
    pub fn text_content(&self) -> String {
        self.content
            .iter()
            .filter_map(|b| match b {
                ContentBlock::Text { text } => Some(text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("")
    }
}

/// Définition d'outil (function calling), schéma JSON des paramètres.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToolDef {
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub parameters: Value,
}

/// Paramètres d'échantillonnage communs. `None` = valeur par défaut du provider.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SamplingParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top_p: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top_k: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub stop: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seed: Option<u64>,
}

/// Effort de raisonnement demandé aux modèles compatibles. Chaque adapter le
/// traduit : `reasoning_effort` (OpenAI), budget `thinking` (Anthropic),
/// `think` (Ollama). `None` dans la requête = comportement par défaut du modèle.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReasoningEffort {
    Low,
    Medium,
    High,
    Max,
}

impl ReasoningEffort {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Max => "max",
        }
    }

    /// Accepte aussi les synonymes courants des API (`minimal`, `xhigh`).
    pub fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "minimal" | "low" => Some(Self::Low),
            "medium" => Some(Self::Medium),
            "high" => Some(Self::High),
            "max" | "xhigh" => Some(Self::Max),
            _ => None,
        }
    }

    /// Niveau pour les API à trois niveaux (`low|medium|high`) : `Max` → `high`.
    pub fn three_level(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High | Self::Max => "high",
        }
    }

    /// Budget de jetons de réflexion (API à budget, ex. Anthropic).
    pub fn thinking_budget(self) -> u32 {
        match self {
            Self::Low => 2_048,
            Self::Medium => 8_192,
            Self::High => 16_384,
            Self::Max => 32_768,
        }
    }
}

/// Requête de chat au format interne.
///
/// `model` est l'identifiant **propre au provider** (sans préfixe `source/`) :
/// le routeur retire le préfixe avant d'appeler l'adapter.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ChatRequest {
    pub model: String,
    /// Instructions système (séparées des messages ; les adapters OpenAI les
    /// réinjectent comme premier message `system`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system: Option<String>,
    pub messages: Vec<Message>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tools: Vec<ToolDef>,
    #[serde(default)]
    pub params: SamplingParams,
    /// `response_format` façon OpenAI (json mode / json schema), transmis tel quel
    /// aux providers qui le supportent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub response_format: Option<Value>,
    /// Effort de raisonnement (ignoré par les modèles qui ne raisonnent pas).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<ReasoningEffort>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_block_serde_roundtrip() {
        let m = Message::new(
            Role::Assistant,
            vec![
                ContentBlock::Thinking {
                    text: "hmm".into(),
                    signature: None,
                },
                ContentBlock::text("salut"),
                ContentBlock::ToolUse {
                    id: "t1".into(),
                    name: "fs__read".into(),
                    input: serde_json::json!({"path": "a.txt"}),
                },
            ],
        );
        let json = serde_json::to_string(&m).expect("serialize");
        assert!(json.contains(r#""type":"tool_use""#));
        let back: Message = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back, m);
        assert_eq!(back.text_content(), "salut");
    }

    #[test]
    fn reasoning_effort_parse_and_map() {
        assert_eq!(ReasoningEffort::parse("XHIGH"), Some(ReasoningEffort::Max));
        assert_eq!(
            ReasoningEffort::parse("minimal"),
            Some(ReasoningEffort::Low)
        );
        assert_eq!(ReasoningEffort::parse("turbo"), None);
        assert_eq!(ReasoningEffort::Max.three_level(), "high");
        assert!(ReasoningEffort::Max.thinking_budget() > ReasoningEffort::High.thinking_budget());
        let json = serde_json::to_string(&ReasoningEffort::Medium).expect("serialize");
        assert_eq!(json, r#""medium""#);
    }
}
