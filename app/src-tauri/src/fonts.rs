//! Import d'une police personnalisée depuis le disque : lecture du fichier
//! (woff2, woff, ttf, otf) et encodage base64 pour la FontFace API de la vue.
//! La police reste stockée localement (navigateur/WebView), jamais envoyée.

use std::path::Path;

use serde::Serialize;

use crate::error::{CmdError, CmdResult};

/// Taille maximale acceptée pour une police personnalisée.
pub const MAX_FONT_BYTES: u64 = 1_500_000;
/// Extensions de police acceptées.
pub const FONT_EXTENSIONS: &[&str] = &["woff2", "woff", "ttf", "otf"];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FontFile {
    /// Nom lisible (nom du fichier sans extension, tronqué).
    pub name: String,
    /// Contenu encodé en base64 standard.
    pub base64: String,
    pub size_bytes: u64,
}

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Encode des octets en base64 standard avec padding.
pub fn encode_base64(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = chunk.get(1).copied().map(u32::from).unwrap_or(0);
        let b2 = chunk.get(2).copied().map(u32::from).unwrap_or(0);
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(ALPHABET[((n >> 18) & 63) as usize] as char);
        out.push(ALPHABET[((n >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(ALPHABET[((n >> 6) & 63) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(ALPHABET[(n & 63) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

/// Lit et valide une police personnalisée.
pub fn read_font(path: &Path) -> CmdResult<FontFile> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !FONT_EXTENSIONS.contains(&ext.as_str()) {
        return Err(CmdError::invalid(
            "format de police non pris en charge (woff2, woff, ttf, otf)",
        ));
    }
    let meta = std::fs::metadata(path)
        .map_err(|e| CmdError::new("io", format!("police introuvable : {e}")))?;
    if !meta.is_file() {
        return Err(CmdError::invalid("le chemin n'est pas un fichier"));
    }
    if meta.len() == 0 {
        return Err(CmdError::invalid("fichier de police vide"));
    }
    if meta.len() > MAX_FONT_BYTES {
        return Err(CmdError::new(
            "too_large",
            format!(
                "police trop volumineuse (maximum {} Ko)",
                MAX_FONT_BYTES / 1024
            ),
        ));
    }
    let bytes = std::fs::read(path)
        .map_err(|e| CmdError::new("io", format!("lecture impossible : {e}")))?;
    let raw_name = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Police");
    let name: String = raw_name.trim().chars().take(48).collect();
    Ok(FontFile {
        name: if name.is_empty() {
            "Police".to_string()
        } else {
            name
        },
        base64: encode_base64(&bytes),
        size_bytes: meta.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn tmp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("confluo-font-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).expect("tmp");
        d
    }

    #[test]
    fn base64_matches_known_vectors() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"Hello, Confluo!"), "SGVsbG8sIENvbmZsdW8h");
    }

    #[test]
    fn reads_valid_font_and_rejects_others() {
        let dir = tmp_dir("ok");
        let path = dir.join("Ma Police.woff2");
        std::fs::write(&path, b"wOF2-donnees").expect("w");
        let f = read_font(&path).expect("font");
        assert_eq!(f.name, "Ma Police");
        assert_eq!(f.size_bytes, 12);
        assert_eq!(f.base64, encode_base64(b"wOF2-donnees"));
        let _ = std::fs::remove_dir_all(&dir);

        let dir = tmp_dir("bad");
        let txt = dir.join("notes.txt");
        std::fs::write(&txt, b"x").expect("w");
        assert_eq!(read_font(&txt).expect_err("ext").code, "invalid_request");
        let empty = dir.join("vide.ttf");
        std::fs::write(&empty, b"").expect("w");
        assert_eq!(read_font(&empty).expect_err("vide").code, "invalid_request");
        let big = dir.join("enorme.ttf");
        std::fs::write(&big, vec![0u8; (MAX_FONT_BYTES + 1) as usize]).expect("w");
        assert_eq!(read_font(&big).expect_err("taille").code, "too_large");
        assert!(read_font(&dir.join("absent.otf")).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
