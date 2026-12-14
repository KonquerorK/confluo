//! Table de repli des capacités par motif d'identifiant de modèle.
//!
//! Version de la table : 2026-12. Utilisée quand le provider n'expose pas les
//! capacités. Les motifs sont testés en minuscules, du plus précis au plus général.

use confluo_core::Capabilities;

pub const TABLE_VERSION: &str = "2026-12";

fn has(id: &str, needles: &[&str]) -> bool {
    needles.iter().any(|n| id.contains(n))
}

/// Devine les capacités d'un modèle à partir de son identifiant.
pub fn guess(model_id: &str) -> Capabilities {
    let id = model_id.to_ascii_lowercase();

    let vision = has(
        &id,
        &[
            "gpt-4o",
            "gpt-4.1",
            "gpt-4-turbo",
            "gpt-5",
            "o1",
            "o3",
            "o4",
            "claude-3",
            "claude-",
            "gemini",
            "llava",
            "vision",
            "-vl",
            "vl-",
            "pixtral",
            "gemma3",
            "gemma-3",
            "qwen2.5vl",
            "llama3.2-vision",
            "llama-4",
            "llama4",
            "minicpm-v",
            "moondream",
            "grok-4",
            "grok-2-vision",
        ],
    );

    let reasoning = has(
        &id,
        &[
            "o1",
            "o3",
            "o4",
            "gpt-5",
            "deepseek-r1",
            "deepseek-reasoner",
            "-r1",
            "qwq",
            "qwen3",
            "thinking",
            "reasoning",
            "magistral",
            "claude-3-7",
            "claude-sonnet-4",
            "claude-opus-4",
            "claude-haiku-4",
            "gemini-2.5",
            "gemini-3",
            "grok-3-mini",
            "grok-4",
            "gpt-oss",
        ],
    );

    let no_tools = has(
        &id,
        &[
            "embed",
            "whisper",
            "tts",
            "dall-e",
            "moderation",
            "llava",
            "moondream",
        ],
    );
    let tools = !no_tools
        && has(
            &id,
            &[
                "gpt-",
                "o1",
                "o3",
                "o4",
                "claude",
                "gemini",
                "mistral",
                "mixtral",
                "codestral",
                "ministral",
                "magistral",
                "llama3.1",
                "llama3.2",
                "llama3.3",
                "llama-3.1",
                "llama-3.2",
                "llama-3.3",
                "llama-4",
                "llama4",
                "qwen2.5",
                "qwen3",
                "qwq",
                "deepseek",
                "command-r",
                "grok",
                "firefunction",
                "hermes",
                "granite",
                "gpt-oss",
                "kimi",
                "glm",
            ],
        );

    let json_mode = tools || has(&id, &["gpt-", "mistral", "llama", "qwen", "gemma", "phi"]);

    let max_context = if has(
        &id,
        &[
            "gemini-1.5-pro",
            "gemini-2",
            "gemini-3",
            "gpt-4.1",
            "llama-4",
            "llama4",
        ],
    ) {
        Some(1_000_000)
    } else if has(&id, &["gpt-5"]) {
        Some(400_000)
    } else if has(&id, &["claude", "o1", "o3", "o4"]) {
        Some(200_000)
    } else if has(
        &id,
        &[
            "gpt-4o",
            "gpt-4-turbo",
            "llama3.1",
            "llama-3.1",
            "llama3.2",
            "llama3.3",
            "mistral-large",
            "deepseek",
            "qwen2.5",
            "qwen3",
        ],
    ) {
        Some(128_000)
    } else {
        None
    };

    Capabilities {
        vision,
        tools,
        json_mode,
        reasoning,
        max_context,
    }
}

/// Modèles OpenAI qui ne sont pas des modèles de chat.
pub fn is_non_chat(model_id: &str) -> bool {
    let id = model_id.to_ascii_lowercase();
    has(
        &id,
        &[
            "embedding",
            "whisper",
            "tts",
            "dall-e",
            "moderation",
            "davinci",
            "babbage",
            "transcribe",
            "realtime",
            "audio",
            "image",
            "search",
            "computer-use",
            "sora",
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_models() {
        let c = guess("gpt-4o-mini");
        assert!(c.vision && c.tools && !c.reasoning);
        let c = guess("claude-sonnet-4-5");
        assert!(c.vision && c.tools && c.reasoning);
        assert_eq!(c.max_context, Some(200_000));
        let c = guess("deepseek-r1:14b");
        assert!(c.reasoning);
        let c = guess("nomic-embed-text");
        assert!(!c.tools);
        let c = guess("llava:7b");
        assert!(c.vision && !c.tools);
        assert!(is_non_chat("text-embedding-3-small"));
        assert!(!is_non_chat("gpt-4.1"));
    }
}
