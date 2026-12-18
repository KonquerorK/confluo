use std::collections::BTreeMap;

use confluo_core::{ContentBlock, ModelRef, Role, Usage};
use confluo_providers::{ProviderConfig, ProviderKind};

use super::*;

async fn store() -> Store {
    Store::open_in_memory().await.expect("store")
}

fn msg(conv: &str, parent: Option<&str>, role: Role, text: &str) -> NewMessage {
    NewMessage {
        conversation_id: conv.into(),
        parent_id: parent.map(Into::into),
        role,
        content: vec![ContentBlock::text(text)],
        model: (role == Role::Assistant).then(|| "openai/gpt-4o".into()),
        status: MessageStatus::Complete,
    }
}

#[tokio::test]
async fn tree_branches_and_active_path() {
    let s = store().await;
    let c = s
        .create_conversation(Some("openai/gpt-4o"))
        .await
        .expect("conv");
    let u1 = s
        .insert_message(msg(&c.id, None, Role::User, "Bonjour"))
        .await
        .expect("u1");
    let a1 = s
        .insert_message(msg(&c.id, Some(&u1.id), Role::Assistant, "Salut !"))
        .await
        .expect("a1");
    // Régénération : réponse sœur sous u1.
    let a2 = s
        .insert_message(msg(&c.id, Some(&u1.id), Role::Assistant, "Coucou"))
        .await
        .expect("a2");

    let d = s.conversation_detail(&c.id).await.expect("detail");
    assert_eq!(d.messages.len(), 3);
    assert_eq!(d.active_leaf_id.as_deref(), Some(a2.id.as_str()));

    let path: Vec<String> = s
        .path_to(&a1.id)
        .await
        .expect("path")
        .into_iter()
        .map(|m| m.id)
        .collect();
    assert_eq!(path, vec![u1.id.clone(), a1.id.clone()]);

    s.set_active_leaf(&c.id, &a1.id).await.expect("switch");
    let active = s.active_path(&c.id).await.expect("active");
    assert_eq!(active.last().map(|m| m.id.as_str()), Some(a1.id.as_str()));

    // Parent d'une autre conversation refusé ; feuille étrangère refusée.
    let other = s.create_conversation(None).await.expect("other");
    assert!(
        s.insert_message(msg(&other.id, Some(&u1.id), Role::User, "x"))
            .await
            .is_err()
    );
    assert!(s.set_active_leaf(&other.id, &a1.id).await.is_err());
}

#[tokio::test]
async fn full_text_search_and_listing_order() {
    let s = store().await;
    let c1 = s.create_conversation(None).await.expect("c1");
    s.insert_message(msg(
        &c1.id,
        None,
        Role::User,
        "Recette de la ratatouille provençale",
    ))
    .await
    .expect("m");
    let c2 = s.create_conversation(None).await.expect("c2");
    s.rename_conversation(&c2.id, "Planification Rust")
        .await
        .expect("rename");
    s.insert_message(msg(&c2.id, None, Role::User, "Écris un parseur"))
        .await
        .expect("m");

    let hits = s
        .list_conversations(Some("ratatouil"), 50)
        .await
        .expect("search");
    assert_eq!(
        hits.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
        vec![c1.id.as_str()]
    );
    let hits = s
        .list_conversations(Some("rust"), 50)
        .await
        .expect("search title");
    assert_eq!(hits.len(), 1);
    // Diacritiques ignorés, caractères spéciaux FTS neutralisés.
    assert_eq!(
        s.list_conversations(Some("ecris"), 50)
            .await
            .expect("search")
            .len(),
        1
    );
    assert!(
        s.list_conversations(Some("\"*) OR (NEAR"), 50)
            .await
            .is_ok()
    );

    s.set_pinned(&c1.id, true).await.expect("pin");
    let all = s.list_conversations(None, 50).await.expect("list");
    assert_eq!(all[0].id, c1.id, "épinglée en premier");
    assert!(all[0].pinned);
}

#[tokio::test]
async fn delete_cascades_and_cleans_index() {
    let s = store().await;
    let c = s.create_conversation(None).await.expect("c");
    let u = s
        .insert_message(msg(&c.id, None, Role::User, "zygomatique"))
        .await
        .expect("u");
    s.insert_message(msg(&c.id, Some(&u.id), Role::Assistant, "ok"))
        .await
        .expect("a");
    s.delete_conversation(&c.id).await.expect("delete");
    assert!(s.get_message(&u.id).await.is_err());
    assert!(
        s.list_conversations(Some("zygomatique"), 10)
            .await
            .expect("search")
            .is_empty()
    );
    assert!(s.delete_conversation(&c.id).await.is_err());
}

#[tokio::test]
async fn streaming_lifecycle_and_recovery() {
    let s = store().await;
    let c = s.create_conversation(None).await.expect("c");
    let u = s
        .insert_message(msg(&c.id, None, Role::User, "q"))
        .await
        .expect("u");
    let mut a = msg(&c.id, Some(&u.id), Role::Assistant, "");
    a.status = MessageStatus::Streaming;
    a.content = vec![];
    let a = s.insert_message(a).await.expect("a");
    s.update_message_content(&a.id, &[ContentBlock::text("partiel")])
        .await
        .expect("partial");

    // Redémarrage simulé : les messages en streaming deviennent annulés.
    assert_eq!(s.recover_interrupted().await.expect("recover"), 1);
    assert_eq!(
        s.get_message(&a.id).await.expect("get").status,
        MessageStatus::Cancelled
    );

    let usage = Usage {
        input_tokens: 3,
        output_tokens: 5,
        cached_tokens: None,
    };
    let err = ApiError {
        code: "timeout".into(),
        message: "Délai dépassé".into(),
    };
    let done = s
        .finish_message(
            &a.id,
            MessageStatus::Error,
            Some(&err),
            Some(usage),
            Some(&[ContentBlock::text("final")]),
        )
        .await
        .expect("finish");
    assert_eq!(done.status, MessageStatus::Error);
    assert_eq!(done.error, Some(err));
    assert_eq!(done.usage, Some(usage));
    assert_eq!(done.content, vec![ContentBlock::text("final")]);
}

#[tokio::test]
async fn exports() {
    let s = store().await;
    let c = s.create_conversation(None).await.expect("c");
    s.rename_conversation(&c.id, "Essai").await.expect("rename");
    let u = s
        .insert_message(msg(&c.id, None, Role::User, "Question ?"))
        .await
        .expect("u");
    s.insert_message(msg(&c.id, Some(&u.id), Role::Assistant, "Réponse."))
        .await
        .expect("a");
    let md = s.export_markdown(&c.id).await.expect("md");
    assert!(md.starts_with("# Essai"));
    assert!(md.contains("## Vous\n\nQuestion ?"));
    assert!(md.contains("## Assistant (openai/gpt-4o)\n\nRéponse."));
    let json: serde_json::Value =
        serde_json::from_str(&s.export_json(&c.id).await.expect("json")).expect("parse");
    assert_eq!(json["messages"].as_array().map(Vec::len), Some(2));
    assert_eq!(json["conversation"]["title"], "Essai");
}

#[tokio::test]
async fn providers_aliases_settings() {
    let s = store().await;
    assert!(s.providers_is_empty().await.expect("empty"));
    let mut cfg = ProviderConfig {
        id: "groq".into(),
        kind: ProviderKind::OpenAiCompatible,
        display_name: "Groq".into(),
        base_url: Some("https://api.groq.com/openai/v1".into()),
        headers: BTreeMap::new(),
        enabled: true,
        local: false,
        models: Vec::new(),
    };
    s.save_provider(&cfg).await.expect("save");
    cfg.display_name = "Groq Cloud".into();
    s.save_provider(&cfg).await.expect("update");
    assert_eq!(s.list_providers().await.expect("list"), vec![cfg.clone()]);
    cfg.id = "BAD ID".into();
    assert!(s.save_provider(&cfg).await.is_err());
    s.delete_provider("groq").await.expect("delete");
    assert!(s.providers_is_empty().await.expect("empty"));

    let targets = vec![
        ModelRef::new("anthropic", "claude"),
        ModelRef::new("ollama", "llama3.1"),
    ];
    s.set_alias("smart", &targets).await.expect("alias");
    assert_eq!(
        s.list_aliases().await.expect("aliases").get("smart"),
        Some(&targets)
    );
    assert!(s.set_alias("a/b", &targets).await.is_err());
    assert!(s.set_alias("x", &[]).await.is_err());

    let mut settings = s.get_settings().await.expect("defaults");
    assert_eq!(settings, AppSettings::default());
    settings.privacy_mode = true;
    settings.appearance.accent = "#22c55e".into();
    s.save_settings(&settings).await.expect("save settings");
    assert_eq!(s.get_settings().await.expect("get"), settings);
    settings.server.port = 80;
    assert!(s.save_settings(&settings).await.is_err());
}

#[tokio::test]
async fn request_log_is_redacted_and_summarized() {
    let s = store().await;
    for i in 0..3 {
        s.log_request(&RequestRecord {
            id: format!("r{i}"),
            ts: now(),
            source: "openai".into(),
            model: "gpt-4o".into(),
            input_tokens: Some(10),
            output_tokens: Some(5),
            latency_ms: Some(120),
            status: "ok".into(),
            error_redacted: Some("key sk-proj-ZZZZZZZZZZZZZZZZZZZZZZZZ".into()),
            client: Some("free-pi".into()),
        })
        .await
        .expect("log");
    }
    let list = s.list_requests(10).await.expect("list");
    assert_eq!(list.len(), 3);
    assert!(list.iter().all(|r| {
        !r.error_redacted
            .as_deref()
            .unwrap_or("")
            .contains("sk-proj-ZZZZ")
    }));
    let sum = s.usage_summary().await.expect("summary");
    assert_eq!(
        (sum[0].requests, sum[0].input_tokens, sum[0].output_tokens),
        (3, 30, 15)
    );
    s.clear_requests().await.expect("clear");
    assert!(s.list_requests(10).await.expect("list").is_empty());
}

#[tokio::test]
async fn file_database_persists() {
    let dir = std::env::temp_dir().join(format!("confluo-test-{}", uuid::Uuid::now_v7()));
    let path = crate::paths::db_path(&dir);
    {
        let s = Store::open(&path).await.expect("open");
        s.create_conversation(None).await.expect("c");
    }
    let s = Store::open(&path).await.expect("reopen");
    assert_eq!(s.list_conversations(None, 10).await.expect("list").len(), 1);
    drop(s);
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn code_events_are_logged_and_scoped_to_conversation() {
    let s = store().await;
    let c = s.create_conversation(None).await.expect("conv");
    let other = s.create_conversation(None).await.expect("other");
    let payload = serde_json::json!({"path": "src/a.rs", "added": 3, "removed": 1});
    let a = s
        .log_code_event(&c.id, None, "edit", &payload)
        .await
        .expect("event 1");
    assert_eq!(a.kind, "edit");
    assert_eq!(a.payload["added"], 3);
    s.log_code_event(&c.id, Some("msg-1"), "todos", &serde_json::json!([]))
        .await
        .expect("event 2");
    s.log_code_event(&other.id, None, "edit", &payload)
        .await
        .expect("event autre");
    let events = s.list_code_events(&c.id, 50).await.expect("list");
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].kind, "edit");
    assert_eq!(events[1].message_id.as_deref(), Some("msg-1"));
    s.clear_code_events(&c.id).await.expect("clear");
    assert!(
        s.list_code_events(&c.id, 50)
            .await
            .expect("list")
            .is_empty()
    );
    assert_eq!(s.list_code_events(&other.id, 50).await.expect("l").len(), 1);
    // Suppression de la conversation : les événements suivent (CASCADE).
    s.delete_conversation(&other.id).await.expect("delete");
    assert!(
        s.list_code_events(&other.id, 50)
            .await
            .expect("l")
            .is_empty()
    );
}

#[test]
fn fts_query_is_sanitized() {
    assert_eq!(
        fts_query("bonjour monde").as_deref(),
        Some("\"bonjour\"* \"monde\"*")
    );
    assert_eq!(fts_query("  \"*()  ").as_deref(), None);
    assert_eq!(fts_query("a\"b").as_deref(), Some("\"a\"\"b\"*"));
}
