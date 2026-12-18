//! Terminal interactif du mode Code : shell lancé dans le dossier de travail,
//! entrées/sorties diffusées en flux vers xterm.js. Aucun PTY : les pipes
//! stdin/stdout/stderr suffisent pour un shell ligne à ligne, sans dépendance
//! native supplémentaire.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, Mutex};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::mpsc;

/// Événement émis par une session de terminal (données ou fin de processus).
#[derive(Debug, Clone)]
pub enum TerminalEvent {
    Data { id: String, data: String },
    Exit { id: String, code: Option<i32> },
}

pub type Emitter = Arc<dyn Fn(TerminalEvent) + Send + Sync>;

enum Cmd {
    Write(String),
    Close,
    StdoutEof,
}

struct Session {
    tx: mpsc::UnboundedSender<Cmd>,
}

/// Sessions de terminal actives, indexées par identifiant d'onglet.
#[derive(Default)]
pub struct TerminalManager {
    sessions: Mutex<HashMap<String, Session>>,
}

fn shell_command() -> Command {
    #[cfg(windows)]
    {
        let mut c = Command::new("cmd.exe");
        c.args(["/Q", "/D"]);
        c
    }
    #[cfg(not(windows))]
    {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string());
        Command::new(shell)
    }
}

impl TerminalManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Ouvre (ou rouvre) un shell dans `cwd` pour l'identifiant `id`.
    pub fn open(&self, id: &str, cwd: &PathBuf, emitter: Emitter) -> Result<(), String> {
        self.close(id);
        let mut cmd = shell_command();
        cmd.current_dir(cwd)
            .env("TERM", "xterm-256color")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            // CREATE_NO_WINDOW : pas de fenêtre console visible.
            cmd.creation_flags(0x0800_0000);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("lancement du shell impossible : {e}"))?;
        let stdin = child.stdin.take().ok_or("stdin du shell indisponible")?;
        let stdout = child.stdout.take().ok_or("stdout du shell indisponible")?;
        let stderr = child.stderr.take();
        let (tx, rx) = mpsc::unbounded_channel();

        // Lecture stdout → événements Data puis signal de fin au superviseur.
        {
            let em = emitter.clone();
            let id_out = id.to_string();
            let tx_eof = tx.clone();
            tokio::spawn(async move {
                let mut out = stdout;
                let mut buf = [0u8; 4096];
                loop {
                    match out.read(&mut buf).await {
                        Ok(0) | Err(_) => break,
                        Ok(n) => em(TerminalEvent::Data {
                            id: id_out.clone(),
                            data: String::from_utf8_lossy(&buf[..n]).to_string(),
                        }),
                    }
                }
                let _ = tx_eof.send(Cmd::StdoutEof);
            });
        }
        // Lecture stderr → mêmes événements Data (affichage d'erreurs).
        if let Some(mut err) = stderr {
            let em = emitter.clone();
            let id_err = id.to_string();
            tokio::spawn(async move {
                let mut buf = [0u8; 4096];
                loop {
                    match err.read(&mut buf).await {
                        Ok(0) | Err(_) => break,
                        Ok(n) => em(TerminalEvent::Data {
                            id: id_err.clone(),
                            data: String::from_utf8_lossy(&buf[..n]).to_string(),
                        }),
                    }
                }
            });
        }
        // Superviseur : possède le processus et son stdin, traite les entrées.
        {
            let id_sup = id.to_string();
            tokio::spawn(async move {
                let mut child = child;
                let mut stdin = Some(stdin);
                let mut rx = rx;
                while let Some(cmd) = rx.recv().await {
                    match cmd {
                        Cmd::Write(data) => {
                            if let Some(pipe) = stdin.as_mut() {
                                if pipe.write_all(data.as_bytes()).await.is_err()
                                    || pipe.flush().await.is_err()
                                {
                                    break;
                                }
                            }
                        }
                        Cmd::Close => {
                            let _ = child.kill().await;
                            let _ = child.wait().await;
                            emitter(TerminalEvent::Exit {
                                id: id_sup.clone(),
                                code: None,
                            });
                            return;
                        }
                        Cmd::StdoutEof => {
                            drop(stdin.take());
                            let code = match tokio::time::timeout(
                                std::time::Duration::from_secs(1),
                                child.wait(),
                            )
                            .await
                            {
                                Ok(Ok(status)) => status.code(),
                                _ => {
                                    let _ = child.kill().await;
                                    None
                                }
                            };
                            emitter(TerminalEvent::Exit {
                                id: id_sup.clone(),
                                code,
                            });
                            return;
                        }
                    }
                }
                drop(stdin.take());
                let _ = child.kill().await;
            });
        }
        self.sessions
            .lock()
            .map_err(|_| "verrou terminal empoisonné".to_string())?
            .insert(id.to_string(), Session { tx });
        Ok(())
    }

    /// Envoie des données au stdin du shell (retourne false si session inconnue).
    pub fn write(&self, id: &str, data: &str) -> bool {
        let Ok(map) = self.sessions.lock() else {
            return false;
        };
        match map.get(id) {
            Some(s) => s.tx.send(Cmd::Write(data.to_string())).is_ok(),
            None => false,
        }
    }

    /// Redimensionnement (sans PTY, seule l'existence de la session est vérifiée).
    pub fn resize(&self, id: &str, _cols: u16, _rows: u16) -> bool {
        self.sessions
            .lock()
            .map(|m| m.contains_key(id))
            .unwrap_or(false)
    }

    /// Ferme une session (tue le shell).
    pub fn close(&self, id: &str) -> bool {
        let removed = self.sessions.lock().ok().and_then(|mut map| map.remove(id));
        match removed {
            Some(s) => {
                let _ = s.tx.send(Cmd::Close);
                true
            }
            None => false,
        }
    }

    /// Ferme toutes les sessions (arrêt de l'application).
    pub fn close_all(&self) {
        let sessions = self
            .sessions
            .lock()
            .map(|mut m| m.drain().map(|(_, s)| s).collect::<Vec<_>>())
            .unwrap_or_default();
        for s in sessions {
            let _ = s.tx.send(Cmd::Close);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn shell_echoes_written_command() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let emitter: Emitter = Arc::new(move |ev| {
            let _ = tx.send(ev);
        });
        let mgr = TerminalManager::new();
        let dir = std::env::temp_dir();
        mgr.open("t1", &dir, emitter).expect("ouverture");
        assert!(mgr.write(
            "t1",
            "echo bonjour-confluo
"
        ));
        let mut seen = String::new();
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
        while tokio::time::Instant::now() < deadline {
            match tokio::time::timeout(std::time::Duration::from_millis(500), rx.recv()).await {
                Ok(Some(TerminalEvent::Data { data, .. })) => {
                    seen.push_str(&data);
                    if seen.contains("bonjour-confluo") {
                        break;
                    }
                }
                Ok(Some(TerminalEvent::Exit { .. })) | Ok(None) => break,
                Err(_) => {}
            }
        }
        assert!(seen.contains("bonjour-confluo"), "sortie : {seen:?}");
        assert!(!mgr.write("inconnu", "x"));
        assert!(mgr.close("t1"));
        assert!(!mgr.close("t1"));
    }
}
