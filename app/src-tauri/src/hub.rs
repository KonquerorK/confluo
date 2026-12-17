//! Import de modèles GGUF depuis Hugging Face, via Ollama.
//!
//! Ollama sait tirer directement un dépôt GGUF du Hub : `hf.co/<user>/<repo>:<quant>`.
//! Confluo interroge l'API publique du Hub pour chercher les dépôts et lister
//! les fichiers `.gguf` (taille, quantification), puis pilote `POST /api/pull`
//! de la source Ollama en relayant la progression (NDJSON) au frontend.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use confluo_providers::http;
use futures::StreamExt;
use reqwest::header::HeaderMap;
use serde::Serialize;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::error::{CmdError, CmdResult};

const HUB: &str = "https://huggingface.co";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HfRepo {
    pub id: String,
    pub downloads: u64,
    pub likes: u64,
    pub updated: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GgufFile {
    /// Chemin du (premier) fichier dans le dépôt.
    pub path: String,
    /// Taille totale (somme des parties pour un GGUF découpé).
    pub size: u64,
    pub quant: Option<String>,
    /// Nom à tirer avec Ollama (`hf.co/<repo>:<quant>`).
    pub ollama_name: String,
    /// Toutes les parties du GGUF découpé, la principale d'abord.
    #[serde(default)]
    pub parts: Vec<String>,
}

/// Ligne de progression d'un pull Ollama.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullProgress {
    pub pull_id: String,
    pub status: String,
    pub total: Option<u64>,
    pub completed: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullDone {
    pub pull_id: String,
    pub name: String,
    pub error: Option<CmdError>,
}

fn valid_part(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 96
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && !s.starts_with('.')
}

/// Normalise une saisie en `user/repo` : accepte `user/repo`, une URL du Hub
/// (`https://huggingface.co/user/repo/...`) ou un nom Ollama (`hf.co/user/repo:Q4_K_M`).
pub fn parse_repo(input: &str) -> Option<String> {
    let s = input.trim();
    let s = s
        .strip_prefix("https://")
        .or_else(|| s.strip_prefix("http://"))
        .unwrap_or(s);
    let s = s
        .strip_prefix("huggingface.co/")
        .or_else(|| s.strip_prefix("hf.co/"))
        .or_else(|| s.strip_prefix("www.huggingface.co/"))
        .unwrap_or(s);
    let mut parts = s.split('/');
    let user = parts.next()?;
    let repo = parts.next()?.split(':').next()?;
    (valid_part(user) && valid_part(repo)).then(|| format!("{user}/{repo}"))
}

/// Quantification déduite du nom de fichier (`…-Q4_K_M.gguf` → `Q4_K_M`).
pub fn quant_of(file: &str) -> Option<String> {
    let name = file.rsplit('/').next().unwrap_or(file);
    let stem = name
        .strip_suffix(".gguf")
        .or_else(|| name.strip_suffix(".GGUF"))?;
    stem.split(['-', '.'])
        .rev()
        .map(str::to_ascii_uppercase)
        .find(|t| is_quant(t))
}

fn is_quant(t: &str) -> bool {
    if matches!(t, "F16" | "BF16" | "F32" | "FP16") {
        return true;
    }
    let rest = t.strip_prefix('I').unwrap_or(t);
    let Some(rest) = rest.strip_prefix('Q') else {
        return false;
    };
    let mut chars = rest.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_digit())
        && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Partie d'un GGUF découpé (`-00002-of-00003`) autre que la première.
fn is_extra_part(path: &str) -> bool {
    let stem = path.trim_end_matches(".gguf");
    let Some((left, total)) = stem.rsplit_once("-of-") else {
        return false;
    };
    let index = left.rsplit('-').next().unwrap_or_default();
    total.chars().all(|c| c.is_ascii_digit())
        && index.chars().all(|c| c.is_ascii_digit())
        && index.trim_start_matches('0') != "1"
}

/// Analyse la réponse `GET /api/models/<repo>/tree/main?recursive=true`.
pub fn gguf_files(repo: &str, tree: &Value) -> Vec<GgufFile> {
    struct Group {
        file: GgufFile,
        parts: Vec<String>,
    }
    let mut by_quant: BTreeMap<String, Group> = BTreeMap::new();
    for entry in tree.as_array().into_iter().flatten() {
        if entry["type"] != "file" {
            continue;
        }
        let Some(path) = entry["path"].as_str() else {
            continue;
        };
        let lower = path.to_ascii_lowercase();
        // Projecteurs multimodaux : pas sélectionnables comme modèle de chat.
        if !lower.ends_with(".gguf") || lower.contains("mmproj") {
            continue;
        }
        let size = entry["lfs"]["size"]
            .as_u64()
            .or_else(|| entry["size"].as_u64())
            .unwrap_or(0);
        let quant = quant_of(path);
        let key = quant.clone().unwrap_or_else(|| path.to_string());
        let group = by_quant.entry(key).or_insert_with(|| Group {
            file: GgufFile {
                path: path.to_string(),
                size: 0,
                ollama_name: match &quant {
                    Some(q) => format!("hf.co/{repo}:{q}"),
                    None => format!("hf.co/{repo}"),
                },
                quant,
                parts: Vec::new(),
            },
            parts: Vec::new(),
        });
        group.file.size += size;
        group.parts.push(path.to_string());
        if !is_extra_part(path) && is_extra_part(&group.file.path) {
            group.file.path = path.to_string();
        }
    }
    let mut out: Vec<GgufFile> = by_quant
        .into_values()
        .map(|g| {
            let mut parts = g.parts;
            parts.sort();
            if let Some(pos) = parts.iter().position(|p| p == &g.file.path) {
                let main = parts.remove(pos);
                parts.insert(0, main);
            }
            let mut file = g.file;
            if parts.is_empty() {
                parts.push(file.path.clone());
            }
            file.parts = parts;
            file
        })
        .collect();
    out.sort_by_key(|f| f.size);
    out
}

pub fn parse_search(v: &Value) -> Vec<HfRepo> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| {
            let id = m["id"].as_str().or_else(|| m["modelId"].as_str())?;
            parse_repo(id)?;
            Some(HfRepo {
                id: id.to_string(),
                downloads: m["downloads"].as_u64().unwrap_or(0),
                likes: m["likes"].as_u64().unwrap_or(0),
                updated: m["lastModified"].as_str().map(str::to_string),
            })
        })
        .collect()
}

/// Encodage d'URL minimal (RFC 3986, caractères non réservés conservés).
fn encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn client() -> CmdResult<reqwest::Client> {
    Ok(http::client(HeaderMap::new())?)
}

async fn get_json(url: &str) -> CmdResult<Value> {
    let resp = client()?.get(url).send().await.map_err(http::map_reqwest)?;
    let resp = http::check(resp).await?;
    resp.json::<Value>()
        .await
        .map_err(|e| CmdError::new("upstream", format!("réponse du Hub illisible : {e}")))
}

pub async fn search(query: &str) -> CmdResult<Vec<HfRepo>> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    if let Some(repo) = parse_repo(q).filter(|_| q.contains('/')) {
        // Saisie directe d'un dépôt : on le renvoie tel quel (validé par `files`).
        return Ok(vec![HfRepo {
            id: repo,
            downloads: 0,
            likes: 0,
            updated: None,
        }]);
    }
    let url = format!(
        "{HUB}/api/models?search={}&filter=gguf&sort=downloads&direction=-1&limit=20",
        encode(q)
    );
    Ok(parse_search(&get_json(&url).await?))
}

pub async fn files(repo: &str) -> CmdResult<Vec<GgufFile>> {
    let repo = parse_repo(repo)
        .ok_or_else(|| CmdError::invalid("dépôt invalide (attendu : utilisateur/dépôt)"))?;
    let url = format!("{HUB}/api/models/{repo}/tree/main?recursive=true");
    Ok(gguf_files(&repo, &get_json(&url).await?))
}

/// Interprète une ligne NDJSON de `/api/pull`.
pub fn parse_pull_line(pull_id: &str, line: &str) -> Option<Result<PullProgress, CmdError>> {
    let v: Value = serde_json::from_str(line.trim()).ok()?;
    if let Some(e) = v["error"].as_str() {
        return Some(Err(CmdError::new("upstream", e.to_string())));
    }
    Some(Ok(PullProgress {
        pull_id: pull_id.to_string(),
        status: v["status"].as_str().unwrap_or_default().to_string(),
        total: v["total"].as_u64(),
        completed: v["completed"].as_u64(),
    }))
}

/// Tire `name` sur l'instance Ollama `base_url` ; `on_progress` reçoit chaque étape.
pub async fn pull(
    base_url: &str,
    name: &str,
    pull_id: &str,
    cancel: CancellationToken,
    on_progress: impl Fn(PullProgress),
) -> CmdResult<()> {
    if !name.starts_with("hf.co/") || parse_repo(name).is_none() {
        return Err(CmdError::invalid("nom de modèle Hugging Face invalide"));
    }
    // Pas de délai de lecture : un gros fichier peut rester longtemps sur une étape.
    let client = reqwest::Client::builder()
        .connect_timeout(http::CONNECT_TIMEOUT)
        .user_agent(http::user_agent())
        .build()
        .map_err(http::map_reqwest)?;
    let resp = client
        .post(http::join(base_url, "/api/pull"))
        .json(&json!({ "model": name, "stream": true }))
        .send()
        .await
        .map_err(http::map_reqwest)?;
    let resp = http::check(resp).await?;
    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();
    let mut success = false;
    loop {
        let chunk = tokio::select! {
            _ = cancel.cancelled() => return Err(CmdError::new("cancelled", "téléchargement annulé")),
            c = stream.next() => c,
        };
        let Some(chunk) = chunk else { break };
        buf.extend_from_slice(&chunk.map_err(http::map_reqwest)?);
        while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = buf.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&line);
            match parse_pull_line(pull_id, &line) {
                Some(Ok(p)) => {
                    success |= p.status == "success";
                    on_progress(p);
                }
                Some(Err(e)) => return Err(e),
                None => {}
            }
        }
    }
    if success {
        Ok(())
    } else {
        Err(CmdError::new(
            "upstream",
            "le téléchargement s'est interrompu",
        ))
    }
}

// ---------- ModelScope ----------

const MODELSCOPE: &str = "https://www.modelscope.cn";

fn json_str<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .find_map(|k| v.get(*k).and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn json_u64(v: &Value, keys: &[&str]) -> u64 {
    keys.iter()
        .find_map(|k| v.get(*k).and_then(Value::as_u64))
        .unwrap_or(0)
}

/// Normalise un identifiant de dépôt ModelScope (`owner/name`).
pub fn parse_modelscope_repo(input: &str) -> Option<String> {
    let s = input.trim();
    let s = s
        .strip_prefix("https://")
        .or_else(|| s.strip_prefix("http://"))
        .unwrap_or(s);
    let s = s
        .strip_prefix("www.modelscope.cn/")
        .or_else(|| s.strip_prefix("modelscope.cn/"))
        .unwrap_or(s);
    let s = s
        .strip_prefix("models/")
        .or_else(|| s.strip_prefix("model/"))
        .unwrap_or(s);
    let mut parts = s.split('/');
    let owner = parts.next()?;
    let name = parts.next()?;
    (valid_part(owner) && valid_part(name)).then(|| format!("{owner}/{name}"))
}

/// Analyse la réponse de recherche ModelScope (`Data.Models`).
pub fn parse_modelscope_search(v: &Value) -> Vec<HfRepo> {
    let arr = v
        .pointer("/Data/Models")
        .or_else(|| v.pointer("/data/models"))
        .or_else(|| v.pointer("/Data/models"))
        .and_then(Value::as_array);
    arr.into_iter()
        .flatten()
        .filter_map(|m| {
            let raw = json_str(m, &["Path", "path", "ModelId", "model_id", "Id"])?;
            let id = parse_modelscope_repo(raw)?;
            Some(HfRepo {
                id,
                downloads: json_u64(m, &["Downloads", "downloads"]),
                likes: json_u64(m, &["Likes", "likes", "Stars", "stars"]),
                updated: json_str(m, &["LastUpdatedTime", "last_updated_time", "GmtModified"])
                    .map(str::to_string),
            })
        })
        .collect()
}

/// Convertit la liste de fichiers ModelScope (`Data.Files`) au format arbre HF.
pub fn modelscope_tree(v: &Value) -> Value {
    let arr = v
        .pointer("/Data/Files")
        .or_else(|| v.pointer("/data/files"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let entries: Vec<Value> = arr
        .iter()
        .filter_map(|f| {
            let path = json_str(f, &["Path", "path"])?;
            let kind = json_str(f, &["Type", "type"]).unwrap_or("blob");
            if kind == "tree" || kind == "dir" {
                return None;
            }
            let size = json_u64(f, &["Size", "size"]);
            Some(json!({"type": "file", "path": path, "size": size}))
        })
        .collect();
    Value::Array(entries)
}

pub async fn modelscope_search(query: &str) -> CmdResult<Vec<HfRepo>> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    if let Some(repo) = parse_modelscope_repo(q).filter(|_| q.contains('/')) {
        return Ok(vec![HfRepo {
            id: repo,
            downloads: 0,
            likes: 0,
            updated: None,
        }]);
    }
    let resp = client()?
        .post(format!("{MODELSCOPE}/api/v1/dolphin/models"))
        .json(&json!({
            "PageSize": 20,
            "PageNumber": 1,
            "SortBy": "Default",
            "Target": "",
            "SingleCriterion": [],
            "Name": q
        }))
        .send()
        .await
        .map_err(http::map_reqwest)?;
    let resp = http::check(resp).await?;
    let v: Value = resp
        .json()
        .await
        .map_err(|e| CmdError::new("upstream", format!("réponse ModelScope illisible : {e}")))?;
    Ok(parse_modelscope_search(&v))
}

pub async fn modelscope_files(repo: &str) -> CmdResult<Vec<GgufFile>> {
    let repo = parse_modelscope_repo(repo).ok_or_else(|| {
        CmdError::invalid("dépôt ModelScope invalide (attendu : propriétaire/nom)")
    })?;
    let url =
        format!("{MODELSCOPE}/api/v1/models/{repo}/repo/files?Revision=master&Recursive=true");
    let v = get_json(&url).await?;
    Ok(gguf_files(&repo, &modelscope_tree(&v)))
}

/// Recherche unifiée : `source` = `huggingface` (défaut) ou `modelscope`.
pub async fn search_source(source: &str, query: &str) -> CmdResult<Vec<HfRepo>> {
    match source {
        "modelscope" => modelscope_search(query).await,
        "huggingface" | "hf" | "" => search(query).await,
        other => Err(CmdError::invalid(format!("source inconnue : {other}"))),
    }
}

/// Liste des fichiers GGUF d'un dépôt selon la source.
pub async fn files_source(source: &str, repo: &str) -> CmdResult<Vec<GgufFile>> {
    match source {
        "modelscope" => modelscope_files(repo).await,
        "huggingface" | "hf" | "" => files(repo).await,
        other => Err(CmdError::invalid(format!("source inconnue : {other}"))),
    }
}

// ---------- Ollama (modèles installés) ----------

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OllamaModel {
    pub name: String,
    pub size: u64,
    pub modified_at: Option<String>,
    pub family: Option<String>,
    pub parameter_size: Option<String>,
    pub quantization: Option<String>,
}

pub fn parse_ollama_tags(v: &Value) -> Vec<OllamaModel> {
    v["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| {
            let name = m["name"].as_str().or_else(|| m["model"].as_str())?.trim();
            if name.is_empty() {
                return None;
            }
            Some(OllamaModel {
                name: name.to_string(),
                size: m["size"].as_u64().unwrap_or(0),
                modified_at: m["modified_at"].as_str().map(str::to_string),
                family: m["details"]["family"].as_str().map(str::to_string),
                parameter_size: m["details"]["parameter_size"].as_str().map(str::to_string),
                quantization: m["details"]["quantization_level"]
                    .as_str()
                    .map(str::to_string),
            })
        })
        .collect()
}

/// Modèles déjà installés dans Ollama (`GET /api/tags`).
pub async fn ollama_tags(base_url: &str) -> CmdResult<Vec<OllamaModel>> {
    let url = http::join(base_url, "/api/tags");
    Ok(parse_ollama_tags(&get_json(&url).await?))
}

// ---------- LM Studio (modèles déjà installés) ----------

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalGguf {
    pub path: String,
    pub name: String,
    pub size: u64,
}

/// Dossiers où LM Studio range ses modèles GGUF.
pub fn lmstudio_dirs(home: &Path) -> Vec<PathBuf> {
    let candidates = [
        home.join(".lmstudio").join("models"),
        home.join(".cache").join("lm-studio").join("models"),
        home.join(".cache").join("lmstudio").join("models"),
    ];
    candidates.into_iter().filter(|p| p.is_dir()).collect()
}

/// Fichiers GGUF présents dans les dossiers LM Studio.
pub fn scan_lmstudio(dirs: &[PathBuf]) -> Vec<LocalGguf> {
    let files = crate::local::collect_gguf(dirs);
    files
        .into_iter()
        .map(|p| {
            let size = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            let name = p
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("modèle")
                .to_string();
            LocalGguf {
                path: p.display().to_string(),
                name,
                size,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repo_inputs_are_normalised() {
        assert_eq!(
            parse_repo("bartowski/Llama-3.2-3B-Instruct-GGUF").as_deref(),
            Some("bartowski/Llama-3.2-3B-Instruct-GGUF")
        );
        assert_eq!(
            parse_repo("https://huggingface.co/unsloth/Qwen3-8B-GGUF/tree/main").as_deref(),
            Some("unsloth/Qwen3-8B-GGUF")
        );
        assert_eq!(parse_repo("hf.co/a/b:Q4_K_M").as_deref(), Some("a/b"));
        assert_eq!(parse_repo("../etc/passwd"), None);
        assert_eq!(parse_repo("a/b?x=1"), None);
        assert_eq!(parse_repo("seul"), None);
    }

    #[test]
    fn quant_detection() {
        assert_eq!(
            quant_of("Llama-3.2-3B-Instruct-Q4_K_M.gguf").as_deref(),
            Some("Q4_K_M")
        );
        assert_eq!(quant_of("model.IQ3_XS.gguf").as_deref(), Some("IQ3_XS"));
        assert_eq!(quant_of("ggml-model-f16.gguf").as_deref(), Some("F16"));
        assert_eq!(
            quant_of("x/Qwen3-8B-Q8_0-00001-of-00002.gguf").as_deref(),
            Some("Q8_0")
        );
        assert_eq!(quant_of("readme.md"), None);
        assert_eq!(quant_of("weights.gguf"), None);
    }

    #[test]
    fn tree_lists_gguf_by_quant() {
        let tree = json!([
            {"type": "file", "path": "README.md", "size": 10},
            {"type": "file", "path": "m-Q8_0-00002-of-00002.gguf", "size": 5, "lfs": {"size": 500}},
            {"type": "file", "path": "m-Q8_0-00001-of-00002.gguf", "size": 5, "lfs": {"size": 700}},
            {"type": "file", "path": "m-Q4_K_M.gguf", "size": 5, "lfs": {"size": 400}},
            {"type": "file", "path": "mmproj-m-f16.gguf", "size": 5, "lfs": {"size": 90}},
            {"type": "directory", "path": "sub"}
        ]);
        let files = gguf_files("u/m", &tree);
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].quant.as_deref(), Some("Q4_K_M"));
        assert_eq!(files[0].ollama_name, "hf.co/u/m:Q4_K_M");
        assert_eq!(files[0].parts, vec!["m-Q4_K_M.gguf"]);
        assert_eq!(files[1].size, 1200);
        assert_eq!(files[1].path, "m-Q8_0-00001-of-00002.gguf");
        assert_eq!(
            files[1].parts,
            vec!["m-Q8_0-00001-of-00002.gguf", "m-Q8_0-00002-of-00002.gguf"]
        );
    }

    #[test]
    fn modelscope_parsing() {
        assert_eq!(
            parse_modelscope_repo("https://www.modelscope.cn/models/Qwen/Qwen2.5-7B-Instruct-GGUF")
                .as_deref(),
            Some("Qwen/Qwen2.5-7B-Instruct-GGUF")
        );
        assert_eq!(parse_modelscope_repo("a/b/c").as_deref(), Some("a/b"));
        assert_eq!(parse_modelscope_repo("seul"), None);
        let search = json!({"Data": {"Models": [
            {"Path": "unsloth/Qwen3-8B-GGUF", "Downloads": 1200, "Likes": 42},
            {"Path": "mauvais"},
            {"ModelId": "Qwen/Qwen2.5-Coder-7B-Instruct-GGUF"}
        ]}});
        let repos = parse_modelscope_search(&search);
        assert_eq!(repos.len(), 2);
        assert_eq!(repos[0].id, "unsloth/Qwen3-8B-GGUF");
        assert_eq!(repos[0].downloads, 1200);
        assert_eq!(repos[1].id, "Qwen/Qwen2.5-Coder-7B-Instruct-GGUF");

        let files = json!({"Data": {"Files": [
            {"Path": "model-Q4_K_M.gguf", "Size": 4096, "Type": "blob"},
            {"Path": "README.md", "Size": 10, "Type": "blob"},
            {"Path": "sub", "Type": "tree"}
        ]}});
        let tree = modelscope_tree(&files);
        let ggufs = gguf_files("u/m", &tree);
        assert_eq!(ggufs.len(), 1);
        assert_eq!(ggufs[0].quant.as_deref(), Some("Q4_K_M"));
        assert_eq!(ggufs[0].size, 4096);
        assert_eq!(ggufs[0].parts, vec!["model-Q4_K_M.gguf"]);
    }

    #[test]
    fn ollama_tags_and_lmstudio_scan() {
        let v = json!({"models": [
            {"name": "llama3.2:3b", "size": 2019393189u64, "modified_at": "2026-01-01T00:00:00Z",
             "details": {"family": "llama", "parameter_size": "3.2B", "quantization_level": "Q4_K_M"}},
            {"model": "qwen3:8b", "size": 10},
            {"name": "  "}
        ]});
        let models = parse_ollama_tags(&v);
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].name, "llama3.2:3b");
        assert_eq!(models[0].size, 2019393189);
        assert_eq!(models[0].family.as_deref(), Some("llama"));
        assert_eq!(models[0].quantization.as_deref(), Some("Q4_K_M"));
        assert_eq!(models[1].name, "qwen3:8b");
        assert!(parse_ollama_tags(&json!({})).is_empty());

        let dir = std::env::temp_dir().join(format!("confluo-lms-{}", uuid::Uuid::new_v4()));
        let sub = dir.join("publisher").join("model");
        std::fs::create_dir_all(&sub).expect("mkdir");
        std::fs::write(sub.join("modele-Q4_K_M.gguf"), vec![0u8; 2048]).expect("write");
        let found = scan_lmstudio(std::slice::from_ref(&dir));
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].name, "modele-Q4_K_M");
        assert_eq!(found[0].size, 2048);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn pull_lines() {
        let p = parse_pull_line(
            "p1",
            r#"{"status":"pulling abc","digest":"sha","total":100,"completed":40}"#,
        )
        .and_then(Result::ok);
        assert_eq!(
            p.map(|p| (p.total, p.completed)),
            Some((Some(100), Some(40)))
        );
        assert!(matches!(
            parse_pull_line("p1", r#"{"error":"not found"}"#),
            Some(Err(_))
        ));
        assert!(parse_pull_line("p1", "").is_none());
    }

    #[test]
    fn search_parsing_and_encoding() {
        let v = json!([{"id": "u/m-GGUF", "downloads": 3, "likes": 1}, {"id": "bad id"}]);
        let r = parse_search(&v);
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].downloads, 3);
        assert_eq!(encode("qwen 3/é"), "qwen%203%2F%C3%A9");
    }
}
