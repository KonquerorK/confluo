//! Normalisation des chemins Windows : `std::fs::canonicalize` renvoie un
//! chemin verbatim préfixé `\\?\` (ex. `\\?\C:\projets\x`) qu'il ne faut ni
//! afficher ni stocker. Tous les chemins canoniques du backend passent ici.

use std::path::{Path, PathBuf};

/// Retire le préfixe verbatim `\\?\` (et convertit `\\?\UNC\serveur\partage`
/// en `\\serveur\partage`). Sans effet sur les autres chemins.
pub fn strip_verbatim(path: &Path) -> PathBuf {
    PathBuf::from(clean_str(&path.to_string_lossy()))
}

/// Même normalisation sur une chaîne (chemins déjà stockés en base, tags `ws:`…).
pub fn clean_str(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.to_string()
    }
}

/// Chemin canonique normalisé (absolu, liens résolus, sans préfixe `\\?\`).
pub fn canonical(path: &Path) -> std::io::Result<PathBuf> {
    std::fs::canonicalize(path).map(|p| strip_verbatim(&p))
}

/// Affichage d'un chemin sans préfixe verbatim.
pub fn display_path(path: &Path) -> String {
    clean_str(&path.to_string_lossy())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_verbatim_prefixes() {
        assert_eq!(clean_str(r"\\?\C:\projets\app"), r"C:\projets\app");
        assert_eq!(
            clean_str(r"\\?\UNC\serveur\partage\modele.gguf"),
            r"\\serveur\partage\modele.gguf"
        );
        assert_eq!(clean_str(r"C:\projets\app"), r"C:\projets\app");
        assert_eq!(clean_str("/home/user/app"), "/home/user/app");
        assert_eq!(
            strip_verbatim(Path::new(r"\\?\D:\data\x.gguf")),
            PathBuf::from(r"D:\data\x.gguf")
        );
    }

    #[test]
    fn canonical_path_has_no_verbatim_prefix() {
        let dir = std::env::temp_dir().join(format!("confluo-paths-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("tmp");
        let canon = canonical(&dir).expect("canon");
        let shown = display_path(&canon);
        assert!(
            !shown.starts_with(r"\\?\"),
            "préfixe verbatim restant : {shown}"
        );
        assert!(canon.is_dir());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
