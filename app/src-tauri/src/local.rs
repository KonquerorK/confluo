//! Modèles locaux GGUF : lecture des métadonnées, détection des fichiers déjà
//! présents sur le disque, import manuel et moteur d'inférence llama.cpp
//! (`llama-server`, téléchargé une seule fois dans le dossier de données).
//!
//! Le serveur llama.cpp expose une API OpenAI : Confluo l'enregistre comme
//! provider `local` (compatible OpenAI, sans clé) et le démarre à la demande
//! pour le modèle demandé (`local/<id>`).

use std::collections::HashSet;
use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures::StreamExt;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio::process::{Child, Command};

/// Port par défaut du provider `local` (avant démarrage effectif du moteur).
pub const LOCAL_PORT: u16 = 11510;
const LLAMA_TAG: &str = "b13418";
const LLAMA_URL: &str = "https://github.com/ggml-org/llama.cpp/releases/download/b13418/llama-b13418-bin-win-cpu-x64.zip";
const MAX_SCAN_ENTRIES: usize = 20_000;
const MAX_GGUF_BYTES_READ: u64 = 64 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalModel {
    pub id: String,
    pub name: String,
    pub path: String,
    pub format: String,
    pub quantization: Option<String>,
    pub architecture: Option<String>,
    pub context_length: Option<u32>,
    pub size_bytes: u64,
    pub chat_template: bool,
    pub imported_at: String,
}

/// Niveau de compatibilité (message détaillé côté UI avec la taille).
pub fn compat_level(size_bytes: u64) -> &'static str {
    const GB: u64 = 1024 * 1024 * 1024;
    if size_bytes <= 5 * GB {
        "ok"
    } else if size_bytes <= 10 * GB {
        "warn"
    } else {
        "heavy"
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalModelView {
    #[serde(flatten)]
    pub model: LocalModel,
    pub loaded: bool,
    pub compatible: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineProgress {
    /// `llama` (moteur), `whisper` (binaire), `whisper-model`, `model`.
    pub kind: String,
    pub name: String,
    pub received: u64,
    pub total: Option<u64>,
    pub done: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunningInfo {
    pub model_id: String,
    pub port: u16,
}

// ---------- GGUF ----------

#[derive(Debug, Clone, Default, PartialEq)]
pub struct GgufMeta {
    pub architecture: Option<String>,
    pub name: Option<String>,
    pub file_type: Option<u32>,
    pub context_length: Option<u32>,
    pub chat_template: bool,
    pub version: u32,
}

pub fn file_type_name(ft: u32) -> &'static str {
    match ft {
        0 => "F32",
        1 => "F16",
        2 => "Q4_0",
        3 => "Q4_1",
        7 => "Q8_0",
        8 => "Q5_0",
        9 => "Q5_1",
        10 => "Q2_K",
        11 => "Q3_K_S",
        12 => "Q3_K_M",
        13 => "Q3_K_L",
        14 => "Q4_K_S",
        15 => "Q4_K_M",
        16 => "Q5_K_S",
        17 => "Q5_K_M",
        18 => "Q6_K",
        19 => "IQ2_XXS",
        20 => "IQ2_XS",
        21 => "IQ3_XXS",
        22 => "IQ1_S",
        23 => "IQ4_NL",
        24 => "IQ3_S",
        25 => "IQ2_S",
        26 => "IQ4_XS",
        27 => "I8",
        28 => "I16",
        29 => "I32",
        30 => "I64",
        31 => "F64",
        32 => "IQ1_M",
        33 => "BF16",
        34 => "TQ1_0",
        35 => "TQ2_0",
        _ => "GGUF",
    }
}

struct GgufReader {
    r: BufReader<File>,
    consumed: u64,
}

impl GgufReader {
    fn exact(&mut self, buf: &mut [u8]) -> Result<(), String> {
        self.r
            .read_exact(buf)
            .map_err(|e| format!("fichier GGUF tronqué ou illisible ({e})"))?;
        self.consumed += buf.len() as u64;
        Ok(())
    }

    fn u8(&mut self) -> Result<u8, String> {
        let mut b = [0u8; 1];
        self.exact(&mut b)?;
        Ok(b[0])
    }

    fn u16(&mut self) -> Result<u16, String> {
        let mut b = [0u8; 2];
        self.exact(&mut b)?;
        Ok(u16::from_le_bytes(b))
    }

    fn u32(&mut self) -> Result<u32, String> {
        let mut b = [0u8; 4];
        self.exact(&mut b)?;
        Ok(u32::from_le_bytes(b))
    }

    fn u64(&mut self) -> Result<u64, String> {
        let mut b = [0u8; 8];
        self.exact(&mut b)?;
        Ok(u64::from_le_bytes(b))
    }

    fn skip(&mut self, n: u64) -> Result<(), String> {
        self.r
            .seek(SeekFrom::Current(n as i64))
            .map_err(|e| format!("fichier GGUF tronqué ou illisible ({e})"))?;
        self.consumed += n;
        Ok(())
    }

    fn string(&mut self, max_len: u64) -> Result<String, String> {
        let len = self.u64()?;
        if len > max_len {
            return Err("métadonnée GGUF anormalement longue".into());
        }
        let mut buf = vec![0u8; len as usize];
        self.exact(&mut buf)?;
        Ok(String::from_utf8_lossy(&buf).to_string())
    }
}

/// Lit l'en-tête GGUF d'un fichier et en extrait les métadonnées utiles.
pub fn parse_gguf(path: &Path) -> Result<GgufMeta, String> {
    let file = File::open(path).map_err(|e| format!("ouverture impossible : {e}"))?;
    let size = file.metadata().map(|m| m.len()).unwrap_or(0);
    if size < 24 {
        return Err("fichier trop petit pour être un GGUF".into());
    }
    let mut r = GgufReader {
        r: BufReader::new(file),
        consumed: 0,
    };
    let mut magic = [0u8; 4];
    r.exact(&mut magic)?;
    if &magic != b"GGUF" {
        return Err("ce fichier n'est pas un GGUF valide (signature GGUF absente)".into());
    }
    let version = r.u32()?;
    if !(2..=3).contains(&version) {
        return Err(format!("version GGUF non prise en charge (v{version})"));
    }
    let _tensor_count = r.u64()?;
    let kv_count = r.u64()?;
    if kv_count > 100_000 {
        return Err("en-tête GGUF incohérent (trop de métadonnées)".into());
    }
    let mut meta = GgufMeta {
        version,
        ..Default::default()
    };
    for _ in 0..kv_count {
        if r.consumed > MAX_GGUF_BYTES_READ {
            break;
        }
        let key = r.string(4096)?;
        let ty = r.u32()?;
        let val = read_value(&mut r, ty, Some(&key))?;
        match key.as_str() {
            "general.architecture" => meta.architecture = val.into_str(),
            "general.name" => meta.name = val.into_str(),
            "general.file_type" => meta.file_type = val.into_u32(),
            "tokenizer.chat_template" => meta.chat_template = val.into_str().is_some(),
            k if k.ends_with(".context_length") => meta.context_length = val.into_u32(),
            _ => {}
        }
    }
    Ok(meta)
}

enum Val {
    Num(u64),
    Str(Option<String>),
    Other,
}

impl Val {
    fn into_str(self) -> Option<String> {
        match self {
            Val::Str(s) => s,
            _ => None,
        }
    }
    fn into_u32(self) -> Option<u32> {
        match self {
            Val::Num(n) => u32::try_from(n).ok(),
            _ => None,
        }
    }
}

fn read_value(r: &mut GgufReader, ty: u32, key: Option<&str>) -> Result<Val, String> {
    const STRING_LIMIT: u64 = 8 * 1024 * 1024;
    Ok(match ty {
        0 => Val::Num(u64::from(r.u8()?)),
        1 => Val::Num(r.u8()? as i8 as i64 as u64),
        2 => Val::Num(u64::from(r.u16()?)),
        3 => Val::Num(r.u16()? as i16 as i64 as u64),
        4 => Val::Num(u64::from(r.u32()?)),
        5 => Val::Num(r.u32()? as i32 as i64 as u64),
        6 => {
            r.skip(4)?;
            Val::Other
        }
        7 => Val::Num(u64::from(r.u8()?)),
        8 => {
            let keep = key.is_none_or(|k| {
                k == "general.architecture" || k == "general.name" || k == "tokenizer.chat_template"
            });
            if keep {
                Val::Str(Some(r.string(STRING_LIMIT)?))
            } else {
                let len = r.u64()?;
                if len > STRING_LIMIT * 4 {
                    return Err("métadonnée GGUF incohérente".into());
                }
                r.skip(len)?;
                Val::Other
            }
        }
        9 => {
            let elem = r.u32()?;
            let count = r.u64()?;
            if count > 20_000_000 {
                return Err("tableau GGUF incohérent".into());
            }
            for _ in 0..count {
                if r.consumed > MAX_GGUF_BYTES_READ {
                    break;
                }
                match elem {
                    0 | 1 | 7 => r.skip(1)?,
                    2 | 3 => r.skip(2)?,
                    4..=6 => r.skip(4)?,
                    10..=12 => r.skip(8)?,
                    8 => {
                        let len = r.u64()?;
                        if len > STRING_LIMIT * 4 {
                            return Err("chaîne GGUF incohérente".into());
                        }
                        r.skip(len)?;
                    }
                    _ => return Err(format!("type de tableau GGUF inconnu ({elem})")),
                }
            }
            Val::Other
        }
        10 => {
            r.skip(8)?;
            Val::Other
        }
        11 => {
            r.skip(8)?;
            Val::Other
        }
        12 => {
            r.skip(8)?;
            Val::Other
        }
        other => return Err(format!("type de métadonnée GGUF inconnu ({other})")),
    })
}

// ---------- Scan de fichiers ----------

fn walk_gguf(dir: &Path, depth: u8, out: &mut Vec<PathBuf>, visited: &mut usize) {
    if depth == 0 || *visited >= MAX_SCAN_ENTRIES {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in rd.flatten() {
        if *visited >= MAX_SCAN_ENTRIES {
            return;
        }
        *visited += 1;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            if matches!(
                name.as_str(),
                "node_modules" | ".git" | "target" | "$recycle.bin" | "system volume information"
            ) {
                continue;
            }
            walk_gguf(&path, depth - 1, out, visited);
        } else if name.ends_with(".gguf") {
            out.push(path);
        }
    }
}

/// Fichiers `.gguf` d'un ensemble de dossiers/fichiers (max 200).
pub fn collect_gguf(inputs: &[PathBuf]) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let mut visited = 0usize;
    for input in inputs {
        if input.is_file() {
            if input
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("gguf"))
            {
                files.push(input.clone());
            }
        } else if input.is_dir() {
            walk_gguf(input, 4, &mut files, &mut visited);
        }
        if files.len() >= 200 {
            break;
        }
    }
    files.truncate(200);
    files
}

fn sanitize_id(stem: &str) -> String {
    let clean: String = stem
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = clean.trim_matches(['-', '.']).to_string();
    if trimmed.is_empty() {
        "modele".to_string()
    } else {
        trimmed.chars().take(64).collect()
    }
}

fn build_model(path: &Path, meta: &GgufMeta, id: String) -> Result<LocalModel, String> {
    let canon = crate::paths::canonical(path).unwrap_or_else(|_| path.to_path_buf());
    let size_bytes = std::fs::metadata(&canon)
        .map_err(|e| format!("accès au fichier impossible : {e}"))?
        .len();
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("modele");
    let name = meta
        .name
        .clone()
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| stem.to_string());
    let quantization = meta.file_type.map(|ft| file_type_name(ft).to_string());
    Ok(LocalModel {
        id,
        name,
        path: canon.display().to_string(),
        format: format!("GGUF v{}", meta.version),
        quantization,
        architecture: meta.architecture.clone(),
        context_length: meta.context_length,
        size_bytes,
        chat_template: meta.chat_template,
        imported_at: confluo_store::db::now(),
    })
}

// ---------- Téléchargement et extraction ----------

async fn download(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    kind: &str,
    name: &str,
    notify: &(dyn Fn(EngineProgress) + Sync),
) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("création du dossier impossible : {e}"))?;
    }
    let part = dest.with_extension("part");
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("téléchargement impossible ({url}) : {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "téléchargement refusé (HTTP {}) : {url}",
            resp.status().as_u16()
        ));
    }
    let total = resp.content_length();
    let mut file = tokio::fs::File::create(&part)
        .await
        .map_err(|e| format!("écriture impossible : {e}"))?;
    let mut received: u64 = 0;
    let mut last_emit = std::time::Instant::now();
    notify(EngineProgress {
        kind: kind.into(),
        name: name.into(),
        received: 0,
        total,
        done: false,
        error: None,
    });
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("téléchargement interrompu : {e}"))?;
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("écriture impossible : {e}"))?;
        received += chunk.len() as u64;
        if last_emit.elapsed() >= Duration::from_millis(300) {
            last_emit = std::time::Instant::now();
            notify(EngineProgress {
                kind: kind.into(),
                name: name.into(),
                received,
                total,
                done: false,
                error: None,
            });
        }
    }
    file.flush()
        .await
        .map_err(|e| format!("écriture impossible : {e}"))?;
    drop(file);
    tokio::fs::rename(&part, dest)
        .await
        .map_err(|e| format!("finalisation du téléchargement impossible : {e}"))?;
    if let Some(t) = total
        && received != t
    {
        return Err(format!(
            "téléchargement incomplet ({received} / {t} octets)"
        ));
    }
    notify(EngineProgress {
        kind: kind.into(),
        name: name.into(),
        received,
        total,
        done: true,
        error: None,
    });
    Ok(())
}

async fn extract_zip(zip: &Path, dest: &Path) -> Result<(), String> {
    tokio::fs::create_dir_all(dest)
        .await
        .map_err(|e| format!("création du dossier impossible : {e}"))?;
    let zip_s = zip.display().to_string();
    let dest_s = dest.display().to_string();
    let mut cmd = if cfg!(windows) {
        let script = format!(
            "Expand-Archive -LiteralPath '{}' -DestinationPath '{}' -Force",
            zip_s.replace('\'', "''"),
            dest_s.replace('\'', "''")
        );
        let mut c = Command::new("powershell.exe");
        c.args(["-NoProfile", "-NonInteractive", "-Command", &script]);
        c
    } else {
        let mut c = Command::new("unzip");
        c.args(["-o", "-q", &zip_s, "-d", &dest_s]);
        c
    };
    let out = cmd
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .await
        .map_err(|e| format!("extraction de l'archive impossible : {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!(
            "extraction de l'archive échouée : {}",
            err.lines().last().unwrap_or("erreur inconnue")
        ));
    }
    Ok(())
}

fn find_file(root: &Path, wanted: &str) -> Option<PathBuf> {
    let mut stack = vec![(root.to_path_buf(), 6u8)];
    while let Some((dir, depth)) = stack.pop() {
        if depth == 0 {
            continue;
        }
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push((path, depth - 1));
            } else if entry
                .file_name()
                .to_string_lossy()
                .eq_ignore_ascii_case(wanted)
            {
                return Some(path);
            }
        }
    }
    None
}

fn tail_file(path: &Path, max_chars: usize) -> String {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return String::new();
    };
    let lines: Vec<&str> = raw.lines().filter(|l| !l.trim().is_empty()).collect();
    let tail = lines[lines.len().saturating_sub(6)..].join(" | ");
    if tail.chars().count() > max_chars {
        tail.chars().take(max_chars).collect()
    } else {
        tail
    }
}

// ---------- Moteur local ----------

struct Running {
    model_id: String,
    port: u16,
    child: Child,
}

type Notifier = Arc<dyn Fn(EngineProgress) + Send + Sync>;

pub struct LocalEngine {
    data_dir: PathBuf,
    models_path: PathBuf,
    models: Mutex<Vec<LocalModel>>,
    running: tokio::sync::Mutex<Option<Running>>,
    notify: Mutex<Option<Notifier>>,
}

impl LocalEngine {
    pub fn load(data_dir: &Path) -> Self {
        let models_path = data_dir.join("local_models.json");
        let mut models: Vec<LocalModel> = std::fs::read_to_string(&models_path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();
        // Normalise les chemins enregistrés avant la suppression du préfixe `\\?\`.
        for m in &mut models {
            m.path = crate::paths::clean_str(&m.path);
        }
        Self {
            data_dir: data_dir.to_path_buf(),
            models_path,
            models: Mutex::new(models),
            running: tokio::sync::Mutex::new(None),
            notify: Mutex::new(None),
        }
    }

    pub fn set_notifier(&self, f: Notifier) {
        if let Ok(mut n) = self.notify.lock() {
            *n = Some(f);
        }
    }

    fn emit(&self, p: EngineProgress) {
        let f = self.notify.lock().ok().and_then(|n| n.clone());
        if let Some(f) = f {
            f(p);
        }
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    /// Premier lancement : aucun fichier de modèles locaux enregistré.
    pub fn first_launch(&self) -> bool {
        !self.models_path.exists()
    }

    pub fn models(&self) -> Vec<LocalModel> {
        self.models.lock().map(|m| m.clone()).unwrap_or_default()
    }

    fn persist(&self, models: &[LocalModel]) -> Result<(), String> {
        if let Some(parent) = self.models_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("dossier de données inaccessible : {e}"))?;
        }
        let raw = serde_json::to_string_pretty(models)
            .map_err(|e| format!("sérialisation des modèles locaux : {e}"))?;
        std::fs::write(&self.models_path, raw)
            .map_err(|e| format!("écriture de local_models.json impossible : {e}"))
    }

    /// Dossiers analysés automatiquement au premier lancement.
    pub fn default_scan_dirs(data_dir: &Path) -> Vec<PathBuf> {
        let mut dirs = vec![data_dir.join("models")];
        if let Some(home) = std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(PathBuf::from)
        {
            for sub in ["Downloads", "Documents", "Desktop"] {
                let p = home.join(sub);
                if p.is_dir() {
                    dirs.push(p);
                }
            }
        }
        dirs
    }

    /// Ajoute ou met à jour un modèle depuis un fichier (erreurs explicites).
    fn upsert_file(&self, path: &Path) -> Result<LocalModel, String> {
        let meta = parse_gguf(path)?;
        let canon = crate::paths::canonical(path).map_err(|e| format!("chemin invalide : {e}"))?;
        let canon_s = canon.display().to_string();
        let mut models = self
            .models
            .lock()
            .map_err(|_| "liste des modèles locaux verrouillée".to_string())?;
        let existing_idx = models.iter().position(|m| m.path == canon_s);
        let id = match existing_idx {
            Some(i) => models[i].id.clone(),
            None => {
                let stem = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("modele");
                let base = sanitize_id(stem);
                let mut candidate = base.clone();
                let mut n = 2;
                let taken: HashSet<&str> = models.iter().map(|m| m.id.as_str()).collect();
                while taken.contains(candidate.as_str()) {
                    candidate = format!("{base}-{n}");
                    n += 1;
                }
                candidate
            }
        };
        let mut model = build_model(path, &meta, id)?;
        if let Some(i) = existing_idx {
            model.imported_at = models[i].imported_at.clone();
            models[i] = model.clone();
        } else {
            models.push(model.clone());
        }
        self.persist(&models)?;
        Ok(model)
    }

    /// Importe un fichier `.gguf` ou tous les `.gguf` d'un dossier.
    pub fn import_path(&self, path: &Path) -> Result<Vec<LocalModel>, String> {
        if !path.exists() {
            return Err(format!("chemin introuvable : {}", path.display()));
        }
        if path.is_file() {
            if !path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("gguf"))
            {
                return Err(
                    "format non pris en charge : choisissez un fichier .gguf (GGUF / llama.cpp)"
                        .into(),
                );
            }
            let m = self
                .upsert_file(path)
                .map_err(|e| format!("{} : {e}", path.display()))?;
            return Ok(vec![m]);
        }
        let files = collect_gguf(std::slice::from_ref(&path.to_path_buf()));
        if files.is_empty() {
            return Err(format!(
                "aucun fichier .gguf trouvé dans {}",
                path.display()
            ));
        }
        let mut imported = Vec::new();
        let mut last_err = String::new();
        for f in files {
            match self.upsert_file(&f) {
                Ok(m) => imported.push(m),
                Err(e) => last_err = format!("{} : {e}", f.display()),
            }
        }
        if imported.is_empty() {
            return Err(if last_err.is_empty() {
                "aucun fichier GGUF lisible".into()
            } else {
                last_err
            });
        }
        Ok(imported)
    }

    /// Analyse des dossiers et ajoute les GGUF qui n'ont pas encore été importés.
    pub fn scan_dirs(&self, dirs: &[PathBuf]) -> Vec<LocalModel> {
        let mut added = Vec::new();
        for file in collect_gguf(dirs) {
            let canon = crate::paths::canonical(&file).unwrap_or_else(|_| file.clone());
            let canon_s = canon.display().to_string();
            let known = self
                .models
                .lock()
                .map(|m| m.iter().any(|x| x.path == canon_s))
                .unwrap_or(false);
            if known {
                continue;
            }
            if let Ok(m) = self.upsert_file(&file) {
                added.push(m);
            }
        }
        if self.first_launch() {
            // Marque le premier lancement même si aucun modèle n'a été trouvé.
            let models = self.models();
            let _ = self.persist(&models);
        }
        added
    }

    pub fn remove(&self, id: &str) -> Result<(), String> {
        let mut models = self
            .models
            .lock()
            .map_err(|_| "liste des modèles locaux verrouillée".to_string())?;
        let before = models.len();
        models.retain(|m| m.id != id);
        if models.len() == before {
            return Err(format!("modèle local introuvable : {id}"));
        }
        self.persist(&models)
    }

    async fn ensure_llama_server(&self) -> Result<PathBuf, String> {
        let engine_dir = self.data_dir.join("engine").join("llama");
        if let Some(bin) = find_file(&engine_dir, "llama-server.exe") {
            return Ok(bin);
        }
        if !cfg!(windows) {
            return Err(
                "le téléchargement automatique de llama-server n'est pris en charge que sur Windows ; installez llama.cpp et ajoutez un serveur compatible OpenAI"
                    .into(),
            );
        }
        let zip = self
            .data_dir
            .join("engine")
            .join("downloads")
            .join(format!("llama-{LLAMA_TAG}.zip"));
        tokio::fs::create_dir_all(zip.parent().unwrap_or(&engine_dir))
            .await
            .map_err(|e| format!("dossier moteur inaccessible : {e}"))?;
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(900))
            .user_agent(concat!("Confluo/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| format!("client HTTP indisponible : {e}"))?;
        if !zip.is_file() {
            let notify = |p: EngineProgress| self.emit(p);
            if let Err(e) = download(
                &client,
                LLAMA_URL,
                &zip,
                "llama",
                "llama-server (llama.cpp)",
                &notify,
            )
            .await
            {
                self.emit(EngineProgress {
                    kind: "llama".into(),
                    name: "llama-server (llama.cpp)".into(),
                    received: 0,
                    total: None,
                    done: true,
                    error: Some(e.clone()),
                });
                return Err(e);
            }
        }
        extract_zip(&zip, &engine_dir).await?;
        find_file(&engine_dir, "llama-server.exe")
            .ok_or_else(|| "llama-server.exe introuvable après extraction".to_string())
    }

    /// Démarre (ou réutilise) llama-server pour ce modèle et renvoie son port.
    pub async fn ensure_running(&self, model_id: &str) -> Result<RunningInfo, String> {
        let mut running = self.running.lock().await;
        if let Some(r) = running.as_mut()
            && r.model_id == model_id
        {
            match r.child.try_wait() {
                Ok(None) => {
                    return Ok(RunningInfo {
                        model_id: r.model_id.clone(),
                        port: r.port,
                    });
                }
                _ => {
                    *running = None;
                }
            }
        }
        if let Some(mut old) = running.take() {
            let _ = old.child.start_kill();
            let _ = old.child.wait().await;
        }
        let model = self
            .models()
            .into_iter()
            .find(|m| m.id == model_id)
            .ok_or_else(|| {
                format!("modèle local introuvable : {model_id} (Réglages → Modèles locaux)")
            })?;
        let path = PathBuf::from(&model.path);
        if !path.is_file() {
            return Err(format!(
                "le fichier du modèle n'existe plus : {}",
                model.path
            ));
        }
        let bin = self.ensure_llama_server().await?;
        let port = {
            let l = std::net::TcpListener::bind("127.0.0.1:0")
                .map_err(|e| format!("aucun port local disponible : {e}"))?;
            l.local_addr()
                .map_err(|e| format!("port local indisponible : {e}"))?
                .port()
        };
        let log_dir = self.data_dir.join("engine").join("llama");
        let _ = tokio::fs::create_dir_all(&log_dir).await;
        let log_path = log_dir.join(format!("server-{model_id}.log"));
        let log = File::create(&log_path).map_err(|e| format!("journal moteur : {e}"))?;
        let log2 = log
            .try_clone()
            .map_err(|e| format!("journal moteur : {e}"))?;
        let ctx = model
            .context_length
            .unwrap_or(4096)
            .clamp(1024, 8192)
            .to_string();
        let mut cmd = Command::new(&bin);
        cmd.current_dir(bin.parent().unwrap_or(Path::new(".")))
            .arg("-m")
            .arg(&path)
            .arg("--host")
            .arg("127.0.0.1")
            .arg("--port")
            .arg(port.to_string())
            .arg("-c")
            .arg(&ctx)
            .arg("-ngl")
            .arg("0")
            .arg("--alias")
            .arg(&model.id)
            .stdin(Stdio::null())
            .stdout(Stdio::from(log))
            .stderr(Stdio::from(log2))
            .kill_on_drop(true);
        tracing::info!(model = %model.id, port, "démarrage de llama-server");
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("lancement de llama-server impossible : {e}"))?;
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(2))
            .build()
            .map_err(|e| format!("client HTTP indisponible : {e}"))?;
        let health = format!("http://127.0.0.1:{port}/health");
        let deadline = tokio::time::Instant::now() + Duration::from_secs(180);
        loop {
            if let Ok(Some(status)) = child.try_wait() {
                let tail = tail_file(&log_path, 300);
                return Err(format!(
                    "llama-server s'est arrêté au démarrage (code {status}) : {tail}"
                ));
            }
            if let Ok(resp) = client.get(&health).send().await
                && resp.status().is_success()
            {
                break;
            }
            if tokio::time::Instant::now() > deadline {
                let _ = child.start_kill();
                return Err(format!(
                    "le moteur local n'a pas démarré dans les 180 s (journal : {})",
                    log_path.display()
                ));
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        *running = Some(Running {
            model_id: model_id.to_string(),
            port,
            child,
        });
        Ok(RunningInfo {
            model_id: model_id.to_string(),
            port,
        })
    }

    pub async fn status(&self) -> Option<RunningInfo> {
        let mut running = self.running.lock().await;
        let alive = running
            .as_mut()
            .is_some_and(|r| matches!(r.child.try_wait(), Ok(None)));
        if !alive {
            if running.is_some() {
                *running = None;
            }
            return None;
        }
        running.as_ref().map(|r| RunningInfo {
            model_id: r.model_id.clone(),
            port: r.port,
        })
    }

    pub async fn stop(&self) {
        let old = self.running.lock().await.take();
        if let Some(mut r) = old {
            let _ = r.child.start_kill();
            let _ = r.child.wait().await;
        }
    }

    pub async fn views(&self) -> Vec<LocalModelView> {
        let loaded = self.status().await.map(|r| r.model_id);
        self.models()
            .into_iter()
            .map(|m| LocalModelView {
                loaded: loaded.as_deref() == Some(m.id.as_str()),
                compatible: compat_level(m.size_bytes),
                model: m,
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn tmp_dir(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("confluo-local-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("dossier");
        dir
    }

    /// Écrit un GGUF minimal (v3) avec quelques métadonnées.
    fn write_gguf(path: &Path, truncated: bool) {
        let mut f = File::create(path).expect("fichier");
        f.write_all(b"GGUF").expect("magic");
        f.write_all(&3u32.to_le_bytes()).expect("version");
        f.write_all(&0u64.to_le_bytes()).expect("tensors");
        f.write_all(&6u64.to_le_bytes()).expect("kvs");
        fn kv_str(f: &mut File, k: &str, v: &str) {
            f.write_all(&(k.len() as u64).to_le_bytes()).expect("klen");
            f.write_all(k.as_bytes()).expect("key");
            f.write_all(&8u32.to_le_bytes()).expect("type str");
            f.write_all(&(v.len() as u64).to_le_bytes()).expect("vlen");
            f.write_all(v.as_bytes()).expect("val");
        }
        kv_str(&mut f, "general.architecture", "qwen2");
        kv_str(&mut f, "general.name", "Qwen Test");
        f.write_all(&b"general.file_type".len().to_le_bytes())
            .expect("klen");
        f.write_all(b"general.file_type").expect("key");
        f.write_all(&4u32.to_le_bytes()).expect("type u32");
        f.write_all(&15u32.to_le_bytes()).expect("Q4_K_M");
        kv_str(&mut f, "qwen2.context_length", "");
        // Deuxième KV context_length en u32 (écrase la précédente au parsing).
        f.write_all(&b"qwen2.context_length".len().to_le_bytes())
            .expect("klen");
        f.write_all(b"qwen2.context_length").expect("key");
        f.write_all(&4u32.to_le_bytes()).expect("type u32");
        f.write_all(&8192u32.to_le_bytes()).expect("ctx");
        kv_str(
            &mut f,
            "tokenizer.chat_template",
            "{% for m in messages %}x{% endfor %}",
        );
        if truncated {
            f.write_all(b"tokenizer.ggml.tokens").expect("tronqué");
        }
    }

    #[test]
    fn gguf_metadata_is_parsed() {
        let dir = tmp_dir("gguf");
        let path = dir.join("Qwen2.5-Coder-3B-Q4_K_M.gguf");
        write_gguf(&path, false);
        let meta = parse_gguf(&path).expect("parse");
        assert_eq!(meta.version, 3);
        assert_eq!(meta.architecture.as_deref(), Some("qwen2"));
        assert_eq!(meta.name.as_deref(), Some("Qwen Test"));
        assert_eq!(meta.file_type, Some(15));
        assert_eq!(file_type_name(15), "Q4_K_M");
        assert_eq!(meta.context_length, Some(8192));
        assert!(meta.chat_template);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn invalid_files_have_clear_errors() {
        let dir = tmp_dir("bad");
        let text = dir.join("readme.gguf");
        std::fs::write(&text, b"ceci n'est pas un gguf du tout").expect("write");
        let err = parse_gguf(&text).expect_err("invalide");
        assert!(err.contains("pas un GGUF"), "{err}");
        let small = dir.join("mini.gguf");
        std::fs::write(&small, b"GG").expect("write");
        assert!(
            parse_gguf(&small)
                .expect_err("petit")
                .contains("trop petit")
        );
        let trunc = dir.join("tronque.gguf");
        write_gguf(&trunc, true);
        // Tronqué après les KVs utiles : soit erreur lisible, soit métadonnées partielles.
        match parse_gguf(&trunc) {
            Ok(m) => assert_eq!(m.architecture.as_deref(), Some("qwen2")),
            Err(e) => assert!(e.contains("tronqué") || e.contains("inconnu"), "{e}"),
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn import_scan_and_remove() {
        let data = tmp_dir("data");
        let src = tmp_dir("src");
        let nested = src.join("sous");
        std::fs::create_dir_all(&nested).expect("nested");
        write_gguf(&src.join("a.gguf"), false);
        write_gguf(&nested.join("b.gguf"), false);
        std::fs::write(src.join("notes.txt"), b"x").expect("txt");

        let engine = LocalEngine::load(&data);
        assert!(engine.first_launch());
        let models = engine.scan_dirs(std::slice::from_ref(&src));
        assert_eq!(models.len(), 2);
        assert!(!engine.first_launch());
        // Re-scan : aucun doublon.
        assert!(engine.scan_dirs(std::slice::from_ref(&src)).is_empty());
        assert_eq!(engine.models().len(), 2);

        let bad = src.join("mauvais.gguf");
        std::fs::write(&bad, b"nope").expect("bad");
        let err = engine.import_path(&bad).expect_err("invalide");
        assert!(
            err.contains("pas un GGUF") || err.contains("trop petit"),
            "{err}"
        );
        std::fs::write(src.join("notes2.txt"), b"x").expect("txt");
        let err = engine
            .import_path(&src.join("notes2.txt"))
            .expect_err("ext");
        assert!(err.contains("non pris en charge"), "{err}");

        let single = engine.import_path(&src.join("a.gguf")).expect("import");
        assert_eq!(single.len(), 1);
        assert_eq!(engine.models().len(), 2);
        let id = single[0].id.clone();
        assert!(id.contains("a"));
        engine.remove(&id).expect("remove");
        assert_eq!(engine.models().len(), 1);
        assert!(engine.remove("absent").is_err());
        assert!(engine.import_path(&src.join("absent.gguf")).is_err());

        // Persistance : rechargement depuis le fichier.
        let reloaded = LocalEngine::load(&data);
        assert_eq!(reloaded.models().len(), 1);
        assert_eq!(compat_level(1024 * 1024 * 1024), "ok");
        assert_eq!(compat_level(8 * 1024 * 1024 * 1024), "warn");
        assert_eq!(compat_level(20 * 1024 * 1024 * 1024), "heavy");
        let _ = std::fs::remove_dir_all(&data);
        let _ = std::fs::remove_dir_all(&src);
    }

    #[test]
    #[ignore = "dépend d'un GGUF réellement présent sur la machine"]
    fn parses_real_gguf_if_present() {
        let home = std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(PathBuf::from)
            .expect("dossier utilisateur");
        let files = collect_gguf(&[home.join("Downloads")]);
        let Some(path) = files.first() else {
            return;
        };
        let meta = parse_gguf(path).expect("GGUF réel illisible");
        assert!(meta.architecture.is_some(), "architecture absente");
        assert!(meta.context_length.is_some(), "contexte absent");
    }

    #[tokio::test]
    #[ignore = "télécharge llama-server et exécute un vrai GGUF"]
    async fn real_engine_answers_if_model_present() {
        let home = std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .map(PathBuf::from)
            .expect("dossier utilisateur");
        let files = collect_gguf(&[home.join("Downloads")]);
        let Some(path) = files.first() else {
            return;
        };
        let data = tmp_dir("real-engine");
        let engine = LocalEngine::load(&data);
        let imported = engine.import_path(path).expect("import");
        let id = imported[0].id.clone();
        let info = engine.ensure_running(&id).await.expect("llama-server");
        let client = reqwest::Client::new();
        let resp: serde_json::Value = client
            .post(format!(
                "http://127.0.0.1:{}/v1/chat/completions",
                info.port
            ))
            .json(&serde_json::json!({
                "model": id,
                "messages": [{"role": "user", "content": "Réponds simplement : bonjour"}],
                "max_tokens": 16,
                "temperature": 0
            }))
            .send()
            .await
            .expect("requête")
            .json()
            .await
            .expect("réponse JSON");
        let content = resp["choices"][0]["message"]["content"]
            .as_str()
            .unwrap_or("");
        assert!(!content.trim().is_empty(), "réponse vide : {resp}");
        assert!(engine.status().await.is_some());
        engine.stop().await;
        let _ = std::fs::remove_dir_all(&data);
    }

    #[tokio::test]
    async fn ensure_running_reports_unknown_model() {
        let data = tmp_dir("engine");
        let engine = LocalEngine::load(&data);
        let err = engine.ensure_running("absent").await.expect_err("inconnu");
        assert!(err.contains("introuvable"), "{err}");
        assert!(engine.status().await.is_none());
        assert!(engine.views().await.is_empty());
        let _ = std::fs::remove_dir_all(&data);
    }
}
