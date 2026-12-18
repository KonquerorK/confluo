//! Contexte du mode Code : informations sur le dossier de travail (racine Git,
//! branche), fichiers d'instructions du projet (AGENTS.md, CLAUDE.md…) et
//! fichiers explicitement inclus par l'utilisateur, avec estimation des jetons.
//! Le bloc correspondant est injecté dans le prompt système de l'agent.

use std::path::{Path, PathBuf};

use serde::Serialize;

/// Fichiers d'instructions reconnus, dans l'ordre de priorité.
pub const INSTRUCTION_FILES: &[&str] = &[
    "AGENTS.md",
    "CLAUDE.md",
    ".confluo/instructions.md",
    ".cursorrules",
    ".github/copilot-instructions.md",
];

/// Taille maximale lue par fichier de contexte (le reste est ignoré).
pub const MAX_FILE_BYTES: u64 = 64 * 1024;
/// Budget total de caractères injectés dans le prompt système.
pub const MAX_PROMPT_CHARS: usize = 48_000;
/// Nombre maximal de fichiers inclus pris en compte.
pub const MAX_FILES: usize = 64;
/// Nombre maximal de caractères par fichier dans le prompt.
pub const MAX_PROMPT_FILE_CHARS: usize = 12_000;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContextFile {
    /// Chemin relatif au dossier de travail.
    pub path: String,
    pub size_bytes: u64,
    /// Jetons estimés (≈ 4 caractères par jeton, fichier plafonné).
    pub tokens: u64,
    pub exists: bool,
}

impl ContextFile {
    fn missing(path: &str) -> Self {
        Self {
            path: path.to_string(),
            size_bytes: 0,
            tokens: 0,
            exists: false,
        }
    }
}

fn estimate_tokens(len: usize) -> u64 {
    (len as u64).div_ceil(4)
}

fn normalize_rel(rel: &str) -> String {
    rel.trim()
        .replace('\\', "/")
        .trim_start_matches("./")
        .to_string()
}

fn is_safe_rel(rel: &str) -> bool {
    let r = rel.trim();
    if r.is_empty() || r.starts_with('/') || r.starts_with('\\') || r.contains(':') {
        return false;
    }
    !r.split(['/', '\\']).any(|seg| seg == "..")
}

fn resolve(workspace: &Path, rel: &str) -> Option<PathBuf> {
    if !is_safe_rel(rel) {
        return None;
    }
    let p = workspace.join(rel.trim());
    let canon = crate::paths::canonical(&p).ok()?;
    if !canon.starts_with(workspace) {
        return None;
    }
    Some(canon)
}

/// Informations sur un fichier (relatif au dossier de travail).
pub fn file_info(workspace: &Path, rel: &str) -> ContextFile {
    let path = normalize_rel(rel);
    match resolve(workspace, &path) {
        Some(p) if p.is_file() => {
            let size = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            let read_len = size.min(MAX_FILE_BYTES) as usize;
            ContextFile {
                path,
                size_bytes: size,
                tokens: estimate_tokens(read_len),
                exists: true,
            }
        }
        _ => ContextFile::missing(&path),
    }
}

/// Fichiers d'instructions présents à la racine du projet.
pub fn instructions(workspace: &Path) -> Vec<ContextFile> {
    INSTRUCTION_FILES
        .iter()
        .map(|rel| file_info(workspace, rel))
        .filter(|f| f.exists)
        .collect()
}

/// Informations sur les fichiers inclus par l'utilisateur (dédupliqués).
pub fn included_files(workspace: &Path, files: &[String]) -> Vec<ContextFile> {
    let mut out: Vec<ContextFile> = Vec::new();
    for f in files.iter().take(MAX_FILES) {
        let info = file_info(workspace, f);
        if !out.iter().any(|x| x.path == info.path) {
            out.push(info);
        }
    }
    out
}

/// Racine Git (dossier contenant `.git`) et branche courante.
pub fn git_info(workspace: &Path) -> Option<(PathBuf, Option<String>)> {
    let mut cur = Some(workspace);
    while let Some(dir) = cur {
        let dot = dir.join(".git");
        if dot.is_dir() {
            return Some((dir.to_path_buf(), read_branch(&dot)));
        }
        if dot.is_file() {
            let text = std::fs::read_to_string(&dot).ok()?;
            let rel = text.trim().strip_prefix("gitdir:")?.trim();
            let gitdir = if Path::new(rel).is_absolute() {
                PathBuf::from(rel)
            } else {
                dir.join(rel)
            };
            return Some((dir.to_path_buf(), read_branch(&gitdir)));
        }
        cur = dir.parent();
    }
    None
}

fn read_branch(gitdir: &Path) -> Option<String> {
    let head = std::fs::read_to_string(gitdir.join("HEAD")).ok()?;
    let head = head.trim();
    if let Some(rest) = head.strip_prefix("ref: refs/heads/") {
        return Some(rest.to_string());
    }
    if let Some(rest) = head.strip_prefix("ref:") {
        return Some(rest.trim().trim_start_matches("refs/").to_string());
    }
    // HEAD détachée : court hash.
    Some(head.chars().take(8).collect())
}

fn read_snippet(path: &Path, limit: usize) -> String {
    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(_) => return String::new(),
    };
    let taken = &bytes[..bytes.len().min(MAX_FILE_BYTES as usize)];
    let text = String::from_utf8_lossy(taken);
    let mut out: String = text.chars().take(limit).collect();
    if text.chars().count() > limit {
        out.push_str("\n… (tronqué)");
    }
    out
}

/// Bloc « Project context » injecté dans le prompt système du mode Code
/// (instructions projet puis fichiers inclus). Vide si rien à joindre.
pub fn prompt_block(workspace: &Path, files: &[String]) -> String {
    let mut sections: Vec<String> = Vec::new();
    let mut budget = MAX_PROMPT_CHARS;
    let mut seen: Vec<String> = Vec::new();
    let mut push =
        |label: &str, info: &ContextFile, sections: &mut Vec<String>, budget: &mut usize| {
            if !info.exists || *budget == 0 || seen.iter().any(|p| p == &info.path) {
                return;
            }
            seen.push(info.path.clone());
            let Some(canon) = resolve(workspace, &info.path) else {
                return;
            };
            let limit = MAX_PROMPT_FILE_CHARS.min(*budget);
            let body = read_snippet(&canon, limit);
            if body.trim().is_empty() {
                return;
            }
            *budget = budget.saturating_sub(body.chars().count());
            sections.push(format!("### {label}: {}\n```\n{body}\n```", info.path));
        };
    for ins in instructions(workspace) {
        push("Project instructions", &ins, &mut sections, &mut budget);
    }
    for f in included_files(workspace, files) {
        if instructions(workspace).iter().any(|i| i.path == f.path) {
            continue;
        }
        push("Included file", &f, &mut sections, &mut budget);
    }
    if sections.is_empty() {
        return String::new();
    }
    format!(
        "\n\n## Project context (snapshot read at the start of the task; re-read files with read_file if they may have changed)\n{}",
        sections.join("\n\n")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_ws(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("confluo-ctx-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("dossier");
        crate::paths::canonical(&dir).expect("canon")
    }

    #[test]
    fn detects_git_branch_instructions_and_included_files() {
        let ws = tmp_ws("ok");
        let git = ws.join(".git");
        std::fs::create_dir_all(git.join("refs").join("heads")).expect("git");
        std::fs::write(git.join("HEAD"), "ref: refs/heads/feature/contexte\n").expect("head");
        std::fs::write(ws.join("AGENTS.md"), "# Règles\nToujours tester.\n").expect("agents");
        std::fs::create_dir_all(ws.join("src")).expect("src");
        std::fs::write(ws.join("src").join("lib.rs"), "pub fn f() {}\n").expect("lib");

        let (root, branch) = git_info(&ws).expect("git");
        assert_eq!(root, ws);
        assert_eq!(branch.as_deref(), Some("feature/contexte"));

        let ins = instructions(&ws);
        assert_eq!(ins.len(), 1);
        assert_eq!(ins[0].path, "AGENTS.md");

        let files = included_files(
            &ws,
            &[
                "src\\lib.rs".into(),
                "absent.txt".into(),
                "../evasion".into(),
            ],
        );
        assert_eq!(files.len(), 3);
        assert!(files[0].exists);
        assert_eq!(files[0].path, "src/lib.rs");
        assert!(files[0].tokens > 0);
        assert!(!files[1].exists);
        assert!(!files[2].exists);

        let block = prompt_block(&ws, &["src/lib.rs".into()]);
        assert!(block.contains("Project instructions"));
        assert!(block.contains("Toujours tester."));
        assert!(block.contains("Included file: src/lib.rs"));
        assert!(block.contains("pub fn f() {}"));

        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn git_worktree_file_and_missing_folder() {
        let ws = tmp_ws("wt");
        let real = ws.join("realgit");
        std::fs::create_dir_all(&real).expect("real");
        std::fs::write(real.join("HEAD"), "0123456789abcdef\n").expect("head");
        std::fs::write(ws.join(".git"), "gitdir: realgit\n").expect("dotgit");
        let (_, branch) = git_info(&ws).expect("git");
        assert_eq!(branch.as_deref(), Some("01234567"));

        let empty = tmp_ws("empty");
        assert!(git_info(&empty).is_none());
        assert!(instructions(&empty).is_empty());
        assert!(prompt_block(&empty, &["x.txt".into()]).is_empty());
        let _ = std::fs::remove_dir_all(&ws);
        let _ = std::fs::remove_dir_all(&empty);
    }
}
