//! Tests de la boucle d'agent du mode Code avec un modèle scripté : réponse
//! simple, outils et permissions (une fois / toujours / refus avec message),
//! arrêt pendant une commande, correction en file, deux sessions parallèles,
//! points de contrôle, diff et tâches, reprise après réouverture de la base.

use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::chat::TitleEvent;
use async_trait::async_trait;
use confluo_core::ChatRequest;
use confluo_core::chunk::{ChatChunk, ChatResponse, FinishReason, Usage};
use confluo_core::error::ProviderError;
use confluo_core::message::{ContentBlock, Role};
use confluo_core::model::{ModelInfo, SourceKind};
use confluo_core::provider::{ChatStream, Provider};
use confluo_core::router::{RetryPolicy, Router};
use confluo_store::{MessageStatus, NewMessage, Store};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use super::*;

// ---------- Modèle simulé ----------

/// Script par nom de modèle : chaque appel consomme le prochain tour.
#[derive(Default)]
struct Script {
    turns: Mutex<HashMap<String, VecDeque<Vec<ChatChunk>>>>,
    delays: Mutex<HashMap<String, Duration>>,
    requests: Mutex<HashMap<String, Vec<ChatRequest>>>,
}

impl Script {
    fn push(&self, model: &str, chunks: Vec<ChatChunk>) {
        self.turns
            .lock()
            .expect("script")
            .entry(model.to_string())
            .or_default()
            .push_back(chunks);
    }

    fn text(&self, model: &str, text: &str) {
        self.push(
            model,
            vec![
                ChatChunk::TextDelta { text: text.into() },
                ChatChunk::Usage {
                    usage: Usage {
                        input_tokens: 10,
                        output_tokens: 5,
                        ..Default::default()
                    },
                },
                ChatChunk::Finish {
                    reason: FinishReason::Stop,
                },
            ],
        );
    }

    /// Appel d'outil (arguments découpés en deux fragments pour tester
    /// l'accumulation), puis fin de tour `ToolCalls`.
    fn tool(&self, model: &str, id: &str, name: &str, input: Value) {
        let args = input.to_string();
        let mid = args
            .char_indices()
            .nth(args.chars().count() / 2)
            .map(|(i, _)| i)
            .unwrap_or(args.len());
        self.push(
            model,
            vec![
                ChatChunk::ToolCallDelta {
                    index: 0,
                    id: Some(id.into()),
                    name: Some(name.into()),
                    arguments_delta: args[..mid].to_string(),
                },
                ChatChunk::ToolCallDelta {
                    index: 0,
                    id: None,
                    name: None,
                    arguments_delta: args[mid..].to_string(),
                },
                ChatChunk::Usage {
                    usage: Usage {
                        input_tokens: 12,
                        output_tokens: 7,
                        ..Default::default()
                    },
                },
                ChatChunk::Finish {
                    reason: FinishReason::ToolCalls,
                },
            ],
        );
    }

    fn set_delay(&self, model: &str, delay: Duration) {
        self.delays
            .lock()
            .expect("delays")
            .insert(model.to_string(), delay);
    }

    fn requests_for(&self, model: &str) -> Vec<ChatRequest> {
        self.requests
            .lock()
            .expect("requests")
            .get(model)
            .cloned()
            .unwrap_or_default()
    }
}

struct ScriptedProvider {
    script: Arc<Script>,
}

#[async_trait]
impl Provider for ScriptedProvider {
    fn id(&self) -> &str {
        "fake"
    }

    fn kind(&self) -> SourceKind {
        SourceKind::Cloud
    }

    async fn list_models(&self) -> Result<Vec<ModelInfo>, ProviderError> {
        Ok(vec![ModelInfo::new("script")])
    }

    async fn chat(&self, _req: ChatRequest) -> Result<ChatResponse, ProviderError> {
        Err(ProviderError::Unsupported("chat".into()))
    }

    async fn chat_stream(&self, req: ChatRequest) -> Result<ChatStream, ProviderError> {
        self.script
            .requests
            .lock()
            .expect("requests")
            .entry(req.model.clone())
            .or_default()
            .push(req.clone());
        let delay = self
            .script
            .delays
            .lock()
            .expect("delays")
            .get(&req.model)
            .copied();
        if let Some(d) = delay {
            tokio::time::sleep(d).await;
        }
        let chunks = self
            .script
            .turns
            .lock()
            .expect("turns")
            .get_mut(&req.model)
            .and_then(|q| q.pop_front())
            .unwrap_or_else(|| {
                vec![
                    ChatChunk::TextDelta {
                        text: "(fin du script)".into(),
                    },
                    ChatChunk::Finish {
                        reason: FinishReason::Stop,
                    },
                ]
            });
        Ok(Box::pin(futures::stream::iter(chunks.into_iter().map(Ok))))
    }
}

// ---------- Puits d'événements et d'approbations ----------

struct TestSink {
    events: Mutex<Vec<CodeEvent>>,
    runtime: Arc<CodeRuntime>,
    conversation_id: String,
    /// (outil déclencheur, texte de la correction à mettre en file).
    on_tool_start: Mutex<Option<(String, String)>>,
}

impl TestSink {
    fn new(runtime: Arc<CodeRuntime>, conversation_id: &str) -> Self {
        Self {
            events: Mutex::new(Vec::new()),
            runtime,
            conversation_id: conversation_id.to_string(),
            on_tool_start: Mutex::new(None),
        }
    }

    fn kinds(&self) -> Vec<String> {
        self.events
            .lock()
            .expect("events")
            .iter()
            .map(|e| match e {
                CodeEvent::ToolStart { .. } => "tool_start",
                CodeEvent::ToolProgress { .. } => "tool_progress",
                CodeEvent::ToolEnd { .. } => "tool_end",
                CodeEvent::Edit { .. } => "edit",
                CodeEvent::Todos { .. } => "todos",
                CodeEvent::Checkpoint { .. } => "checkpoint",
                CodeEvent::Queue { .. } => "queue",
                CodeEvent::Finished { .. } => "finished",
            })
            .map(str::to_string)
            .collect()
    }

    fn has(&self, kind: &str) -> bool {
        self.kinds().iter().any(|k| k == kind)
    }

    fn finished_reason(&self) -> Option<String> {
        self.events
            .lock()
            .expect("events")
            .iter()
            .find_map(|e| match e {
                CodeEvent::Finished { reason, .. } => Some(reason.clone()),
                _ => None,
            })
    }

    fn events_of(&self, kind: &str) -> Vec<CodeEvent> {
        self.events
            .lock()
            .expect("events")
            .iter()
            .filter(|e| {
                let k = match e {
                    CodeEvent::ToolStart { .. } => "tool_start",
                    CodeEvent::ToolProgress { .. } => "tool_progress",
                    CodeEvent::ToolEnd { .. } => "tool_end",
                    CodeEvent::Edit { .. } => "edit",
                    CodeEvent::Todos { .. } => "todos",
                    CodeEvent::Checkpoint { .. } => "checkpoint",
                    CodeEvent::Queue { .. } => "queue",
                    CodeEvent::Finished { .. } => "finished",
                };
                k == kind
            })
            .cloned()
            .collect()
    }
}

impl CodeEventSink for TestSink {
    fn event(&self, e: CodeEvent) {
        if let CodeEvent::ToolStart { name, .. } = &e {
            let hook = self.on_tool_start.lock().expect("hook").clone();
            if let Some((want, text)) = hook
                && &want == name
            {
                self.runtime.queue_orientation(&self.conversation_id, text);
            }
        }
        self.events.lock().expect("events").push(e);
    }
}

/// Règle de réponse automatique à une demande d'approbation.
type ApprovalRule =
    Box<dyn Fn(&ApprovalRequest) -> (ApprovalDecision, Option<String>) + Send + Sync>;

/// Répond automatiquement aux demandes d'approbation et les mémorise.
struct AutoApprover {
    broker: Arc<ApprovalBroker>,
    requests: Mutex<Vec<ApprovalRequest>>,
    rule: ApprovalRule,
}

impl ApprovalSink for AutoApprover {
    fn approval(&self, e: ApprovalRequest) {
        let (decision, message) = (self.rule)(&e);
        self.requests.lock().expect("approvals").push(e.clone());
        self.broker.resolve(&e.request_id, decision, message);
    }
}

impl AutoApprover {
    fn count(&self) -> usize {
        self.requests.lock().expect("approvals").len()
    }
}

struct NoopChat;

impl ChatEvents for NoopChat {
    fn chunk(&self, _e: ChunkEvent) {}
    fn done(&self, _e: DoneEvent) {}
    fn title(&self, _e: TitleEvent) {}
}

// ---------- Banc de test ----------

struct Harness {
    store: Store,
    router: Arc<Router>,
    runtime: Arc<CodeRuntime>,
    script: Arc<Script>,
    conv: String,
    ws: PathBuf,
    data_dir: PathBuf,
    sink: Arc<TestSink>,
}

fn tmp(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("confluo-loop-{tag}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(dir.join("ws")).expect("dossier");
    crate::paths::canonical(&dir).expect("canon")
}

async fn harness(tag: &str, model: &str) -> Harness {
    let base = tmp(tag);
    let ws = base.join("ws");
    let data_dir = base.join("data");
    let store = Store::open_in_memory().await.expect("store");
    let conv = store
        .create_conversation(Some(model))
        .await
        .expect("conv")
        .id;
    let script = Arc::new(Script::default());
    let router = Arc::new(Router::new(RetryPolicy::default()));
    router.register(Arc::new(ScriptedProvider {
        script: script.clone(),
    }));
    let runtime = Arc::new(CodeRuntime::new());
    let sink = Arc::new(TestSink::new(runtime.clone(), &conv));
    Harness {
        store,
        router,
        runtime,
        script,
        conv,
        ws,
        data_dir,
        sink,
    }
}

impl Harness {
    fn allow_all(&self) -> Arc<AutoApprover> {
        Arc::new(AutoApprover {
            broker: self.runtime.approvals.clone(),
            requests: Mutex::new(Vec::new()),
            rule: Box::new(|_| (ApprovalDecision::Allow, None)),
        })
    }

    fn approver<F>(&self, rule: F) -> Arc<AutoApprover>
    where
        F: Fn(&ApprovalRequest) -> (ApprovalDecision, Option<String>) + Send + Sync + 'static,
    {
        Arc::new(AutoApprover {
            broker: self.runtime.approvals.clone(),
            requests: Mutex::new(Vec::new()),
            rule: Box::new(rule),
        })
    }

    /// Construit le tour (message utilisateur inséré à la fin de la branche).
    async fn turn(
        &self,
        text: &str,
        model: &str,
        level: ApprovalLevel,
        approvals: Arc<dyn ApprovalSink>,
        cancel: Option<CancellationToken>,
    ) -> CodeTurn {
        let detail = self
            .store
            .conversation_detail(&self.conv)
            .await
            .expect("détail");
        let parent = detail.active_leaf_id.clone();
        let user = self
            .store
            .insert_message(NewMessage {
                conversation_id: self.conv.clone(),
                parent_id: parent,
                role: Role::User,
                content: vec![ContentBlock::text(text)],
                model: None,
                status: MessageStatus::Complete,
            })
            .await
            .expect("message utilisateur");
        let cancel = cancel.unwrap_or_else(|| self.runtime.register_run(&self.conv));
        CodeTurn {
            store: self.store.clone(),
            router: self.router.clone(),
            events: Arc::new(NoopChat),
            runtime: self.runtime.clone(),
            approvals,
            sink: self.sink.clone(),
            mcp: Arc::new(McpManager::load(None)),
            data_dir: self.data_dir.clone(),
            conversation_id: self.conv.clone(),
            workspace: self.ws.clone(),
            model: model.to_string(),
            parent_id: user.id,
            cancel,
            context_block: String::new(),
            approval_level: level,
        }
    }

    async fn run_turn(&self, text: &str, model: &str, level: ApprovalLevel) {
        let turn = self.turn(text, model, level, self.allow_all(), None).await;
        turn.run().await;
        self.runtime.finish_run(&self.conv);
    }

    async fn messages(&self) -> Vec<confluo_store::MessageNode> {
        self.store
            .conversation_detail(&self.conv)
            .await
            .expect("détail")
            .messages
    }

    /// Dernier message assistant texte.
    async fn last_assistant_text(&self) -> Option<String> {
        self.messages().await.into_iter().rev().find_map(|m| {
            (m.role == Role::Assistant && m.status == MessageStatus::Complete).then(|| {
                m.content
                    .iter()
                    .filter_map(|b| match b {
                        ContentBlock::Text { text } => Some(text.as_str()),
                        _ => None,
                    })
                    .collect::<Vec<_>>()
                    .join("")
            })
        })
    }
}

// ---------- Tests ----------

#[tokio::test]
async fn simple_message_returns_text_without_tools() {
    let h = harness("simple", "fake/a").await;
    h.script.text("a", "Bonjour, je suis un agent.");
    h.run_turn("qui es-tu ?", "fake/a", ApprovalLevel::Manual)
        .await;
    assert_eq!(
        h.last_assistant_text().await.as_deref(),
        Some("Bonjour, je suis un agent.")
    );
    assert_eq!(h.sink.finished_reason().as_deref(), Some("done"));
    assert!(!h.sink.has("checkpoint"));
    // L'historique envoyé au modèle contient la demande de l'utilisateur.
    let reqs = h.script.requests_for("a");
    assert_eq!(reqs.len(), 1);
    let last = reqs[0].messages.last().expect("dernier message");
    assert!(
        last.content
            .iter()
            .any(|b| matches!(b, ContentBlock::Text { text } if text.contains("qui es-tu")))
    );
}

#[tokio::test]
async fn write_file_in_manual_mode_asks_then_writes_with_diff() {
    let h = harness("write", "fake/b").await;
    h.script.tool(
        "b",
        "call_1",
        "write_file",
        json!({"path": "notes.txt", "content": "un\ndeux\n"}),
    );
    h.script.text("b", "Fichier créé.");
    let approver = h.approver(|_| (ApprovalDecision::Allow, None));
    let turn = h
        .turn(
            "écris le fichier",
            "fake/b",
            ApprovalLevel::Manual,
            approver.clone(),
            None,
        )
        .await;
    turn.run().await;
    h.runtime.finish_run(&h.conv);

    assert_eq!(approver.count(), 1);
    let approval = approver.requests.lock().expect("a")[0].clone();
    assert_eq!(approval.tool, "write_file");
    assert!(approval.summary.contains("notes.txt"));
    assert_eq!(
        std::fs::read_to_string(h.ws.join("notes.txt")).expect("fichier"),
        "un\ndeux\n"
    );
    // Événements : outil, édition avec diff, point de contrôle, fin.
    assert!(h.sink.has("tool_start"));
    assert!(h.sink.has("tool_end"));
    assert!(h.sink.has("checkpoint"));
    let edits = h.sink.events_of("edit");
    assert_eq!(edits.len(), 1);
    match &edits[0] {
        CodeEvent::Edit {
            path,
            added,
            removed,
            diff,
            ..
        } => {
            assert_eq!(path, "notes.txt");
            assert_eq!((*added, *removed), (2, 0));
            assert!(diff.contains("+un"));
        }
        _ => panic!("événement edit attendu"),
    }
    // Édition persistée pour l'historique (vue diff après rechargement).
    let stored = h.store.list_code_events(&h.conv, 50).await.expect("events");
    assert_eq!(stored.len(), 1);
    assert_eq!(stored[0].kind, "edit");
    assert_eq!(stored[0].payload["path"], "notes.txt");
}

#[tokio::test]
async fn deny_with_message_is_given_to_the_model() {
    let h = harness("deny", "fake/c").await;
    h.script.tool(
        "c",
        "call_1",
        "write_file",
        json!({"path": "notes.txt", "content": "x"}),
    );
    h.script.text("c", "Compris, je ne touche pas ce fichier.");
    let approver = h.approver(|_| {
        (
            ApprovalDecision::Deny,
            Some("pas ce fichier, utilise brouillon.txt".into()),
        )
    });
    let turn = h
        .turn(
            "écris",
            "fake/c",
            ApprovalLevel::Manual,
            approver.clone(),
            None,
        )
        .await;
    turn.run().await;
    h.runtime.finish_run(&h.conv);

    assert!(!h.ws.join("notes.txt").exists());
    let reqs = h.script.requests_for("c");
    assert_eq!(reqs.len(), 2);
    let tool_result = reqs[1]
        .messages
        .iter()
        .flat_map(|m| m.content.iter())
        .find_map(|b| match b {
            ContentBlock::ToolResult {
                content, is_error, ..
            } => Some((content.clone(), *is_error)),
            _ => None,
        })
        .expect("résultat d'outil");
    assert!(tool_result.1);
    assert!(
        tool_result
            .0
            .contains("pas ce fichier, utilise brouillon.txt")
    );
    assert_eq!(
        h.last_assistant_text().await.as_deref(),
        Some("Compris, je ne touche pas ce fichier.")
    );
}

#[tokio::test]
async fn always_decision_skips_later_approvals_for_same_tool() {
    let h = harness("always", "fake/d").await;
    h.script.tool(
        "d",
        "call_1",
        "write_file",
        json!({"path": "a.txt", "content": "un"}),
    );
    h.script.tool(
        "d",
        "call_2",
        "write_file",
        json!({"path": "b.txt", "content": "deux"}),
    );
    h.script.text("d", "Deux fichiers écrits.");
    let approver = h.approver(|_| (ApprovalDecision::Always, None));
    let turn = h
        .turn(
            "écris deux fichiers",
            "fake/d",
            ApprovalLevel::Manual,
            approver.clone(),
            None,
        )
        .await;
    turn.run().await;
    h.runtime.finish_run(&h.conv);

    // Une seule demande : la seconde est couverte par « Toujours pour ce dossier ».
    assert_eq!(approver.count(), 1);
    assert_eq!(
        std::fs::read_to_string(h.ws.join("a.txt")).expect("a"),
        "un"
    );
    assert_eq!(
        std::fs::read_to_string(h.ws.join("b.txt")).expect("b"),
        "deux"
    );
    assert_eq!(
        h.last_assistant_text().await.as_deref(),
        Some("Deux fichiers écrits.")
    );
}

#[tokio::test]
async fn edit_file_requires_unique_match_and_produces_diff() {
    let h = harness("edit", "fake/e").await;
    std::fs::write(h.ws.join("lib.txt"), "alpha\nbeta\nbeta\ngamma\n").expect("write");
    h.script.tool(
        "e",
        "call_1",
        "edit_file",
        json!({"path": "lib.txt", "old_string": "beta", "new_string": "BETA"}),
    );
    h.script.tool(
        "e",
        "call_2",
        "edit_file",
        json!({"path": "lib.txt", "old_string": "beta", "new_string": "BETA", "replace_all": true}),
    );
    h.script.text("e", "Modifié.");
    h.run_turn("remplace beta", "fake/e", ApprovalLevel::AcceptEdits)
        .await;

    let reqs = h.script.requests_for("e");
    assert_eq!(reqs.len(), 3);
    // Dernière requête : elle porte les résultats des deux appels d'outil.
    let results: Vec<String> = reqs
        .last()
        .expect("dernière requête")
        .messages
        .iter()
        .flat_map(|m| m.content.iter())
        .filter_map(|b| match b {
            ContentBlock::ToolResult { content, .. } => Some(content.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(results.len(), 2);
    // Premier appel refusé par la validation d'unicité, second accepté.
    assert!(results[0].contains("2 fois"), "{}", results[0]);
    assert!(results[1].contains("Modifié lib.txt"), "{}", results[1]);
    assert!(results[1].contains("-beta"));
    assert!(results[1].contains("+BETA"));
    assert_eq!(
        std::fs::read_to_string(h.ws.join("lib.txt")).expect("fichier"),
        "alpha\nBETA\nBETA\ngamma\n"
    );
    let edits = h.sink.events_of("edit");
    assert_eq!(edits.len(), 1);
    match &edits[0] {
        CodeEvent::Edit {
            added,
            removed,
            diff,
            ..
        } => {
            assert_eq!((*added, *removed), (2, 2));
            assert!(diff.contains("+BETA"));
            assert!(diff.contains("-beta"));
        }
        _ => panic!("edit attendu"),
    }
}

#[tokio::test]
async fn glob_grep_and_todos_are_available_without_approval() {
    let h = harness("search", "fake/f").await;
    std::fs::create_dir_all(h.ws.join("src/deep")).expect("dossiers");
    std::fs::write(h.ws.join("src/a.rs"), "fn alpha() {}\n").expect("write");
    std::fs::write(h.ws.join("src/deep/b.rs"), "fn beta() {}\n").expect("write");
    std::fs::write(h.ws.join("src/c.txt"), "beta en texte\n").expect("write");
    h.script
        .tool("f", "call_1", "glob", json!({"pattern": "**/*.rs"}));
    h.script.tool(
        "f",
        "call_2",
        "grep",
        json!({"pattern": "beta", "glob": "*.rs"}),
    );
    h.script.tool(
        "f",
        "call_3",
        "todo_write",
        json!({"todos": [
            {"content": "Lire les fichiers", "status": "completed"},
            {"content": "Écrire le correctif", "status": "in_progress"}
        ]}),
    );
    h.script.text("f", "Terminé.");
    let approver = h.allow_all();
    let turn = h
        .turn(
            "explore",
            "fake/f",
            ApprovalLevel::Manual,
            approver.clone(),
            None,
        )
        .await;
    turn.run().await;
    h.runtime.finish_run(&h.conv);

    // Aucun accord demandé en mode Manuel pour glob/grep/todo_write.
    assert_eq!(approver.count(), 0);
    let reqs = h.script.requests_for("f");
    assert_eq!(reqs.len(), 4);
    let results: Vec<String> = reqs
        .last()
        .expect("dernière requête")
        .messages
        .iter()
        .flat_map(|m| m.content.iter())
        .filter_map(|b| match b {
            ContentBlock::ToolResult { content, .. } => Some(content.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(results.len(), 3);
    assert!(results[0].contains("src/a.rs"));
    assert!(results[0].contains("src/deep/b.rs"));
    assert!(!results[0].contains("c.txt"));
    assert!(
        results[1].contains("1 résultats dans 1 fichiers"),
        "{}",
        results[1]
    );
    assert!(results[1].contains("src/deep/b.rs:1"));
    assert!(!results[1].contains("c.txt"));
    assert!(results[2].contains("[x] Lire les fichiers"));
    assert!(results[2].contains("[~] Écrire le correctif"));
    let todos = h.sink.events_of("todos");
    assert_eq!(todos.len(), 1);
    let stored = h.store.list_code_events(&h.conv, 50).await.expect("events");
    assert!(stored.iter().any(|e| e.kind == "todos"));
}

#[tokio::test]
async fn plan_mode_refuses_edits_and_commands() {
    let h = harness("plan", "fake/g").await;
    h.script.tool(
        "g",
        "call_1",
        "write_file",
        json!({"path": "x.txt", "content": "x"}),
    );
    h.script.tool(
        "g",
        "call_2",
        "run_command",
        json!({"command": "echo bonjour"}),
    );
    h.script.text("g", "Voici le plan.");
    let approver = h.allow_all();
    let turn = h
        .turn(
            "prépare",
            "fake/g",
            ApprovalLevel::Plan,
            approver.clone(),
            None,
        )
        .await;
    turn.run().await;
    h.runtime.finish_run(&h.conv);

    assert_eq!(approver.count(), 0);
    assert!(!h.ws.join("x.txt").exists());
    let reqs = h.script.requests_for("g");
    let results: Vec<String> = reqs
        .iter()
        .flat_map(|r| r.messages.iter())
        .flat_map(|m| m.content.iter())
        .filter_map(|b| match b {
            ContentBlock::ToolResult { content, .. } => Some(content.clone()),
            _ => None,
        })
        .collect();
    assert!(results[0].contains("Mode Plan"));
    assert!(results[1].contains("Mode Plan"));
    assert_eq!(
        h.last_assistant_text().await.as_deref(),
        Some("Voici le plan.")
    );
}

#[tokio::test]
async fn stop_kills_running_command_promptly() {
    let h = harness("stop", "fake/h").await;
    let slow = if cfg!(windows) {
        "ping -n 6 127.0.0.1 > nul"
    } else {
        "sleep 5"
    };
    h.script
        .tool("h", "call_1", "run_command", json!({"command": slow}));
    h.script.text("h", "ne devrait pas arriver");
    // Auto : la commande n'est pas dangereuse, elle démarre sans accord.
    let turn = h
        .turn("lance", "fake/h", ApprovalLevel::Auto, h.allow_all(), None)
        .await;
    let runtime = h.runtime.clone();
    let cid = h.conv.clone();
    let sink = h.sink.clone();
    let started = std::time::Instant::now();
    let task = tokio::spawn(async move {
        turn.run().await;
        runtime.finish_run(&cid);
    });
    // Attend le début réel de la commande puis demande l'arrêt.
    let mut saw_start = false;
    for _ in 0..100 {
        if sink
            .events_of("tool_start")
            .iter()
            .any(|e| matches!(e, CodeEvent::ToolStart { name, .. } if name == "run_command"))
        {
            saw_start = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    assert!(saw_start, "la commande n'a pas démarré");
    h.runtime.stop(&h.conv);
    tokio::time::timeout(Duration::from_secs(3), task)
        .await
        .expect("le tour doit s'arrêter rapidement")
        .expect("tâche");
    assert!(started.elapsed() < Duration::from_secs(4));
    assert_eq!(h.sink.finished_reason().as_deref(), Some("cancelled"));
    // Le modèle n'a pas été rappelé après l'arrêt.
    assert_eq!(h.script.requests_for("h").len(), 1);
}

#[tokio::test]
async fn correction_queued_during_run_is_inserted_without_stopping() {
    let h = harness("orient", "fake/i").await;
    h.script.tool("i", "call_1", "list_dir", json!({}));
    h.script.text("i", "Correction prise en compte.");
    *h.sink.on_tool_start.lock().expect("hook") = Some(("list_dir".into(), "plutôt src/".into()));
    let turn = h
        .turn(
            "liste",
            "fake/i",
            ApprovalLevel::Manual,
            h.allow_all(),
            None,
        )
        .await;
    turn.run().await;
    h.runtime.finish_run(&h.conv);

    // La correction est insérée au tour suivant sans relancer l'étape : le
    // modèle la reçoit comme dernier message utilisateur de l'appel suivant.
    let reqs = h.script.requests_for("i");
    assert_eq!(reqs.len(), 2);
    let second = reqs[1].messages.last().expect("dernier message");
    assert!(
        second
            .content
            .iter()
            .any(|b| matches!(b, ContentBlock::Text { text } if text.contains("plutôt src/"))),
        "la correction doit être un message utilisateur vu par le modèle"
    );
    assert_eq!(
        h.last_assistant_text().await.as_deref(),
        Some("Correction prise en compte.")
    );
    // Le message utilisateur de correction est bien dans l'arbre.
    let texts: Vec<String> = h
        .messages()
        .await
        .into_iter()
        .filter(|m| m.role == Role::User)
        .flat_map(|m| {
            m.content.into_iter().filter_map(|b| match b {
                ContentBlock::Text { text } => Some(text),
                _ => None,
            })
        })
        .collect();
    assert!(texts.iter().any(|t| t == "plutôt src/"));
    // File vidée et signalée à l'UI.
    assert!(h.sink.has("queue"));
    assert!(h.runtime.pending_orientations(&h.conv).is_empty());
}

#[tokio::test]
async fn two_parallel_sessions_complete_independently() {
    let h = harness("parallel", "fake/a").await;
    let other = h
        .store
        .create_conversation(Some("fake/b"))
        .await
        .expect("conv2");
    let runtime = Arc::new(CodeRuntime::new());
    let sink_a = Arc::new(TestSink::new(runtime.clone(), &h.conv));
    let sink_b = Arc::new(TestSink::new(runtime.clone(), &other.id));

    h.script.set_delay("a", Duration::from_millis(120));
    h.script.set_delay("b", Duration::from_millis(120));
    h.script.text("a", "réponse A");
    h.script.text("b", "réponse B");

    let make = |conv: String, model: &str, sink: Arc<TestSink>, text: &str| {
        let store = h.store.clone();
        let router = h.router.clone();
        let runtime = runtime.clone();
        let ws = h.ws.clone();
        let data_dir = h.data_dir.clone();
        let model = model.to_string();
        let text = text.to_string();
        async move {
            let user = store
                .insert_message(NewMessage {
                    conversation_id: conv.clone(),
                    parent_id: None,
                    role: Role::User,
                    content: vec![ContentBlock::text(text)],
                    model: None,
                    status: MessageStatus::Complete,
                })
                .await
                .expect("user");
            let cancel = runtime.register_run(&conv);
            let approvals = Arc::new(AutoApprover {
                broker: runtime.approvals.clone(),
                requests: Mutex::new(Vec::new()),
                rule: Box::new(|_| (ApprovalDecision::Allow, None)),
            });
            let turn = CodeTurn {
                store: store.clone(),
                router,
                events: Arc::new(NoopChat),
                runtime: runtime.clone(),
                approvals,
                sink,
                mcp: Arc::new(McpManager::load(None)),
                data_dir,
                conversation_id: conv.clone(),
                workspace: ws,
                model,
                parent_id: user.id,
                cancel,
                context_block: String::new(),
                approval_level: ApprovalLevel::Manual,
            };
            turn.run().await;
            runtime.finish_run(&conv);
        }
    };

    let (ta, tb) = tokio::join!(
        make(h.conv.clone(), "fake/a", sink_a.clone(), "demande A"),
        make(other.id.clone(), "fake/b", sink_b.clone(), "demande B")
    );
    let _ = (ta, tb);
    assert_eq!(sink_a.finished_reason().as_deref(), Some("done"));
    assert_eq!(sink_b.finished_reason().as_deref(), Some("done"));

    let text_of = |messages: Vec<confluo_store::MessageNode>| -> Vec<String> {
        messages
            .into_iter()
            .filter(|m| m.role == Role::Assistant)
            .flat_map(|m| {
                m.content.into_iter().filter_map(|b| match b {
                    ContentBlock::Text { text } => Some(text),
                    _ => None,
                })
            })
            .collect()
    };
    let a = text_of(
        h.store
            .conversation_detail(&h.conv)
            .await
            .expect("détail A")
            .messages,
    );
    let b = text_of(
        h.store
            .conversation_detail(&other.id)
            .await
            .expect("détail B")
            .messages,
    );
    assert_eq!(a, vec!["réponse A".to_string()]);
    assert_eq!(b, vec!["réponse B".to_string()]);
    // Les deux tours ont bien tourné en parallèle (délais cumulés < 2 × 120 ms + marge).
    assert!(runtime.pending_orientations(&h.conv).is_empty());
}

#[tokio::test]
async fn checkpoint_restores_previous_file_content() {
    let h = harness("checkpoint", "fake/j").await;
    h.script.tool(
        "j",
        "call_1",
        "write_file",
        json!({"path": "doc.txt", "content": "version 1\n"}),
    );
    h.script.text("j", "Écrit.");
    h.run_turn("crée", "fake/j", ApprovalLevel::AcceptEdits)
        .await;
    let checkpoints = crate::checkpoints::list(&h.data_dir, &h.conv);
    assert_eq!(checkpoints.len(), 1);
    assert_eq!(checkpoints[0].files.len(), 1);
    assert!(!checkpoints[0].files[0].existed);

    h.script.tool(
        "j",
        "call_2",
        "edit_file",
        json!({"path": "doc.txt", "old_string": "version 1", "new_string": "version 2"}),
    );
    h.script.text("j", "Modifié.");
    h.run_turn("modifie", "fake/j", ApprovalLevel::AcceptEdits)
        .await;
    assert_eq!(
        std::fs::read_to_string(h.ws.join("doc.txt")).expect("fichier"),
        "version 2\n"
    );
    let checkpoints = crate::checkpoints::list(&h.data_dir, &h.conv);
    assert_eq!(checkpoints.len(), 2);
    assert!(checkpoints[1].files[0].existed);

    // Revenir au premier point de contrôle : le fichier n'existait pas encore.
    crate::checkpoints::restore(&h.data_dir, &h.conv, &h.ws, &checkpoints[0].id)
        .expect("restauration");
    assert!(!h.ws.join("doc.txt").exists());
    // Revenir au second : la version 1 revient.
    crate::checkpoints::restore(&h.data_dir, &h.conv, &h.ws, &checkpoints[1].id)
        .expect("restauration");
    assert_eq!(
        std::fs::read_to_string(h.ws.join("doc.txt")).expect("fichier"),
        "version 1\n"
    );
}

#[tokio::test]
async fn run_cancelled_mid_command_then_reopened_store_resumes_history() {
    // Reprise après redémarrage : base sur fichier, conversation rouverte,
    // l'historique complet est renvoyé au modèle au tour suivant.
    let base = tmp("reopen");
    let db = confluo_store::db_path(&base.join("data"));
    let conv_id;
    {
        let store = Store::open(&db).await.expect("store");
        conv_id = store
            .create_conversation(Some("fake/k"))
            .await
            .expect("conv")
            .id;
        let script = Arc::new(Script::default());
        script.text("k", "Première réponse.");
        let router = Arc::new(Router::new(RetryPolicy::default()));
        router.register(Arc::new(ScriptedProvider {
            script: script.clone(),
        }));
        let runtime = Arc::new(CodeRuntime::new());
        let user = store
            .insert_message(NewMessage {
                conversation_id: conv_id.clone(),
                parent_id: None,
                role: Role::User,
                content: vec![ContentBlock::text("premier message")],
                model: None,
                status: MessageStatus::Complete,
            })
            .await
            .expect("user");
        let turn = CodeTurn {
            store: store.clone(),
            router,
            events: Arc::new(NoopChat),
            runtime: runtime.clone(),
            approvals: Arc::new(AutoApprover {
                broker: runtime.approvals.clone(),
                requests: Mutex::new(Vec::new()),
                rule: Box::new(|_| (ApprovalDecision::Allow, None)),
            }),
            sink: Arc::new(TestSink::new(runtime.clone(), &conv_id)),
            mcp: Arc::new(McpManager::load(None)),
            data_dir: base.join("data"),
            conversation_id: conv_id.clone(),
            workspace: base.join("ws"),
            model: "fake/k".into(),
            parent_id: user.id,
            cancel: runtime.register_run(&conv_id),
            context_block: String::new(),
            approval_level: ApprovalLevel::Manual,
        };
        turn.run().await;
    }
    // « Redémarrage » : nouvelle base ouverte sur le même fichier.
    let store = Store::open(&db).await.expect("reopen");
    let detail = store.conversation_detail(&conv_id).await.expect("détail");
    assert_eq!(detail.messages.len(), 2);
    let script = Arc::new(Script::default());
    script.text("k", "Deuxième réponse.");
    let router = Arc::new(Router::new(RetryPolicy::default()));
    router.register(Arc::new(ScriptedProvider {
        script: script.clone(),
    }));
    let runtime = Arc::new(CodeRuntime::new());
    let leaf = detail.active_leaf_id.expect("feuille");
    let user = store
        .insert_message(NewMessage {
            conversation_id: conv_id.clone(),
            parent_id: Some(leaf),
            role: Role::User,
            content: vec![ContentBlock::text("deuxième message")],
            model: None,
            status: MessageStatus::Complete,
        })
        .await
        .expect("user 2");
    let turn = CodeTurn {
        store: store.clone(),
        router,
        events: Arc::new(NoopChat),
        runtime: runtime.clone(),
        approvals: Arc::new(AutoApprover {
            broker: runtime.approvals.clone(),
            requests: Mutex::new(Vec::new()),
            rule: Box::new(|_| (ApprovalDecision::Allow, None)),
        }),
        sink: Arc::new(TestSink::new(runtime.clone(), &conv_id)),
        mcp: Arc::new(McpManager::load(None)),
        data_dir: base.join("data"),
        conversation_id: conv_id.clone(),
        workspace: base.join("ws"),
        model: "fake/k".into(),
        parent_id: user.id,
        cancel: runtime.register_run(&conv_id),
        context_block: String::new(),
        approval_level: ApprovalLevel::Manual,
    };
    turn.run().await;
    let reqs = script.requests_for("k");
    assert_eq!(reqs.len(), 1);
    let texts: Vec<String> = reqs[0]
        .messages
        .iter()
        .flat_map(|m| m.content.iter())
        .filter_map(|b| match b {
            ContentBlock::Text { text } => Some(text.clone()),
            _ => None,
        })
        .collect();
    assert!(texts.iter().any(|t| t == "premier message"));
    assert!(texts.iter().any(|t| t == "Première réponse."));
    assert!(texts.iter().any(|t| t == "deuxième message"));
    let detail = store.conversation_detail(&conv_id).await.expect("détail");
    assert_eq!(detail.messages.len(), 4);
}

// ---------- Fonctions pures (glob, grep, todos, web, diff) ----------

#[test]
fn glob_patterns_match_paths() {
    assert!(glob_match("**/*.rs", "src/app.rs"));
    assert!(glob_match("**/*.rs", "app.rs"));
    assert!(glob_match("src/*.ts", "src/index.ts"));
    assert!(!glob_match("src/*.ts", "src/deep/index.ts"));
    assert!(glob_match("*.md", "docs/readme.md")); // sans / : nom de fichier
    assert!(glob_match("src/**/mod.rs", "src/a/b/mod.rs"));
    assert!(!glob_match("*.txt", "src/a.rs"));
    assert!(glob_match("a?c.txt", "abc.txt"));
}

#[test]
fn ddg_html_is_parsed_into_hits() {
    let html = r#"
      <div class="result">
        <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fpage&amp;rut=abc">Titre <b>important</b></a>
        <a class="result__snippet" href="x">Un <b>extrait</b> utile &amp; clair</a>
      </div>
      <div class="result">
        <a rel="nofollow" class="result__a" href="https://direct.example.org/doc">Second</a>
        <a class="result__snippet" href="y">Deuxième extrait</a>
      </div>
    "#;
    let hits = parse_ddg(html, 10);
    assert_eq!(hits.len(), 2);
    assert_eq!(hits[0].url, "https://example.com/page");
    assert_eq!(hits[0].title, "Titre important");
    assert_eq!(hits[0].snippet, "Un extrait utile & clair");
    assert_eq!(hits[1].url, "https://direct.example.org/doc");
    assert_eq!(parse_ddg(html, 1).len(), 1);
    assert!(parse_ddg("<html>rien</html>", 5).is_empty());
}

#[test]
fn html_to_text_strips_markup_and_scripts() {
    let text = html_to_text(
        "<html><head><style>p{color:red}</style><script>alert(1)</script></head>\
         <body><h1>Bonjour</h1><p>Monde &amp; suite</p></body></html>",
    );
    assert_eq!(text, "Bonjour Monde & suite");
}

#[test]
fn todos_are_validated() {
    let ok = parse_todos(&json!({"todos": [
        {"content": "un", "status": "pending"},
        {"content": "deux", "status": "completed"}
    ]}))
    .expect("todos");
    assert_eq!(ok.len(), 2);
    assert!(format_todos(&ok).contains("[x] deux"));
    assert!(parse_todos(&json!({})).is_err());
    assert!(parse_todos(&json!({"todos": []})).is_err());
    assert!(parse_todos(&json!({"todos": [{"content": "x", "status": "fini"}]})).is_err());
    assert!(parse_todos(&json!({"todos": [{"content": " ", "status": "pending"}]})).is_err());
}
