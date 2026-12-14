//! Redaction centralisée des secrets : motifs connus + valeurs enregistrées.
//!
//! [`RedactingMakeWriter`] s'insère dans `tracing_subscriber::fmt` pour que
//! **aucune** ligne de log ne contienne une clé, même par erreur.

use std::io::{self, Write};
use std::sync::{LazyLock, RwLock};

use regex::Regex;
use tracing_subscriber::fmt::MakeWriter;

const MASK: &str = "[REDACTED]";

static PATTERNS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        // Anthropic, OpenAI (sk-, sk-proj-), OpenRouter (sk-or-)
        r"sk-[A-Za-z0-9_\-]{16,}",
        // Hugging Face
        r"hf_[A-Za-z0-9]{20,}",
        // Google API keys
        r"AIza[0-9A-Za-z_\-]{30,}",
        // Groq
        r"gsk_[A-Za-z0-9]{20,}",
        // xAI
        r"xai-[A-Za-z0-9]{20,}",
        // En-têtes d'auth
        r"(?i)bearer\s+[A-Za-z0-9._\-~+/=]{8,}",
        r"(?i)(x-api-key|api[_-]?key|authorization)([\x22']?\s*[:=]\s*[\x22']?)[^\s\x22',}]{6,}",
    ]
    .iter()
    .filter_map(|p| Regex::new(p).ok())
    .collect()
});

static REGISTERED: LazyLock<RwLock<Vec<String>>> = LazyLock::new(|| RwLock::new(Vec::new()));

/// Enregistre une valeur secrète à masquer partout (ignoré si trop courte pour
/// éviter de masquer des mots ordinaires).
pub fn register_secret(value: &str) {
    if value.len() < 8 {
        return;
    }
    if let Ok(mut list) = REGISTERED.write() {
        if !list.iter().any(|v| v == value) {
            list.push(value.to_string());
        }
    }
}

/// Retourne `input` avec tous les secrets connus masqués.
pub fn redact(input: &str) -> String {
    let mut out = input.to_string();
    if let Ok(list) = REGISTERED.read() {
        for secret in list.iter() {
            if out.contains(secret.as_str()) {
                out = out.replace(secret.as_str(), MASK);
            }
        }
    }
    for (i, re) in PATTERNS.iter().enumerate() {
        // Le dernier motif conserve le nom du champ (groupes 1 et 2).
        if i == PATTERNS.len() - 1 {
            out = re
                .replace_all(&out, format!("${{1}}${{2}}{MASK}"))
                .into_owned();
        } else {
            out = re.replace_all(&out, MASK).into_owned();
        }
    }
    out
}

/// `MakeWriter` qui redacte chaque écriture avant de la transmettre.
#[derive(Clone)]
pub struct RedactingMakeWriter<M> {
    inner: M,
}

impl<M> RedactingMakeWriter<M> {
    pub fn new(inner: M) -> Self {
        Self { inner }
    }
}

pub struct RedactingWriter<W: Write> {
    inner: W,
}

impl<W: Write> Write for RedactingWriter<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let text = String::from_utf8_lossy(buf);
        self.inner.write_all(redact(&text).as_bytes())?;
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

impl<'a, M> MakeWriter<'a> for RedactingMakeWriter<M>
where
    M: MakeWriter<'a>,
{
    type Writer = RedactingWriter<M::Writer>;

    fn make_writer(&'a self) -> Self::Writer {
        RedactingWriter {
            inner: self.inner.make_writer(),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::*;

    #[test]
    fn known_patterns() {
        let s = redact("key sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA and hf_BBBBBBBBBBBBBBBBBBBBBBBB");
        assert!(!s.contains("sk-ant"));
        assert!(!s.contains("hf_BBBB"));
        let s = redact("Authorization: Bearer abcdef123456789");
        assert!(!s.contains("abcdef123456789"), "{s}");
        let s = redact(r#"{"api_key": "zzzzzzzzzzzz"}"#);
        assert!(s.contains("api_key"));
        assert!(!s.contains("zzzzzzzzzzzz"), "{s}");
    }

    #[test]
    fn registered_values() {
        register_secret("custom-provider-token-42");
        assert_eq!(redact("t=custom-provider-token-42!"), "t=[REDACTED]!");
        register_secret("short");
        assert_eq!(redact("short"), "short");
    }

    #[derive(Clone, Default)]
    struct Buf(Arc<Mutex<Vec<u8>>>);
    impl Write for Buf {
        fn write(&mut self, b: &[u8]) -> io::Result<usize> {
            self.0
                .lock()
                .map_err(|_| io::Error::other("poison"))?
                .extend_from_slice(b);
            Ok(b.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    /// Échoue si une clé fixture apparaît dans un log tracing.
    #[test]
    fn tracing_logs_never_contain_secrets() {
        let buf = Buf::default();
        let sink = buf.clone();
        let subscriber = tracing_subscriber::fmt()
            .with_writer(RedactingMakeWriter::new(move || sink.clone()))
            .with_ansi(false)
            .finish();
        let key = crate::Secret::new("fixture-secret-value-123456");
        tracing::subscriber::with_default(subscriber, || {
            tracing::info!(
                key = key.expose(),
                "calling provider with sk-proj-ABCDEFGHIJKLMNOPQRSTUV"
            );
        });
        let logged = String::from_utf8(buf.0.lock().expect("lock").clone()).expect("utf8");
        assert!(logged.contains("calling provider"));
        assert!(!logged.contains("fixture-secret-value-123456"), "{logged}");
        assert!(
            !logged.contains("sk-proj-ABCDEFGHIJKLMNOPQRSTUV"),
            "{logged}"
        );
    }
}
