//! Dictée : transcription audio via l'API `/audio/transcriptions` d'un
//! fournisseur compatible OpenAI (Whisper). L'audio est envoyé en multipart
//! (corps construit à la main, sans dépendance supplémentaire). La lecture des
//! réponses (TTS) reste côté webview avec les voix système.

use std::time::Duration;

use confluo_store::{SecretStore, Store, VoiceSettings, provider_account};
use serde::Serialize;
use serde_json::Value;

use confluo_providers::ProviderKind;
use confluo_providers::http;

use crate::error::{CmdError, CmdResult};

/// Taille maximale d'un enregistrement envoyé (25 Mo, limite Whisper).
pub const MAX_AUDIO_BYTES: usize = 25 * 1024 * 1024;

/// Décode du base64 standard (blancs ignorés, padding facultatif).
pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    fn val(c: u8) -> Option<u8> {
        match c {
            b'A'..=b'Z' => Some(c - b'A'),
            b'a'..=b'z' => Some(c - b'a' + 26),
            b'0'..=b'9' => Some(c - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let clean: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    let trimmed = clean.strip_suffix(b"=").unwrap_or(&clean);
    let trimmed = trimmed.strip_suffix(b"=").unwrap_or(trimmed);
    if trimmed.len() % 4 == 1 {
        return Err("base64 invalide".into());
    }
    let mut out = Vec::with_capacity(trimmed.len() * 3 / 4);
    let mut chunks = trimmed.chunks_exact(4);
    for c in &mut chunks {
        let (a, b, c2, d) = (
            val(c[0]).ok_or("base64 invalide")?,
            val(c[1]).ok_or("base64 invalide")?,
            val(c[2]).ok_or("base64 invalide")?,
            val(c[3]).ok_or("base64 invalide")?,
        );
        out.push((a << 2) | (b >> 4));
        out.push((b << 4) | (c2 >> 2));
        out.push((c2 << 6) | d);
    }
    let rest = chunks.remainder();
    match rest.len() {
        0 => {}
        2 => {
            let a = val(rest[0]).ok_or("base64 invalide")?;
            let b = val(rest[1]).ok_or("base64 invalide")?;
            out.push((a << 2) | (b >> 4));
        }
        3 => {
            let a = val(rest[0]).ok_or("base64 invalide")?;
            let b = val(rest[1]).ok_or("base64 invalide")?;
            let c = val(rest[2]).ok_or("base64 invalide")?;
            out.push((a << 2) | (b >> 4));
            out.push((b << 4) | (c >> 2));
        }
        _ => return Err("base64 invalide".into()),
    }
    Ok(out)
}

pub fn validate_audio(mime: &str, bytes: &[u8]) -> Result<(), String> {
    let mime = mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let allowed = mime.starts_with("audio/") || matches!(mime.as_str(), "video/webm" | "video/mp4");
    if !allowed {
        return Err("format audio non supporté".into());
    }
    if bytes.is_empty() {
        return Err("enregistrement vide".into());
    }
    if bytes.len() > MAX_AUDIO_BYTES {
        return Err("enregistrement trop volumineux (25 Mo max)".into());
    }
    Ok(())
}

fn filename_for(mime: &str) -> &'static str {
    let base = mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    match base.as_str() {
        "audio/ogg" => "audio.ogg",
        "audio/mp4" | "audio/m4a" | "audio/x-m4a" | "audio/mpeg" | "audio/mp3" => "audio.mp4",
        "audio/wav" | "audio/x-wav" | "audio/wave" => "audio.wav",
        "audio/flac" | "audio/x-flac" => "audio.flac",
        "video/mp4" => "audio.mp4",
        _ => "audio.webm",
    }
}

/// Corps multipart/form-data : `model`, `language` (optionnel) et `file`.
pub fn multipart_body(
    boundary: &str,
    model: &str,
    language: Option<&str>,
    filename: &str,
    mime: &str,
    bytes: &[u8],
) -> Vec<u8> {
    let mut body: Vec<u8> = Vec::with_capacity(bytes.len() + 512);
    let mut field = |name: &str, value: &str| {
        body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        body.extend_from_slice(
            format!("Content-Disposition: form-data; name=\"{name}\"\r\n\r\n").as_bytes(),
        );
        body.extend_from_slice(value.as_bytes());
        body.extend_from_slice(b"\r\n");
    };
    field("model", model);
    if let Some(lang) = language.map(str::trim).filter(|l| !l.is_empty()) {
        field("language", lang);
    }
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        format!(
            "Content-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\nContent-Type: {mime}\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(bytes);
    body.extend_from_slice(b"\r\n");
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    body
}

pub fn parse_transcription(v: &Value) -> Result<String, String> {
    v.get("text")
        .and_then(Value::as_str)
        .map(|t| t.trim().to_string())
        .ok_or_else(|| "réponse de transcription sans champ « text »".to_string())
}

/// Choisit le fournisseur de transcription : celui des réglages, sinon le
/// premier fournisseur actif compatible OpenAI (`openai` ou `openai_compatible`).
async fn pick_provider(
    store: &Store,
    voice: &VoiceSettings,
) -> CmdResult<confluo_providers::ProviderConfig> {
    let providers = store.list_providers().await?;
    if let Some(id) = voice
        .transcribe_provider
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return providers
            .into_iter()
            .find(|p| p.id == id)
            .ok_or_else(|| CmdError::invalid(format!("fournisseur de dictée inconnu : {id}")));
    }
    providers
        .into_iter()
        .find(|p| {
            p.enabled && matches!(p.kind, ProviderKind::OpenAi | ProviderKind::OpenAiCompatible)
        })
        .ok_or_else(|| {
            CmdError::invalid(
                "aucun fournisseur compatible OpenAI pour la dictée : ajoutez-en un dans Fournisseurs (API Whisper)",
            )
        })
}

pub async fn transcribe(
    store: &Store,
    secrets: &dyn SecretStore,
    voice: &VoiceSettings,
    mime: &str,
    bytes: &[u8],
) -> CmdResult<String> {
    validate_audio(mime, bytes).map_err(CmdError::invalid)?;
    let provider = pick_provider(store, voice).await?;
    let base = provider
        .effective_base_url()
        .ok_or_else(|| CmdError::invalid("URL de base du fournisseur de dictée absente"))?;
    let url = format!("{}/audio/transcriptions", base.trim_end_matches('/'));
    let model = {
        let m = voice.transcribe_model.trim();
        if m.is_empty() { "whisper-1" } else { m }
    };
    let mime_clean = mime.split(';').next().unwrap_or("audio/webm").trim();
    let boundary = format!("----confluo{}", uuid::Uuid::new_v4().simple());
    let body = multipart_body(
        &boundary,
        model,
        voice.language.as_deref(),
        filename_for(mime_clean),
        mime_clean,
        bytes,
    );
    let mut headers = reqwest::header::HeaderMap::new();
    if let Some(key) = secrets.get(&provider_account(&provider.id)).await? {
        let mut value = reqwest::header::HeaderValue::from_str(&format!("Bearer {}", key.expose()))
            .map_err(|_| CmdError::invalid("clé API invalide"))?;
        value.set_sensitive(true);
        headers.insert(reqwest::header::AUTHORIZATION, value);
    } else if provider.kind == ProviderKind::OpenAi {
        return Err(CmdError::new(
            "auth",
            "clé API absente pour la dictée (Fournisseurs)",
        ));
    }
    let client = reqwest::Client::builder()
        .connect_timeout(http::CONNECT_TIMEOUT)
        .timeout(Duration::from_secs(120))
        .user_agent(http::user_agent())
        .default_headers(headers)
        .build()
        .map_err(http::map_reqwest)?;
    let resp = client
        .post(&url)
        .header(
            reqwest::header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(body)
        .send()
        .await
        .map_err(http::map_reqwest)?;
    let resp = http::check(resp).await?;
    let value: Value = resp.json().await.map_err(|e| {
        CmdError::new(
            "upstream",
            format!("réponse de transcription illisible : {e}"),
        )
    })?;
    parse_transcription(&value).map_err(|e| CmdError::new("upstream", e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn base64_roundtrip_and_errors() {
        assert_eq!(decode_base64("").expect("vide"), Vec::<u8>::new());
        assert_eq!(decode_base64("SGVsbG8=").expect("hello"), b"Hello");
        assert_eq!(decode_base64("SGVsbG8").expect("sans padding"), b"Hello");
        assert_eq!(decode_base64("YQ==").expect("a"), b"a");
        assert_eq!(decode_base64("YWI=").expect("ab"), b"ab");
        assert_eq!(decode_base64("YWJjZA==\n").expect("abcd"), b"abcd");
        assert!(decode_base64("!!!").is_err());
        assert!(decode_base64("A").is_err());
    }

    #[test]
    fn audio_validation_limits() {
        assert!(validate_audio("audio/webm;codecs=opus", b"abc").is_ok());
        assert!(validate_audio("video/webm", b"abc").is_ok());
        assert!(validate_audio("text/plain", b"abc").is_err());
        assert!(validate_audio("audio/webm", b"").is_err());
        assert!(validate_audio("audio/webm", &vec![0u8; MAX_AUDIO_BYTES + 1]).is_err());
        assert_eq!(filename_for("audio/webm;codecs=opus"), "audio.webm");
        assert_eq!(filename_for("audio/ogg"), "audio.ogg");
        assert_eq!(filename_for("audio/wav"), "audio.wav");
    }

    #[test]
    fn multipart_body_contains_fields() {
        let body = multipart_body(
            "BOUND",
            "whisper-1",
            Some("fr-FR"),
            "audio.webm",
            "audio/webm",
            b"RIFF",
        );
        let text = String::from_utf8_lossy(&body).to_string();
        assert!(text.contains("name=\"model\"\r\n\r\nwhisper-1\r\n"));
        assert!(text.contains("name=\"language\"\r\n\r\nfr-FR\r\n"));
        assert!(text.contains("name=\"file\"; filename=\"audio.webm\""));
        assert!(text.contains("Content-Type: audio/webm\r\n\r\nRIFF\r\n"));
        assert!(text.ends_with("--BOUND--\r\n"));
        let no_lang = multipart_body("B", "whisper-1", None, "a.webm", "audio/webm", b"x");
        assert!(!String::from_utf8_lossy(&no_lang).contains("language"));
    }

    #[test]
    fn transcription_parsing() {
        assert_eq!(
            parse_transcription(&json!({"text": " bonjour "})).expect("ok"),
            "bonjour"
        );
        assert!(parse_transcription(&json!({})).is_err());
    }
}

// ---------- Lecture à voix haute (voix système SAPI sous Windows) ----------

/// Voix installées sur le système.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsVoice {
    pub name: String,
    /// Code de langue (ex. `fr-FR`).
    pub lang: String,
    pub gender: String,
}

/// Analyse la sortie de la commande de liste (une voix par ligne : nom, langue, genre).
pub fn parse_tts_voices(output: &str) -> Vec<TtsVoice> {
    output
        .lines()
        .filter_map(|line| {
            let mut parts = line.split('\t');
            let name = parts.next()?.trim();
            if name.is_empty() {
                return None;
            }
            let lang = parts.next().unwrap_or("").trim();
            let gender = parts.next().unwrap_or("").trim();
            Some(TtsVoice {
                name: name.to_string(),
                lang: lang.to_string(),
                gender: gender.to_string(),
            })
        })
        .collect()
}

/// Débit UI (0,5 à 2) → débit SAPI (-10 à 10).
pub fn sapi_rate(rate: f32) -> i32 {
    let r = if rate.is_finite() {
        rate.clamp(0.5, 2.0)
    } else {
        1.0
    };
    (((r - 1.0) * 5.0).round() as i32).clamp(-10, 10)
}

fn ps_command(script: &str) -> std::process::Command {
    let mut c = std::process::Command::new("powershell.exe");
    c.args(["-NoProfile", "-NonInteractive", "-Command", script]);
    c
}

const LIST_SCRIPT: &str = "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.GetInstalledVoices() | ForEach-Object { $i = $_.VoiceInfo; Write-Output (\"{0}`t{1}`t{2}\" -f $i.Name, $i.Culture.Name, $i.Gender) }";

/// Liste les voix système (Windows). Renvoie une liste vide si indisponible.
pub async fn list_tts_voices() -> CmdResult<Vec<TtsVoice>> {
    if !cfg!(windows) {
        return Ok(Vec::new());
    }
    let out = tokio::task::spawn_blocking(|| ps_command(LIST_SCRIPT).output())
        .await
        .map_err(|e| CmdError::new("internal", format!("voix système : {e}")))?
        .map_err(|e| CmdError::new("tts", format!("impossible de lister les voix : {e}")))?;
    if !out.status.success() {
        return Err(CmdError::new(
            "tts",
            "les voix système Windows (System.Speech) sont indisponibles",
        ));
    }
    Ok(parse_tts_voices(&String::from_utf8_lossy(&out.stdout)))
}

const SPEAK_SCRIPT: &str = "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; if ($env:CONFLUO_TTS_VOICE) { try { $s.SelectVoice($env:CONFLUO_TTS_VOICE) } catch {} }; $s.Rate = [int]$env:CONFLUO_TTS_RATE; $text = [Console]::In.ReadToEnd(); if ($text) { $s.Speak($text) }";

static TTS_CHILD: std::sync::OnceLock<std::sync::Mutex<Option<tokio::process::Child>>> =
    std::sync::OnceLock::new();

/// Lit un texte à voix haute avec les voix système (Windows SAPI). Le processus
/// précédent est arrêté ; la commande rend la main immédiatement.
pub async fn tts_speak(text: String, voice: Option<String>, rate: f32) -> CmdResult<()> {
    if !cfg!(windows) {
        return Err(CmdError::new(
            "tts",
            "voix système indisponible sur ce système",
        ));
    }
    let clean: String = text.chars().take(20_000).collect();
    if clean.trim().is_empty() {
        return Err(CmdError::invalid("texte vide"));
    }
    tts_stop()?;
    use tokio::io::AsyncWriteExt;
    let mut cmd = tokio::process::Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", SPEAK_SCRIPT])
        .env("CONFLUO_TTS_RATE", sapi_rate(rate).to_string())
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    if let Some(v) = voice
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
    {
        cmd.env("CONFLUO_TTS_VOICE", v);
    }
    if cfg!(windows) {
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| CmdError::new("tts", format!("lancement de la voix système : {e}")))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(clean.as_bytes()).await;
        let _ = stdin.shutdown().await;
    }
    let slot = TTS_CHILD.get_or_init(|| std::sync::Mutex::new(None));
    if let Ok(mut guard) = slot.lock() {
        *guard = Some(child);
    }
    Ok(())
}

/// Arrête la lecture en cours.
pub fn tts_stop() -> CmdResult<()> {
    if let Some(slot) = TTS_CHILD.get()
        && let Ok(mut guard) = slot.lock()
        && let Some(mut child) = guard.take()
    {
        let _ = child.start_kill();
    }
    Ok(())
}

#[cfg(test)]
mod tts_tests {
    use super::*;

    #[test]
    fn parses_voice_list() {
        let v = parse_tts_voices(
            "Microsoft Hortense Desktop\tfr-FR\tFemale\nMicrosoft David Desktop\ten-US\tMale\n",
        );
        assert_eq!(v.len(), 2);
        assert_eq!(v[0].name, "Microsoft Hortense Desktop");
        assert_eq!(v[0].lang, "fr-FR");
        assert_eq!(v[1].gender, "Male");
        assert!(parse_tts_voices("\n  \n").is_empty());
    }

    #[test]
    fn rate_maps_to_sapi_scale() {
        assert_eq!(sapi_rate(1.0), 0);
        assert_eq!(sapi_rate(2.0), 5);
        assert_eq!(sapi_rate(0.5), -3);
        assert_eq!(sapi_rate(99.0), 5);
        assert_eq!(sapi_rate(f32::NAN), 0);
    }
}
