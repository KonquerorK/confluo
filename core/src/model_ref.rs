//! Nommage `source/modèle` (ex. `openai/gpt-4o`, `ollama/llama3.1`,
//! `hf/owner/repo:Q4_K_M`).

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

/// Référence complète à un modèle : identifiant de source + identifiant de modèle
/// propre à cette source.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct ModelRef {
    pub source: String,
    pub model: String,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ModelRefError {
    #[error("identifiant de modèle vide")]
    Empty,
    #[error("identifiant sans source (attendu `source/modèle`) : {0}")]
    MissingSource(String),
    #[error("identifiant de source invalide : {0}")]
    InvalidSource(String),
}

impl ModelRef {
    pub fn new(source: impl Into<String>, model: impl Into<String>) -> Self {
        Self {
            source: source.into(),
            model: model.into(),
        }
    }

    /// Une source valide : minuscules ASCII, chiffres, `-` et `_`.
    pub fn is_valid_source(source: &str) -> bool {
        !source.is_empty()
            && source.len() <= 64
            && source
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
    }
}

impl FromStr for ModelRef {
    type Err = ModelRefError;

    /// Seul le **premier** `/` sépare la source : `hf/owner/repo:Q4` donne
    /// `source = hf`, `model = owner/repo:Q4`.
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let s = s.trim();
        if s.is_empty() {
            return Err(ModelRefError::Empty);
        }
        let Some((source, model)) = s.split_once('/') else {
            return Err(ModelRefError::MissingSource(s.to_string()));
        };
        if model.is_empty() {
            return Err(ModelRefError::MissingSource(s.to_string()));
        }
        if !Self::is_valid_source(source) {
            return Err(ModelRefError::InvalidSource(source.to_string()));
        }
        Ok(Self::new(source, model))
    }
}

impl fmt::Display for ModelRef {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}/{}", self.source, self.model)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_simple() {
        let r: ModelRef = "openai/gpt-4o".parse().expect("parse");
        assert_eq!(r, ModelRef::new("openai", "gpt-4o"));
        assert_eq!(r.to_string(), "openai/gpt-4o");
    }

    #[test]
    fn parse_nested_model() {
        let r: ModelRef = "hf/bartowski/Qwen2.5-7B-GGUF:Q4_K_M"
            .parse()
            .expect("parse");
        assert_eq!(r.source, "hf");
        assert_eq!(r.model, "bartowski/Qwen2.5-7B-GGUF:Q4_K_M");
        let r: ModelRef = "ollama/llama3.1:8b".parse().expect("parse");
        assert_eq!(r.model, "llama3.1:8b");
    }

    #[test]
    fn parse_errors() {
        assert_eq!("".parse::<ModelRef>(), Err(ModelRefError::Empty));
        assert!(matches!(
            "gpt-4o".parse::<ModelRef>(),
            Err(ModelRefError::MissingSource(_))
        ));
        assert!(matches!(
            "openai/".parse::<ModelRef>(),
            Err(ModelRefError::MissingSource(_))
        ));
        assert!(matches!(
            "Open AI/x".parse::<ModelRef>(),
            Err(ModelRefError::InvalidSource(_))
        ));
    }
}
