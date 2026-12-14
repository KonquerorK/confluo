//! Type `Secret` : la valeur n'apparaît jamais via `Debug`/`Display`/`Serialize`.

use std::fmt;

use zeroize::Zeroize;

use crate::redact;

/// Secret (clé API, token). Effacé de la mémoire au drop. Enregistré auprès du
/// redacteur global à la création pour être masqué dans tous les logs.
#[derive(Clone)]
pub struct Secret(String);

impl Secret {
    pub fn new(value: impl Into<String>) -> Self {
        let value = value.into();
        redact::register_secret(&value);
        Self(value)
    }

    /// Accès explicite à la valeur (pour construire un en-tête HTTP).
    pub fn expose(&self) -> &str {
        &self.0
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl Drop for Secret {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(***)")
    }
}

impl fmt::Display for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("***")
    }
}

impl PartialEq for Secret {
    fn eq(&self, other: &Self) -> bool {
        use subtle_eq::ct_eq;
        ct_eq(self.0.as_bytes(), other.0.as_bytes())
    }
}

/// Comparaison en temps constant (sans dépendance supplémentaire).
pub mod subtle_eq {
    /// Compare deux tranches en temps constant vis-à-vis du contenu.
    pub fn ct_eq(a: &[u8], b: &[u8]) -> bool {
        if a.len() != b.len() {
            return false;
        }
        let mut diff = 0u8;
        for (x, y) in a.iter().zip(b.iter()) {
            diff |= x ^ y;
        }
        diff == 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn never_printed() {
        let s = Secret::new("sk-supersecretvalue-0001");
        assert_eq!(format!("{s:?}"), "Secret(***)");
        assert_eq!(format!("{s}"), "***");
        assert_eq!(s.expose(), "sk-supersecretvalue-0001");
    }

    #[test]
    fn constant_time_eq() {
        assert!(subtle_eq::ct_eq(b"abc", b"abc"));
        assert!(!subtle_eq::ct_eq(b"abc", b"abd"));
        assert!(!subtle_eq::ct_eq(b"abc", b"ab"));
    }
}
