//! Points de contrôle du mode Code : avant chaque tour d'édition, copie des
//! fichiers qui vont être touchés (contenu et existence) ; restauration
//! ultérieure à la demande (« Revenir à ce point »). Fonctionne avec ou sans
//! dépôt Git, sans jamais committer ni modifier l'index.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::code::resolve_in_workspace;

/// Un fichier tel qu'il était au moment du point de contrôle.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointFile {
    /// Chemin relatif au dossier de travail (séparateurs d'origine).
    pub path: String,
    /// `false` si le fichier n'existait pas (sa restauration le supprime).
    pub existed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Checkpoint {
    pub id: String,
    pub conversation_id: String,
    pub created_at: String,
    /// Libellé court affiché dans l'interface (« Avant modification de 2 fichiers »).
    pub label: String,
    pub files: Vec<CheckpointFile>,
}

/// Racine des points de contrôle dans le dossier de données de l'application.
pub fn root(data_dir: &Path) -> PathBuf {
    data_dir.join("code_checkpoints")
}

/// Nom de dossier sûr pour un identifiant de conversation.
fn dir_safe(s: &str) -> String {
    let cleaned: String = s
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "conversation".into()
    } else {
        cleaned
    }
}

fn conv_dir(data_dir: &Path, conversation_id: &str) -> PathBuf {
    root(data_dir).join(dir_safe(conversation_id))
}

fn manifest_path(dir: &Path) -> PathBuf {
    dir.join("manifest.json")
}

/// Crée un point de contrôle pour les fichiers listés (chemins relatifs au
/// dossier de travail). Les chemins invalides (hors dossier) sont ignorés.
pub fn create(
    data_dir: &Path,
    conversation_id: &str,
    workspace: &Path,
    rel_paths: &[String],
    label: &str,
) -> Result<Checkpoint, String> {
    let id = uuid::Uuid::now_v7().simple().to_string();
    let dir = conv_dir(data_dir, conversation_id).join(&id);
    std::fs::create_dir_all(&dir).map_err(|e| format!("point de contrôle : {e}"))?;
    let mut files: Vec<CheckpointFile> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for rel in rel_paths {
        let rel = rel.trim();
        if rel.is_empty() || seen.iter().any(|s| s == rel) {
            continue;
        }
        let Ok(abs) = resolve_in_workspace(workspace, rel) else {
            continue;
        };
        if abs.is_dir() {
            continue;
        }
        seen.push(rel.to_string());
        let existed = abs.is_file();
        if existed {
            let dest = dir.join("files").join(rel);
            if let Some(parent) = dest.parent() {
                std::fs::create_dir_all(parent).map_err(|e| format!("point de contrôle : {e}"))?;
            }
            std::fs::copy(&abs, &dest).map_err(|e| format!("copie de {rel} : {e}"))?;
        }
        files.push(CheckpointFile {
            path: rel.to_string(),
            existed,
        });
    }
    let cp = Checkpoint {
        id,
        conversation_id: conversation_id.to_string(),
        created_at: confluo_store::db::now(),
        label: label.to_string(),
        files,
    };
    let manifest = serde_json::to_string_pretty(&cp).map_err(|e| e.to_string())?;
    std::fs::write(manifest_path(&dir), manifest)
        .map_err(|e| format!("point de contrôle : {e}"))?;
    Ok(cp)
}

/// Points de contrôle d'une conversation, du plus ancien au plus récent.
pub fn list(data_dir: &Path, conversation_id: &str) -> Vec<Checkpoint> {
    let dir = conv_dir(data_dir, conversation_id);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut out: Vec<Checkpoint> = entries
        .flatten()
        .filter(|e| e.path().is_dir())
        .filter_map(|e| std::fs::read_to_string(manifest_path(&e.path())).ok())
        .filter_map(|raw| serde_json::from_str::<Checkpoint>(&raw).ok())
        .collect();
    out.sort_by(|a, b| a.created_at.cmp(&b.created_at).then(a.id.cmp(&b.id)));
    out
}

/// Restaure les fichiers d'un point de contrôle dans le dossier de travail.
/// Un fichier qui n'existait pas au moment du point est supprimé s'il existe.
pub fn restore(
    data_dir: &Path,
    conversation_id: &str,
    workspace: &Path,
    checkpoint_id: &str,
) -> Result<Checkpoint, String> {
    let id = dir_safe(checkpoint_id);
    let dir = conv_dir(data_dir, conversation_id).join(&id);
    let raw = std::fs::read_to_string(manifest_path(&dir))
        .map_err(|_| "point de contrôle introuvable".to_string())?;
    let cp: Checkpoint =
        serde_json::from_str(&raw).map_err(|e| format!("point de contrôle illisible : {e}"))?;
    for f in &cp.files {
        let abs = resolve_in_workspace(workspace, &f.path)
            .map_err(|e| format!("{} : {}", f.path, e.message))?;
        if f.existed {
            let src = dir.join("files").join(&f.path);
            if !src.is_file() {
                return Err(format!("copie de sauvegarde manquante pour {}", f.path));
            }
            if let Some(parent) = abs.parent() {
                std::fs::create_dir_all(parent).map_err(|e| format!("restauration : {e}"))?;
            }
            std::fs::copy(&src, &abs).map_err(|e| format!("restauration de {} : {e}", f.path))?;
        } else if abs.is_file() {
            std::fs::remove_file(&abs).map_err(|e| format!("suppression de {} : {e}", f.path))?;
        }
    }
    Ok(cp)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("confluo-checkpoint-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("ws")).expect("dossier");
        crate::paths::canonical(&dir).expect("canon")
    }

    #[test]
    fn snapshot_and_restore_bring_files_back() {
        let base = tmp("restore");
        let ws = base.join("ws");
        let data = base.join("data");
        std::fs::create_dir_all(ws.join("src")).expect("src");
        std::fs::write(ws.join("src/a.rs"), "avant\n").expect("write");
        let cp = create(
            &data,
            "conv-1",
            &ws,
            &["src/a.rs".into(), "src/new.rs".into(), "../evasion".into()],
            "Avant modification de 2 fichiers",
        )
        .expect("checkpoint");
        assert_eq!(cp.files.len(), 2);
        assert!(cp.files[0].existed);
        assert!(!cp.files[1].existed);

        std::fs::write(ws.join("src/a.rs"), "après\n").expect("write");
        std::fs::write(ws.join("src/new.rs"), "créé\n").expect("write");
        let listed = list(&data, "conv-1");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, cp.id);

        let restored = restore(&data, "conv-1", &ws, &cp.id).expect("restore");
        assert_eq!(restored.files.len(), 2);
        assert_eq!(
            std::fs::read_to_string(ws.join("src/a.rs")).expect("lire"),
            "avant\n"
        );
        assert!(!ws.join("src/new.rs").exists());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn unknown_checkpoint_is_an_error() {
        let base = tmp("unknown");
        let err = restore(&base.join("data"), "conv", &base.join("ws"), "inconnu");
        assert!(err.is_err());
        assert!(list(&base.join("data"), "conv").is_empty());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn list_is_scoped_to_conversation_and_ordered() {
        let base = tmp("scope");
        let ws = base.join("ws");
        let data = base.join("data");
        std::fs::write(ws.join("f.txt"), "x").expect("write");
        let first = create(&data, "c1", &ws, &["f.txt".into()], "un").expect("cp1");
        let second = create(&data, "c1", &ws, &["f.txt".into()], "deux").expect("cp2");
        create(&data, "c2", &ws, &["f.txt".into()], "autre").expect("cp3");
        let listed = list(&data, "c1");
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].id, first.id);
        assert_eq!(listed[1].id, second.id);
        assert_eq!(list(&data, "c2").len(), 1);
        let _ = std::fs::remove_dir_all(&base);
    }
}
