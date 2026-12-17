//! Téléchargement direct de modèles GGUF depuis les hubs (Hugging Face,
//! ModelScope) avec reprise par requête HTTP `Range` : pause, reprise et
//! annulation. Les fichiers finis sont enregistrés dans le dossier `hub` du
//! dossier de données puis importés dans le moteur local.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use futures::StreamExt;
use serde::Serialize;
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;

use confluo_providers::http;

use crate::error::CmdError;

pub const HF_BASE: &str = "https://huggingface.co";
pub const MODELSCOPE_BASE: &str = "https://www.modelscope.cn";
const EVENT_EVERY: Duration = Duration::from_millis(180);
const CHUNK_FLUSH: usize = 512 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HubDownloadView {
    pub id: String,
    pub source: String,
    pub repo: String,
    pub name: String,
    /// Nombre de parties (1 pour un GGUF simple).
    pub files: usize,
    pub total: Option<u64>,
    pub received: u64,
    /// `downloading` | `paused` | `done` | `error` | `cancelled`
    pub status: String,
    pub error: Option<String>,
    /// Identifiant `local/<id>` une fois le modèle importé dans le moteur local.
    pub local_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct DownloadSpec {
    pub source: String,
    pub repo: String,
    pub files: Vec<String>,
    pub name: String,
    pub total: Option<u64>,
}

pub struct Entry {
    pub id: String,
    pub spec: DownloadSpec,
    pub dests: Vec<PathBuf>,
    pub received: u64,
    pub status: String,
    pub error: Option<String>,
    local_id: Option<String>,
    cancel: Option<CancellationToken>,
    paused: bool,
    cancelled: bool,
}

impl Entry {
    pub fn view(&self) -> HubDownloadView {
        HubDownloadView {
            id: self.id.clone(),
            source: self.spec.source.clone(),
            repo: self.spec.repo.clone(),
            name: self.spec.name.clone(),
            files: self.spec.files.len(),
            total: self.spec.total,
            received: self.received,
            status: self.status.clone(),
            error: self.error.clone(),
            local_id: self.local_id.clone(),
        }
    }
}

#[derive(Default)]
pub struct DownloadManager {
    entries: Mutex<HashMap<String, Entry>>,
}

impl DownloadManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn list(&self) -> Vec<HubDownloadView> {
        let mut list: Vec<HubDownloadView> = self
            .entries
            .lock()
            .map(|m| m.values().map(Entry::view).collect())
            .unwrap_or_default();
        list.sort_by(|a, b| a.name.cmp(&b.name));
        list
    }

    pub fn view(&self, id: &str) -> Option<HubDownloadView> {
        self.entries
            .lock()
            .ok()
            .and_then(|m| m.get(id).map(Entry::view))
    }

    /// Copie des métadonnées et destinations pour le worker de téléchargement.
    pub fn spec_and_dests(&self, id: &str) -> Option<(DownloadSpec, Vec<PathBuf>)> {
        self.entries
            .lock()
            .ok()
            .and_then(|m| m.get(id).map(|e| (e.spec.clone(), e.dests.clone())))
    }

    /// Enregistre un téléchargement et renvoie son jeton d'annulation.
    pub fn install(
        &self,
        id: String,
        spec: DownloadSpec,
        dests: Vec<PathBuf>,
    ) -> (HubDownloadView, CancellationToken) {
        let token = CancellationToken::new();
        let entry = Entry {
            id: id.clone(),
            spec,
            dests,
            received: 0,
            status: "downloading".into(),
            error: None,
            local_id: None,
            cancel: Some(token.clone()),
            paused: false,
            cancelled: false,
        };
        let view = entry.view();
        if let Ok(mut m) = self.entries.lock() {
            m.insert(id, entry);
        }
        (view, token)
    }

    /// Prépare une reprise : nouveau jeton, statut « downloading ».
    pub fn resume(&self, id: &str) -> Option<CancellationToken> {
        let mut m = self.entries.lock().ok()?;
        let e = m.get_mut(id)?;
        if !matches!(e.status.as_str(), "paused" | "error") {
            return None;
        }
        let token = CancellationToken::new();
        e.cancel = Some(token.clone());
        e.paused = false;
        e.cancelled = false;
        e.status = "downloading".into();
        e.error = None;
        Some(token)
    }

    /// Demande une pause : le worker garde le fichier `.part`.
    pub fn pause(&self, id: &str) -> bool {
        let Ok(mut m) = self.entries.lock() else {
            return false;
        };
        let Some(e) = m.get_mut(id) else {
            return false;
        };
        if e.status != "downloading" {
            return false;
        }
        e.paused = true;
        e.status = "paused".into();
        if let Some(t) = &e.cancel {
            t.cancel();
        }
        true
    }

    /// Annule définitivement (le worker supprime les `.part`).
    pub fn cancel(&self, id: &str) -> bool {
        let Ok(mut m) = self.entries.lock() else {
            return false;
        };
        let Some(e) = m.get_mut(id) else {
            return false;
        };
        e.cancelled = true;
        e.paused = false;
        // Un téléchargement en pause n'a plus de worker pour constater l'annulation.
        if e.status == "paused" {
            e.status = "cancelled".into();
        }
        if let Some(t) = &e.cancel {
            t.cancel();
        }
        true
    }

    /// Vrai si l'annulation demandée était une pause.
    pub fn was_paused(&self, id: &str) -> bool {
        self.entries
            .lock()
            .ok()
            .and_then(|m| m.get(id).map(|e| e.paused))
            .unwrap_or(false)
    }

    pub fn was_cancelled(&self, id: &str) -> bool {
        self.entries
            .lock()
            .ok()
            .and_then(|m| m.get(id).map(|e| e.cancelled))
            .unwrap_or(false)
    }

    pub fn set_received(&self, id: &str, received: u64) {
        if let Ok(mut m) = self.entries.lock()
            && let Some(e) = m.get_mut(id)
        {
            e.received = received.max(e.received);
        }
    }

    pub fn finish(&self, id: &str, status: &str, error: Option<String>) {
        if let Ok(mut m) = self.entries.lock()
            && let Some(e) = m.get_mut(id)
        {
            e.status = status.to_string();
            e.error = error;
            if status == "done" {
                if let Some(total) = e.spec.total {
                    e.received = total;
                }
                e.cancel = None;
            }
        }
    }

    pub fn remove(&self, id: &str) {
        if let Ok(mut m) = self.entries.lock() {
            m.remove(id);
        }
    }

    /// Mémorise le modèle local issu du téléchargement.
    pub fn set_local_id(&self, id: &str, local_id: &str) {
        if let Ok(mut m) = self.entries.lock()
            && let Some(e) = m.get_mut(id)
        {
            e.local_id = Some(local_id.to_string());
        }
    }

    pub fn pause_all(&self) {
        if let Ok(m) = self.entries.lock() {
            for e in m.values() {
                if e.status == "downloading"
                    && let Some(t) = &e.cancel
                {
                    t.cancel();
                }
            }
        }
    }
}

/// Dossier de stockage des modèles téléchargés depuis les hubs.
pub fn hub_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("hub")
}

/// URL de téléchargement direct d'un fichier d'un dépôt.
pub fn file_url(source: &str, repo: &str, file: &str) -> String {
    let path: String = file
        .split('/')
        .map(encode_segment)
        .collect::<Vec<_>>()
        .join("/");
    match source {
        "modelscope" => format!("{MODELSCOPE_BASE}/models/{repo}/resolve/master/{path}"),
        _ => format!("{HF_BASE}/{repo}/resolve/main/{path}"),
    }
}

fn encode_segment(seg: &str) -> String {
    let mut out = String::with_capacity(seg.len());
    for b in seg.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Nom de fichier local sûr : `proprietaire--depot--fichier.gguf`.
pub fn local_file_name(repo: &str, file: &str) -> String {
    let mut parts = repo.split('/');
    let owner = parts.next().unwrap_or("hub");
    let name = parts.next().unwrap_or("model");
    let base = file.rsplit('/').next().unwrap_or(file);
    let clean = |s: &str| -> String {
        s.chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                    c
                } else {
                    '_'
                }
            })
            .collect()
    };
    let prefix = format!("{}--{}", clean(owner), clean(name));
    let base_clean = clean(base);
    // Le préfixe ne doit pas dépasser une longueur raisonnable pour rester lisible.
    let prefix: String = prefix.chars().take(64).collect();
    format!("{prefix}--{base_clean}")
}

/// Issue d'un transfert de partie.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransferOutcome {
    Completed,
    /// Annulation demandée (pause ou abandon, à décider par l'appelant).
    Interrupted,
}

/// Télécharge (ou reprend) `url` dans `part`, en ajoutant au fichier existant
/// via l'en-tête `Range`. `on_progress` reçoit le nombre d'octets totale de la
/// partie (existants compris).
pub async fn fetch_to_part(
    client: &reqwest::Client,
    url: &str,
    part: &Path,
    cancel: &CancellationToken,
    mut on_progress: impl FnMut(u64),
) -> Result<TransferOutcome, String> {
    if let Some(dir) = part.parent() {
        tokio::fs::create_dir_all(dir)
            .await
            .map_err(|e| format!("dossier de téléchargement inaccessible : {e}"))?;
    }
    let existing = tokio::fs::metadata(part)
        .await
        .map(|m| m.len())
        .unwrap_or(0);
    let mut req = client.get(url);
    if existing > 0 {
        req = req.header("Range", format!("bytes={existing}-"));
    }
    let resp = tokio::select! {
        biased;
        () = cancel.cancelled() => return Ok(TransferOutcome::Interrupted),
        r = req.send() => r.map_err(|e| format!("requête refusée : {e}"))?,
    };
    let status = resp.status();
    if status.as_u16() == 416 && existing > 0 {
        // Le fichier partiel couvre déjà toute la ressource.
        on_progress(existing);
        return Ok(TransferOutcome::Completed);
    }
    if status.as_u16() == 206 {
        // Reprise acceptée : on complète le fichier existant.
    } else if status.is_success() {
        // Le serveur ignore `Range` : on repart de zéro.
        on_progress(0);
    } else {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!(
            "HTTP {} : {}",
            status.as_u16(),
            http::error_message(&body)
        ));
    }
    let append = status.as_u16() == 206 && existing > 0;
    let mut file = tokio::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .append(append)
        .truncate(!append)
        .open(part)
        .await
        .map_err(|e| format!("écriture du fichier partiel impossible : {e}"))?;
    let mut received = if append { existing } else { 0 };
    let initial = received;
    let mut last_emit = Instant::now();
    let mut pending_bytes = 0usize;
    let mut stream = resp.bytes_stream();
    loop {
        let chunk = tokio::select! {
            biased;
            () = cancel.cancelled() => {
                let _ = file.flush().await;
                return Ok(TransferOutcome::Interrupted);
            }
            c = stream.next() => c,
        };
        match chunk {
            None => break,
            Some(Err(e)) => {
                let _ = file.flush().await;
                return Err(format!("téléchargement interrompu : {e}"));
            }
            Some(Ok(bytes)) => {
                if bytes.is_empty() {
                    continue;
                }
                file.write_all(&bytes)
                    .await
                    .map_err(|e| format!("écriture impossible : {e}"))?;
                received += bytes.len() as u64;
                pending_bytes += bytes.len();
                if pending_bytes >= CHUNK_FLUSH {
                    let _ = file.flush().await;
                    pending_bytes = 0;
                }
                if last_emit.elapsed() >= EVENT_EVERY {
                    let _ = file.flush().await;
                    on_progress(received);
                    last_emit = Instant::now();
                }
            }
        }
    }
    let _ = file.flush().await;
    drop(file);
    if received > initial || initial == 0 {
        on_progress(received);
    }
    Ok(TransferOutcome::Completed)
}

/// Supprime les fichiers `.part` d'un téléchargement annulé.
pub fn cleanup_parts(dests: &[PathBuf]) {
    for dest in dests {
        let part = part_path(dest);
        let _ = std::fs::remove_file(part);
    }
}

/// Chemin du fichier partiel associé à une destination finale.
pub fn part_path(dest: &Path) -> PathBuf {
    let mut s = dest.as_os_str().to_os_string();
    s.push(".part");
    PathBuf::from(s)
}

/// Déplace les `.part` terminés vers leur nom final (idempotent).
pub fn finalize_parts(dests: &[PathBuf]) -> Result<Vec<PathBuf>, String> {
    let mut out = Vec::with_capacity(dests.len());
    for dest in dests {
        let part = part_path(dest);
        if part.exists() {
            if dest.exists() {
                let _ = std::fs::remove_file(&part);
            } else {
                std::fs::rename(&part, dest)
                    .map_err(|e| format!("renommage de {} impossible : {e}", dest.display()))?;
            }
        } else if !dest.exists() {
            return Err(format!("fichier final absent : {}", dest.display()));
        }
        out.push(dest.clone());
    }
    Ok(out)
}

/// Erreur applicative uniforme pour les commandes de téléchargement.
pub fn cmd_err(message: impl Into<String>) -> CmdError {
    CmdError::new("download", message.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read as _, Write as _};
    use std::net::TcpListener;

    #[test]
    fn urls_and_names() {
        assert_eq!(
            file_url("huggingface", "bartowski/Foo-GGUF", "Foo-Q4_K_M.gguf"),
            "https://huggingface.co/bartowski/Foo-GGUF/resolve/main/Foo-Q4_K_M.gguf"
        );
        assert_eq!(
            file_url("modelscope", "Qwen/Foo-GGUF", "sub/Foo Q4.gguf"),
            "https://www.modelscope.cn/models/Qwen/Foo-GGUF/resolve/master/sub/Foo%20Q4.gguf"
        );
        assert_eq!(
            local_file_name("u/m", "sub/model Q4.gguf"),
            "u--m--model_Q4.gguf"
        );
        assert_eq!(
            local_file_name("owner/repo", "model-Q4_K_M-00001-of-00002.gguf"),
            "owner--repo--model-Q4_K_M-00001-of-00002.gguf"
        );
    }

    #[test]
    fn manager_tracks_states_and_pause() {
        let m = DownloadManager::new();
        let spec = DownloadSpec {
            source: "huggingface".into(),
            repo: "u/m".into(),
            files: vec!["a.gguf".into()],
            name: "a".into(),
            total: Some(100),
        };
        let (view, token) = m.install("d1".into(), spec, vec![PathBuf::from("/tmp/a.gguf")]);
        assert_eq!(view.status, "downloading");
        assert!(m.pause("d1"));
        assert!(token.is_cancelled());
        assert!(m.was_paused("d1"));
        let token2 = m.resume("d1").expect("reprise");
        assert!(!token2.is_cancelled());
        assert!(m.resume("d1").is_none(), "pas de reprise si déjà en cours");
        assert!(!m.was_paused("d1"));
        m.set_received("d1", 40);
        assert_eq!(m.view("d1").expect("vue").received, 40);
        m.finish("d1", "done", None);
        assert_eq!(m.view("d1").expect("vue").received, 100);
        m.remove("d1");
        assert!(m.list().is_empty());
    }

    #[tokio::test]
    async fn fetch_resumes_from_partial_file() {
        let dir = std::env::temp_dir().join(format!("confluo-dl-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir_all(&dir).await.expect("mkdir");
        let part = dir.join("modele.gguf.part");
        // Première tentative : le serveur envoie 5 octets puis coupe la connexion.
        std::fs::write(&part, b"HELLO").expect("part initial");

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let handle = std::thread::spawn(move || {
            for _ in 0..1 {
                let (mut sock, _) = listener.accept().expect("accept");
                let mut buf = [0u8; 2048];
                let n = sock.read(&mut buf).expect("read");
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                assert!(
                    req.to_ascii_lowercase().contains("range: bytes=5-"),
                    "en-tête Range attendu, reçu : {req}"
                );
                let body = b"WORLD";
                let head = format!(
                    "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes 5-9/10\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                sock.write_all(head.as_bytes()).expect("head");
                sock.write_all(body).expect("body");
                sock.flush().expect("flush");
            }
        });

        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .build()
            .expect("client");
        let url = format!("http://127.0.0.1:{port}/modele.gguf");
        let cancel = CancellationToken::new();
        let outcome = fetch_to_part(&client, &url, &part, &cancel, |_| {})
            .await
            .expect("transfert");
        assert_eq!(outcome, TransferOutcome::Completed);
        handle.join().expect("serveur");
        let content = std::fs::read(&part).expect("contenu");
        assert_eq!(content, b"HELLOWORLD");

        let dest = dir.join("modele.gguf");
        let done = finalize_parts(std::slice::from_ref(&dest)).expect("finalisation");
        assert_eq!(done.len(), 1);
        assert_eq!(std::fs::read(&dest).expect("final"), b"HELLOWORLD");
        assert!(!part.exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn cancelled_transfer_keeps_part_and_stops() {
        let dir = std::env::temp_dir().join(format!("confluo-dl2-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir_all(&dir).await.expect("mkdir");
        let part = dir.join("x.gguf.part");
        std::fs::write(&part, b"ABC").expect("part");
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        std::thread::spawn(move || {
            let (mut sock, _) = listener.accept().expect("accept");
            let mut buf = [0u8; 1024];
            let _ = sock.read(&mut buf);
            let _ = sock.write_all(
                b"HTTP/1.1 206 Partial Content\r\nContent-Length: 3\r\nConnection: close\r\n\r\n",
            );
            let _ = sock.flush();
            // Laisse le temps à l'annulation d'arriver avant le corps.
            std::thread::sleep(Duration::from_millis(200));
            let _ = sock.write_all(b"DEF");
            let _ = sock.flush();
        });
        let client = reqwest::Client::builder().build().expect("client");
        let cancel = CancellationToken::new();
        let token = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(20)).await;
            token.cancel();
        });
        let url = format!("http://127.0.0.1:{port}/x.gguf");
        let outcome = fetch_to_part(&client, &url, &part, &cancel, |_| {})
            .await
            .expect("transfert");
        assert_eq!(outcome, TransferOutcome::Interrupted);
        // Le fichier partiel est conservé pour la reprise.
        assert!(part.exists());
        let _ = std::fs::remove_dir_all(dir);
    }
}
