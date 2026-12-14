//! Emplacements des données, partagés par la CLI et l'app.

use std::path::{Path, PathBuf};

/// Variable d'environnement qui remplace le dossier de données.
pub const DATA_DIR_ENV: &str = "CONFLUO_DATA_DIR";

/// Dossier de données : `CONFLUO_DATA_DIR` si définie, sinon le dossier
/// applicatif local du système (Windows : `%LOCALAPPDATA%\Lavaley\Confluo\data`).
pub fn default_data_dir() -> PathBuf {
    resolve_data_dir(std::env::var_os(DATA_DIR_ENV).map(PathBuf::from))
}

fn resolve_data_dir(override_dir: Option<PathBuf>) -> PathBuf {
    if let Some(dir) = override_dir.filter(|d| !d.as_os_str().is_empty()) {
        return dir;
    }
    directories::ProjectDirs::from("dev", "Lavaley", "Confluo")
        .map(|d| d.data_local_dir().to_path_buf())
        .unwrap_or_else(|| PathBuf::from(".confluo"))
}

/// Chemin de la base SQLite dans un dossier de données.
pub fn db_path(data_dir: &Path) -> PathBuf {
    data_dir.join("confluo.db")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn override_wins() {
        assert_eq!(
            resolve_data_dir(Some(PathBuf::from("x"))),
            PathBuf::from("x")
        );
        assert_ne!(resolve_data_dir(Some(PathBuf::new())), PathBuf::new());
        assert!(db_path(Path::new("d")).ends_with("confluo.db"));
    }
}
