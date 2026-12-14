//! Accumulation des fragments de tool calls streamés (par index), parsing à la fin.

use std::collections::BTreeMap;

use serde_json::Value;

use crate::chunk::ChatChunk;
use crate::message::ContentBlock;

#[derive(Debug, Default, Clone)]
struct Partial {
    id: Option<String>,
    name: Option<String>,
    arguments: String,
}

/// Accumule les `ChatChunk::ToolCallDelta` et produit des `ContentBlock::ToolUse`.
#[derive(Debug, Default, Clone)]
pub struct ToolCallAccumulator {
    calls: BTreeMap<u32, Partial>,
}

impl ToolCallAccumulator {
    pub fn new() -> Self {
        Self::default()
    }

    /// Ingère un chunk ; ignore ce qui n'est pas un fragment d'outil.
    pub fn push(&mut self, chunk: &ChatChunk) {
        if let ChatChunk::ToolCallDelta {
            index,
            id,
            name,
            arguments_delta,
        } = chunk
        {
            let p = self.calls.entry(*index).or_default();
            if let Some(id) = id.as_ref().filter(|s| !s.is_empty()) {
                p.id = Some(id.clone());
            }
            if let Some(name) = name.as_ref().filter(|s| !s.is_empty()) {
                p.name = Some(name.clone());
            }
            p.arguments.push_str(arguments_delta);
        }
    }

    pub fn is_empty(&self) -> bool {
        self.calls.is_empty()
    }

    /// Termine l'accumulation. Des arguments vides donnent `{}` ; un JSON
    /// invalide est conservé comme chaîne sous `{"_raw": ...}` pour que l'erreur
    /// reste visible au lieu d'être perdue.
    pub fn finish(self) -> Vec<ContentBlock> {
        self.calls
            .into_iter()
            .map(|(index, p)| {
                let input = if p.arguments.trim().is_empty() {
                    Value::Object(Default::default())
                } else {
                    serde_json::from_str(&p.arguments)
                        .unwrap_or_else(|_| serde_json::json!({ "_raw": p.arguments }))
                };
                ContentBlock::ToolUse {
                    id: p.id.unwrap_or_else(|| format!("call_{index}")),
                    name: p.name.unwrap_or_default(),
                    input,
                }
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn delta(index: u32, id: Option<&str>, name: Option<&str>, args: &str) -> ChatChunk {
        ChatChunk::ToolCallDelta {
            index,
            id: id.map(Into::into),
            name: name.map(Into::into),
            arguments_delta: args.into(),
        }
    }

    #[test]
    fn fragments_are_joined_per_index() {
        let mut acc = ToolCallAccumulator::new();
        acc.push(&delta(0, Some("a"), Some("get_weather"), ""));
        acc.push(&delta(1, Some("b"), Some("now"), ""));
        acc.push(&delta(0, None, None, r#"{"city":"#));
        acc.push(&delta(0, None, None, r#""Paris"}"#));
        acc.push(&ChatChunk::TextDelta { text: "x".into() });
        let calls = acc.finish();
        assert_eq!(
            calls,
            vec![
                ContentBlock::ToolUse {
                    id: "a".into(),
                    name: "get_weather".into(),
                    input: serde_json::json!({"city": "Paris"})
                },
                ContentBlock::ToolUse {
                    id: "b".into(),
                    name: "now".into(),
                    input: serde_json::json!({})
                },
            ]
        );
    }

    #[test]
    fn invalid_json_is_kept() {
        let mut acc = ToolCallAccumulator::new();
        acc.push(&delta(0, None, Some("f"), "{oops"));
        let calls = acc.finish();
        assert!(matches!(&calls[0], ContentBlock::ToolUse { id, input, .. }
            if id == "call_0" && input["_raw"] == "{oops"));
    }
}
