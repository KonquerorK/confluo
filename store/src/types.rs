//! DTO persistés et exposés à l'UI. Sérialisés en camelCase pour correspondre
//! exactement à `app/src/lib/contract.ts`.

use confluo_core::{ContentBlock, Role, Usage};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationSummary {
    pub id: String,
    pub title: String,
    pub model: Option<String>,
    pub pinned: bool,
    pub tags: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MessageStatus {
    Complete,
    Streaming,
    Error,
    Cancelled,
}

impl MessageStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Complete => "complete",
            Self::Streaming => "streaming",
            Self::Error => "error",
            Self::Cancelled => "cancelled",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s {
            "streaming" => Self::Streaming,
            "error" => Self::Error,
            "cancelled" => Self::Cancelled,
            _ => Self::Complete,
        }
    }
}

/// Erreur affichable (`code` stable + message français actionnable).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApiError {
    pub code: String,
    pub message: String,
}

impl From<&confluo_core::ProviderError> for ApiError {
    fn from(e: &confluo_core::ProviderError) -> Self {
        Self {
            code: e.code().to_string(),
            message: e.to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageNode {
    pub id: String,
    pub parent_id: Option<String>,
    pub role: Role,
    pub content: Vec<ContentBlock>,
    pub model: Option<String>,
    pub status: MessageStatus,
    pub error: Option<ApiError>,
    pub usage: Option<Usage>,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationDetail {
    pub conversation: ConversationSummary,
    pub messages: Vec<MessageNode>,
    pub active_leaf_id: Option<String>,
}

/// Paramètres d'insertion d'un message.
#[derive(Debug, Clone)]
pub struct NewMessage {
    pub conversation_id: String,
    pub parent_id: Option<String>,
    pub role: Role,
    pub content: Vec<ContentBlock>,
    pub model: Option<String>,
    pub status: MessageStatus,
}

/// Entrée du journal des requêtes. Ne contient jamais de prompt ni de clé.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestRecord {
    pub id: String,
    pub ts: String,
    pub source: String,
    pub model: String,
    pub input_tokens: Option<u32>,
    pub output_tokens: Option<u32>,
    pub latency_ms: Option<u64>,
    pub status: String,
    pub error_redacted: Option<String>,
    pub client: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSummary {
    pub source: String,
    pub model: String,
    pub requests: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
}

// ---------- Réglages ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    Dark,
    Light,
    System,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Density {
    Compact,
    Comfortable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    Fr,
    En,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppearanceSettings {
    pub theme: Theme,
    pub accent: String,
    pub font_ui: String,
    pub font_mono: String,
    pub font_size: u8,
    pub density: Density,
    /// Palette de couleurs (2–3 tons) appliquée au thème, ex. `graphite`, `minuit`.
    pub palette: String,
    /// Animations de l'interface (désactivables).
    pub animations: bool,
}

impl Default for AppearanceSettings {
    fn default() -> Self {
        Self {
            theme: Theme::Dark,
            accent: "#f2622e".into(),
            font_ui: "Inter".into(),
            font_mono: "JetBrains Mono".into(),
            font_size: 14,
            density: Density::Compact,
            palette: "graphite".into(),
            animations: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ServerSettings {
    pub enabled: bool,
    pub port: u16,
    pub require_token: bool,
    pub cors_origins: Vec<String>,
    pub log_prompts: bool,
}

impl Default for ServerSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            port: 11500,
            require_token: false,
            cors_origins: Vec::new(),
            log_prompts: false,
        }
    }
}

/// Réglages voix : dictée (transcription via un fournisseur compatible
/// OpenAI `/audio/transcriptions`) et lecture des réponses (TTS système).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VoiceSettings {
    /// Lit automatiquement les réponses à voix haute.
    pub speak_replies: bool,
    /// Voix système choisie (vide = voix par défaut).
    pub tts_voice: Option<String>,
    /// Débit de lecture (0,5 à 2).
    pub rate: f32,
    /// Fournisseur utilisé pour la dictée (vide = premier compatible OpenAI).
    pub transcribe_provider: Option<String>,
    /// Modèle de transcription (défaut `whisper-1`).
    pub transcribe_model: String,
    /// Langue de dictée au format BCP 47 (ex. `fr-FR`, vide = auto).
    pub language: Option<String>,
}

impl Default for VoiceSettings {
    fn default() -> Self {
        Self {
            speak_replies: false,
            tts_voice: None,
            rate: 1.0,
            transcribe_provider: None,
            transcribe_model: "whisper-1".into(),
            language: None,
        }
    }
}

pub const DEFAULT_PROFILE_EMAIL: &str = "the-konqueror@proton.me";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub appearance: AppearanceSettings,
    pub language: Language,
    pub server: ServerSettings,
    pub privacy_mode: bool,
    pub send_on_enter: bool,
    pub default_model: Option<String>,
    pub voice: VoiceSettings,
    /// E-mail de contact affiché dans les réglages.
    pub profile_email: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            appearance: AppearanceSettings::default(),
            language: Language::Fr,
            server: ServerSettings::default(),
            privacy_mode: false,
            send_on_enter: true,
            default_model: None,
            voice: VoiceSettings::default(),
            profile_email: DEFAULT_PROFILE_EMAIL.into(),
        }
    }
}

impl AppSettings {
    /// Valide avant persistance.
    pub fn validate(&self) -> Result<(), String> {
        let a = &self.appearance;
        let hex = a.accent.strip_prefix('#').unwrap_or_default();
        if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(format!("couleur d'accent invalide : {}", a.accent));
        }
        if !(10..=24).contains(&a.font_size) {
            return Err("taille de police hors limites (10 à 24)".into());
        }
        for f in [&a.font_ui, &a.font_mono] {
            if f.trim().is_empty() || f.len() > 64 || f.contains([';', '{', '}', '<', '>']) {
                return Err(format!("nom de police invalide : {f}"));
            }
        }
        if a.palette.is_empty()
            || a.palette.len() > 32
            || !a
                .palette
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        {
            return Err(format!("palette invalide : {}", a.palette));
        }
        if self.server.port < 1024 {
            return Err("le port du serveur doit être ≥ 1024".into());
        }
        for o in &self.server.cors_origins {
            if !(o.starts_with("http://") || o.starts_with("https://")) {
                return Err(format!("origine CORS invalide : {o}"));
            }
        }
        if !self.voice.rate.is_finite() || !(0.5..=2.0).contains(&self.voice.rate) {
            return Err("débit de lecture hors limites (0,5 à 2)".into());
        }
        let model = self.voice.transcribe_model.trim();
        if model.is_empty() || model.len() > 128 || model.contains(['\n', '\r', '\0']) {
            return Err("modèle de transcription invalide".into());
        }
        if let Some(lang) = &self.voice.language
            && (lang.len() > 16 || !lang.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
        {
            return Err("langue de dictée invalide".into());
        }
        let email = self.profile_email.trim();
        if email.len() > 254 || email.chars().any(|c| c.is_control() || c == ' ') {
            return Err("e-mail de profil invalide".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_shape_matches_contract() {
        let v = serde_json::to_value(AppSettings::default()).expect("ser");
        assert_eq!(v["appearance"]["fontUi"], "Inter");
        assert_eq!(v["server"]["requireToken"], false);
        assert_eq!(v["privacyMode"], false);
        assert_eq!(v["language"], "fr");
        // Champs manquants → valeurs par défaut (compatibilité ascendante).
        let s: AppSettings =
            serde_json::from_str(r##"{"language":"en","appearance":{"accent":"#000000"}}"##)
                .expect("de");
        assert_eq!(s.language, Language::En);
        assert_eq!(s.appearance.font_mono, "JetBrains Mono");
        assert_eq!(s.server.port, 11500);
        assert_eq!(s.appearance.palette, "graphite");
        assert!(s.appearance.animations);
    }

    #[test]
    fn settings_validation() {
        let mut s = AppSettings::default();
        assert!(s.validate().is_ok());
        s.appearance.accent = "red".into();
        assert!(s.validate().is_err());
        s.appearance.accent = "#00ff00".into();
        s.appearance.font_ui = "x;}body{".into();
        assert!(s.validate().is_err());
        s.appearance.font_ui = "Inter".into();
        s.appearance.palette = "Minuit\"]{".into();
        assert!(s.validate().is_err());
        s.appearance.palette = "minuit".into();
        assert!(s.validate().is_ok());
    }
}
