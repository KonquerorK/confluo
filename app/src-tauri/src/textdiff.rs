//! Diff de lignes pour le mode Code : compte les lignes ajoutées/retirées et
//! produit un diff unifié compact (lignes de contexte ± 3) affiché dans la
//! vue diff et transmis au modèle pour les éditions ciblées.

/// Résultat d'un diff de lignes.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct LineDiff {
    pub added: usize,
    pub removed: usize,
    /// Diff unifié (en-têtes `@@ -a,b +c,d @@`), tronqué au-delà de `MAX_DIFF_CHARS`.
    pub unified: String,
}

const CONTEXT: usize = 3;
const MAX_DIFF_CHARS: usize = 6_000;
/// Au-delà de ce produit (lignes anciennes × lignes nouvelles), le diff ligne
/// à ligne est abandonné au profit d'un remplacement complet.
const MAX_CELLS: usize = 4_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Op {
    Equal,
    Delete,
    Insert,
}

/// Diff unifié entre deux contenus texte (séparateur `\n`, CR ignoré).
pub fn line_diff(old: &str, new: &str) -> LineDiff {
    if old == new {
        return LineDiff::default();
    }
    let old_lines: Vec<&str> = split_lines(old);
    let new_lines: Vec<&str> = split_lines(new);
    let ops = ops(&old_lines, &new_lines);
    let added = ops.iter().filter(|o| **o == Op::Insert).count();
    let removed = ops.iter().filter(|o| **o == Op::Delete).count();
    let unified = render(&old_lines, &new_lines, &ops);
    LineDiff {
        added,
        removed,
        unified,
    }
}

fn split_lines(s: &str) -> Vec<&str> {
    if s.is_empty() {
        return Vec::new();
    }
    s.lines().map(|l| l.trim_end_matches('\r')).collect()
}

fn ops(old: &[&str], new: &[&str]) -> Vec<Op> {
    // LCS par programmation dynamique ; repli « tout remplacer » si trop gros.
    if old.len().saturating_mul(new.len()) > MAX_CELLS {
        let mut out = vec![Op::Delete; old.len()];
        out.extend(std::iter::repeat_n(Op::Insert, new.len()));
        return out;
    }
    let n = old.len();
    let m = new.len();
    let cols = m + 1;
    let mut lcs = vec![0u32; (n + 1) * cols];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            lcs[i * cols + j] = if old[i] == new[j] {
                lcs[(i + 1) * cols + j + 1] + 1
            } else {
                lcs[(i + 1) * cols + j].max(lcs[i * cols + j + 1])
            };
        }
    }
    let mut out = Vec::with_capacity(n + m);
    let (mut i, mut j) = (0, 0);
    while i < n && j < m {
        if old[i] == new[j] {
            out.push(Op::Equal);
            i += 1;
            j += 1;
        } else if lcs[(i + 1) * cols + j] >= lcs[i * cols + j + 1] {
            out.push(Op::Delete);
            i += 1;
        } else {
            out.push(Op::Insert);
            j += 1;
        }
    }
    out.extend(std::iter::repeat_n(Op::Delete, n - i));
    out.extend(std::iter::repeat_n(Op::Insert, m - j));
    out
}

/// Regroupe les changements en hunks avec `CONTEXT` lignes de contexte.
fn render(old: &[&str], new: &[&str], ops: &[Op]) -> String {
    let mut out = String::new();
    let mut idx = 0usize;
    while idx < ops.len() {
        if ops[idx] == Op::Equal {
            idx += 1;
            continue;
        }
        // Début d'un changement : recule de CONTEXT lignes égales.
        let mut start = idx;
        let mut back = 0;
        while start > 0 && ops[start - 1] == Op::Equal && back < CONTEXT {
            start -= 1;
            back += 1;
        }
        // Avance jusqu'à la fin du changement, en absorbtant les égalités
        // séparant deux changements proches.
        let mut end = idx;
        loop {
            while end < ops.len() && ops[end] != Op::Equal {
                end += 1;
            }
            let mut look = end;
            let mut equal_run = 0;
            while look < ops.len() && ops[look] == Op::Equal {
                look += 1;
                equal_run += 1;
            }
            if look < ops.len() && equal_run <= CONTEXT * 2 {
                end = look;
            } else {
                break;
            }
        }
        let tail = CONTEXT.min(ops.len() - end);
        let end = end + tail;
        // Curseurs de lecture dans l'ancien et le nouveau texte.
        let mut cursor_old = 0usize;
        let mut cursor_new = 0usize;
        for op in ops.iter().take(start) {
            match op {
                Op::Equal => {
                    cursor_old += 1;
                    cursor_new += 1;
                }
                Op::Delete => cursor_old += 1,
                Op::Insert => cursor_new += 1,
            }
        }
        let (mut old_count, mut new_count) = (0usize, 0usize);
        let mut body = String::new();
        for op in &ops[start..end] {
            match op {
                Op::Equal => {
                    body.push(' ');
                    body.push_str(old[cursor_old]);
                    body.push('\n');
                    cursor_old += 1;
                    cursor_new += 1;
                    old_count += 1;
                    new_count += 1;
                }
                Op::Delete => {
                    body.push('-');
                    body.push_str(old[cursor_old]);
                    body.push('\n');
                    cursor_old += 1;
                    old_count += 1;
                }
                Op::Insert => {
                    body.push('+');
                    body.push_str(new[cursor_new]);
                    body.push('\n');
                    cursor_new += 1;
                    new_count += 1;
                }
            }
        }
        out.push_str(&format!(
            "@@ -{},{} +{},{} @@\n{}",
            old_first(start, ops),
            old_count,
            new_first(start, ops),
            new_count,
            body
        ));
        if out.chars().count() > MAX_DIFF_CHARS {
            let mut cut = MAX_DIFF_CHARS;
            while cut > 0 && !out.is_char_boundary(cut) {
                cut -= 1;
            }
            out.truncate(cut);
            out.push_str("\n… (diff tronqué)");
            break;
        }
        idx = end;
    }
    out
}

/// Première ligne (1-indexée) de l'ancien fichier touchée par le hunk.
fn old_first(start: usize, ops: &[Op]) -> usize {
    ops[..start].iter().filter(|o| **o != Op::Insert).count() + 1
}

/// Première ligne (1-indexée) du nouveau fichier touchée par le hunk.
fn new_first(start: usize, ops: &[Op]) -> usize {
    ops[..start].iter().filter(|o| **o != Op::Delete).count() + 1
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identical_texts_produce_no_diff() {
        let d = line_diff("a\nb\n", "a\nb\n");
        assert_eq!((d.added, d.removed), (0, 0));
        assert!(d.unified.is_empty());
    }

    #[test]
    fn counts_added_and_removed_lines() {
        let d = line_diff("un\ndeux\ntrois\n", "un\nDEUX\ntrois\nquatre\n");
        assert_eq!(d.removed, 1);
        assert_eq!(d.added, 2);
        assert!(d.unified.contains("-deux"));
        assert!(d.unified.contains("+DEUX"));
        assert!(d.unified.contains("+quatre"));
        assert!(d.unified.contains(" un"));
        assert!(d.unified.starts_with("@@ -1,3 +1,4 @@"));
    }

    #[test]
    fn new_file_is_all_additions() {
        let d = line_diff("", "a\nb\n");
        assert_eq!((d.added, d.removed), (2, 0));
        assert!(d.unified.contains("+a"));
        assert!(!d.unified.lines().any(|l| l.starts_with('-')));
    }

    #[test]
    fn separate_hunks_when_far_apart() {
        let old: String = (1..=40).map(|i| format!("l{i}\n")).collect();
        let mut lines: Vec<String> = (1..=40).map(|i| format!("l{i}")).collect();
        lines[0] = "X".into();
        lines[39] = "Y".into();
        let new = lines.join("\n");
        let d = line_diff(&old, &new);
        assert_eq!(d.removed, 2);
        assert_eq!(d.added, 2);
        assert_eq!(d.unified.matches("@@ ").count(), 2);
    }

    #[test]
    fn huge_files_fall_back_to_full_replacement() {
        let old: String = (0..3000).map(|i| format!("a{i}\n")).collect();
        let new: String = (0..3000).map(|i| format!("b{i}\n")).collect();
        let d = line_diff(&old, &new);
        assert_eq!(d.removed, 3000);
        assert_eq!(d.added, 3000);
        assert!(d.unified.contains("(diff tronqué)"));
    }
}
