//! Implémentation SQLite du stockage. Uniquement du SQL statique (sqlx 0.9
//! `SqlSafeStr`) : toutes les valeurs passent par `bind`.

use std::collections::BTreeMap;
use std::path::Path;
use std::str::FromStr;
use std::time::Duration;

use chrono::{SecondsFormat, Utc};
use confluo_core::{ContentBlock, ModelRef, Role, Usage};
use confluo_providers::ProviderConfig;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteRow};
use sqlx::{Row, SqlitePool};

use crate::error::{Result, StoreError};
use crate::types::*;

static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

const SETTINGS_KEY: &str = "app";
const DEFAULT_TITLE: &str = "Nouvelle conversation";

pub fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn new_id() -> String {
    uuid::Uuid::now_v7().to_string()
}

fn role_str(r: Role) -> &'static str {
    match r {
        Role::System => "system",
        Role::User => "user",
        Role::Assistant => "assistant",
        Role::Tool => "tool",
    }
}

fn parse_role(s: &str) -> Role {
    match s {
        "system" => Role::System,
        "assistant" => Role::Assistant,
        "tool" => Role::Tool,
        _ => Role::User,
    }
}

/// Texte indexé pour la recherche (blocs texte uniquement).
fn searchable_text(content: &[ContentBlock]) -> String {
    content
        .iter()
        .filter_map(|b| match b {
            ContentBlock::Text { text } => Some(text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Transforme une saisie libre en requête FTS5 sûre : chaque mot entre
/// guillemets (échappés) avec recherche par préfixe, mots combinés en ET.
pub fn fts_query(input: &str) -> Option<String> {
    let terms: Vec<String> = input
        .split_whitespace()
        .map(|t| t.trim_matches(|c: char| !c.is_alphanumeric()))
        .filter(|t| !t.is_empty())
        .map(|t| format!("\"{}\"*", t.replace('"', "\"\"")))
        .collect();
    (!terms.is_empty()).then(|| terms.join(" "))
}

fn conversation_from_row(row: &SqliteRow) -> Result<ConversationSummary> {
    let tags: String = row.try_get("tags_json")?;
    Ok(ConversationSummary {
        id: row.try_get("id")?,
        title: row.try_get("title")?,
        model: row.try_get("model")?,
        pinned: row.try_get::<i64, _>("pinned")? != 0,
        tags: serde_json::from_str(&tags).unwrap_or_default(),
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

fn message_from_row(row: &SqliteRow) -> Result<MessageNode> {
    let content: String = row.try_get("content_json")?;
    let error: Option<String> = row.try_get("error_json")?;
    let usage: Option<String> = row.try_get("usage_json")?;
    let role: String = row.try_get("role")?;
    let status: String = row.try_get("status")?;
    Ok(MessageNode {
        id: row.try_get("id")?,
        parent_id: row.try_get("parent_id")?,
        role: parse_role(&role),
        content: serde_json::from_str(&content)?,
        model: row.try_get("model")?,
        status: MessageStatus::parse(&status),
        error: error.and_then(|e| serde_json::from_str::<ApiError>(&e).ok()),
        usage: usage.and_then(|u| serde_json::from_str::<Usage>(&u).ok()),
        created_at: row.try_get("created_at")?,
    })
}

#[derive(Clone)]
pub struct Store {
    pool: SqlitePool,
}

impl Store {
    /// Ouvre (ou crée) la base et applique les migrations.
    pub async fn open(path: &Path) -> Result<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let opts = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Wal)
            .foreign_keys(true)
            .busy_timeout(Duration::from_secs(5));
        let pool = SqlitePoolOptions::new()
            .max_connections(8)
            .connect_with(opts)
            .await?;
        Self::init(pool).await
    }

    /// Base en mémoire (tests). Une seule connexion persistante.
    pub async fn open_in_memory() -> Result<Self> {
        let opts = SqliteConnectOptions::from_str("sqlite::memory:")?.foreign_keys(true);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .min_connections(1)
            .idle_timeout(None)
            .max_lifetime(None)
            .connect_with(opts)
            .await?;
        Self::init(pool).await
    }

    async fn init(pool: SqlitePool) -> Result<Self> {
        MIGRATOR.run(&pool).await?;
        let store = Self { pool };
        let n = store.recover_interrupted().await?;
        if n > 0 {
            tracing::info!(messages = n, "générations interrompues marquées annulées");
        }
        Ok(store)
    }

    pub fn pool(&self) -> &SqlitePool {
        &self.pool
    }

    /// Les messages restés « streaming » (app fermée en pleine génération)
    /// deviennent « cancelled ».
    pub async fn recover_interrupted(&self) -> Result<u64> {
        let r = sqlx::query("UPDATE messages SET status = 'cancelled' WHERE status = 'streaming'")
            .execute(&self.pool)
            .await?;
        Ok(r.rows_affected())
    }

    // ---------- Conversations ----------

    pub async fn create_conversation(&self, model: Option<&str>) -> Result<ConversationSummary> {
        let id = new_id();
        let ts = now();
        sqlx::query(
            "INSERT INTO conversations (id, title, model, pinned, tags_json, created_at, updated_at) \
             VALUES (?, ?, ?, 0, '[]', ?, ?)",
        )
        .bind(&id)
        .bind(DEFAULT_TITLE)
        .bind(model)
        .bind(&ts)
        .bind(&ts)
        .execute(&self.pool)
        .await?;
        self.get_conversation(&id).await
    }

    pub async fn get_conversation(&self, id: &str) -> Result<ConversationSummary> {
        let row = sqlx::query(
            "SELECT id, title, model, pinned, tags_json, created_at, updated_at FROM conversations WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or_else(|| StoreError::NotFound(format!("conversation {id}")))?;
        conversation_from_row(&row)
    }

    /// Liste : épinglées d'abord, puis par activité récente. Avec `query`,
    /// recherche dans les titres et le texte des messages.
    pub async fn list_conversations(
        &self,
        query: Option<&str>,
        limit: u32,
    ) -> Result<Vec<ConversationSummary>> {
        let limit = i64::from(limit.clamp(1, 1000));
        let q = query.map(str::trim).filter(|q| !q.is_empty());
        let rows = match q {
            None => {
                sqlx::query(
                    "SELECT id, title, model, pinned, tags_json, created_at, updated_at FROM conversations \
                     ORDER BY pinned DESC, updated_at DESC LIMIT ?",
                )
                .bind(limit)
                .fetch_all(&self.pool)
                .await?
            }
            Some(q) => {
                let fts = fts_query(q).unwrap_or_else(|| "\"\"".into());
                sqlx::query(
                    "SELECT id, title, model, pinned, tags_json, created_at, updated_at FROM conversations \
                     WHERE instr(lower(title), lower(?)) > 0 \
                        OR id IN (SELECT conversation_id FROM messages_fts WHERE messages_fts MATCH ?) \
                     ORDER BY pinned DESC, updated_at DESC LIMIT ?",
                )
                .bind(q)
                .bind(fts)
                .bind(limit)
                .fetch_all(&self.pool)
                .await?
            }
        };
        rows.iter().map(conversation_from_row).collect()
    }

    pub async fn conversation_detail(&self, id: &str) -> Result<ConversationDetail> {
        let conversation = self.get_conversation(id).await?;
        let active: Option<String> =
            sqlx::query_scalar("SELECT active_leaf_id FROM conversations WHERE id = ?")
                .bind(id)
                .fetch_one(&self.pool)
                .await?;
        Ok(ConversationDetail {
            conversation,
            messages: self.list_messages(id).await?,
            active_leaf_id: active,
        })
    }

    async fn expect_affected(&self, rows: u64, what: &str) -> Result<()> {
        if rows == 0 {
            Err(StoreError::NotFound(what.to_string()))
        } else {
            Ok(())
        }
    }

    pub async fn rename_conversation(&self, id: &str, title: &str) -> Result<()> {
        let title = title.trim();
        if title.is_empty() || title.chars().count() > 200 {
            return Err(StoreError::Invalid(
                "titre vide ou trop long (200 caractères max)".into(),
            ));
        }
        let r = sqlx::query("UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?")
            .bind(title)
            .bind(now())
            .bind(id)
            .execute(&self.pool)
            .await?;
        self.expect_affected(r.rows_affected(), id).await
    }

    pub async fn set_pinned(&self, id: &str, pinned: bool) -> Result<()> {
        let r = sqlx::query("UPDATE conversations SET pinned = ? WHERE id = ?")
            .bind(i64::from(pinned))
            .bind(id)
            .execute(&self.pool)
            .await?;
        self.expect_affected(r.rows_affected(), id).await
    }

    pub async fn set_tags(&self, id: &str, tags: &[String]) -> Result<()> {
        let tags: Vec<String> = tags
            .iter()
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .collect();
        let r = sqlx::query("UPDATE conversations SET tags_json = ? WHERE id = ?")
            .bind(serde_json::to_string(&tags)?)
            .bind(id)
            .execute(&self.pool)
            .await?;
        self.expect_affected(r.rows_affected(), id).await
    }

    pub async fn set_conversation_model(&self, id: &str, model: Option<&str>) -> Result<()> {
        let r = sqlx::query("UPDATE conversations SET model = ? WHERE id = ?")
            .bind(model)
            .bind(id)
            .execute(&self.pool)
            .await?;
        self.expect_affected(r.rows_affected(), id).await
    }

    pub async fn delete_conversation(&self, id: &str) -> Result<()> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("DELETE FROM messages_fts WHERE conversation_id = ?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        let r = sqlx::query("DELETE FROM conversations WHERE id = ?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        self.expect_affected(r.rows_affected(), id).await
    }

    /// Change la branche affichée. La feuille doit appartenir à la conversation.
    pub async fn set_active_leaf(&self, conversation_id: &str, leaf_id: &str) -> Result<()> {
        let r = sqlx::query(
            "UPDATE conversations SET active_leaf_id = ? WHERE id = ? \
             AND EXISTS (SELECT 1 FROM messages WHERE id = ? AND conversation_id = ?)",
        )
        .bind(leaf_id)
        .bind(conversation_id)
        .bind(leaf_id)
        .bind(conversation_id)
        .execute(&self.pool)
        .await?;
        self.expect_affected(
            r.rows_affected(),
            &format!("message {leaf_id} dans {conversation_id}"),
        )
        .await
    }

    // ---------- Messages ----------

    /// Insère un message ; il devient la feuille active de sa conversation.
    pub async fn insert_message(&self, m: NewMessage) -> Result<MessageNode> {
        let id = new_id();
        let ts = now();
        let mut tx = self.pool.begin().await?;
        if let Some(parent) = &m.parent_id {
            let ok: Option<i64> =
                sqlx::query_scalar("SELECT 1 FROM messages WHERE id = ? AND conversation_id = ?")
                    .bind(parent)
                    .bind(&m.conversation_id)
                    .fetch_optional(&mut *tx)
                    .await?;
            if ok.is_none() {
                return Err(StoreError::Invalid(format!(
                    "parent {parent} absent de la conversation"
                )));
            }
        }
        sqlx::query(
            "INSERT INTO messages (id, conversation_id, parent_id, role, content_json, model, status, created_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(&m.conversation_id)
        .bind(&m.parent_id)
        .bind(role_str(m.role))
        .bind(serde_json::to_string(&m.content)?)
        .bind(&m.model)
        .bind(m.status.as_str())
        .bind(&ts)
        .execute(&mut *tx)
        .await?;
        let text = searchable_text(&m.content);
        if !text.is_empty() {
            sqlx::query(
                "INSERT INTO messages_fts (text, conversation_id, message_id) VALUES (?, ?, ?)",
            )
            .bind(text)
            .bind(&m.conversation_id)
            .bind(&id)
            .execute(&mut *tx)
            .await?;
        }
        let r =
            sqlx::query("UPDATE conversations SET active_leaf_id = ?, updated_at = ? WHERE id = ?")
                .bind(&id)
                .bind(&ts)
                .bind(&m.conversation_id)
                .execute(&mut *tx)
                .await?;
        if r.rows_affected() == 0 {
            return Err(StoreError::NotFound(format!(
                "conversation {}",
                m.conversation_id
            )));
        }
        tx.commit().await?;
        self.get_message(&id).await
    }

    pub async fn get_message(&self, id: &str) -> Result<MessageNode> {
        let row = sqlx::query(
            "SELECT id, parent_id, role, content_json, model, status, error_json, usage_json, created_at \
             FROM messages WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or_else(|| StoreError::NotFound(format!("message {id}")))?;
        message_from_row(&row)
    }

    /// Conversation d'un message.
    pub async fn message_conversation(&self, id: &str) -> Result<String> {
        sqlx::query_scalar("SELECT conversation_id FROM messages WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| StoreError::NotFound(format!("message {id}")))
    }

    /// Remplace le contenu (sauvegarde périodique pendant le streaming).
    pub async fn update_message_content(&self, id: &str, content: &[ContentBlock]) -> Result<()> {
        let conv = self.message_conversation(id).await?;
        let mut tx = self.pool.begin().await?;
        sqlx::query("UPDATE messages SET content_json = ? WHERE id = ?")
            .bind(serde_json::to_string(content)?)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM messages_fts WHERE message_id = ?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        let text = searchable_text(content);
        if !text.is_empty() {
            sqlx::query(
                "INSERT INTO messages_fts (text, conversation_id, message_id) VALUES (?, ?, ?)",
            )
            .bind(text)
            .bind(&conv)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    /// Termine un message (statut final, erreur, usage, contenu final éventuel).
    pub async fn finish_message(
        &self,
        id: &str,
        status: MessageStatus,
        error: Option<&ApiError>,
        usage: Option<Usage>,
        content: Option<&[ContentBlock]>,
    ) -> Result<MessageNode> {
        if let Some(c) = content {
            self.update_message_content(id, c).await?;
        }
        let r = sqlx::query(
            "UPDATE messages SET status = ?, error_json = ?, usage_json = ? WHERE id = ?",
        )
        .bind(status.as_str())
        .bind(error.map(serde_json::to_string).transpose()?)
        .bind(usage.map(|u| serde_json::to_string(&u)).transpose()?)
        .bind(id)
        .execute(&self.pool)
        .await?;
        self.expect_affected(r.rows_affected(), id).await?;
        self.get_message(id).await
    }

    /// Tous les nœuds de l'arbre, dans l'ordre de création.
    pub async fn list_messages(&self, conversation_id: &str) -> Result<Vec<MessageNode>> {
        let rows = sqlx::query(
            "SELECT id, parent_id, role, content_json, model, status, error_json, usage_json, created_at \
             FROM messages WHERE conversation_id = ? ORDER BY created_at, id",
        )
        .bind(conversation_id)
        .fetch_all(&self.pool)
        .await?;
        rows.iter().map(message_from_row).collect()
    }

    /// Chemin racine → feuille.
    pub async fn path_to(&self, leaf_id: &str) -> Result<Vec<MessageNode>> {
        let rows = sqlx::query(
            "WITH RECURSIVE chain(id, parent_id, depth) AS ( \
                 SELECT id, parent_id, 0 FROM messages WHERE id = ? \
                 UNION ALL \
                 SELECT m.id, m.parent_id, c.depth + 1 FROM messages m JOIN chain c ON m.id = c.parent_id \
             ) \
             SELECT m.id, m.parent_id, m.role, m.content_json, m.model, m.status, m.error_json, m.usage_json, m.created_at \
             FROM chain c JOIN messages m ON m.id = c.id ORDER BY c.depth DESC",
        )
        .bind(leaf_id)
        .fetch_all(&self.pool)
        .await?;
        if rows.is_empty() {
            return Err(StoreError::NotFound(format!("message {leaf_id}")));
        }
        rows.iter().map(message_from_row).collect()
    }

    /// Branche active (vide si la conversation n'a pas de message).
    pub async fn active_path(&self, conversation_id: &str) -> Result<Vec<MessageNode>> {
        let leaf: Option<String> =
            sqlx::query_scalar("SELECT active_leaf_id FROM conversations WHERE id = ?")
                .bind(conversation_id)
                .fetch_optional(&self.pool)
                .await?
                .ok_or_else(|| StoreError::NotFound(format!("conversation {conversation_id}")))?;
        match leaf {
            Some(l) => self.path_to(&l).await,
            None => Ok(Vec::new()),
        }
    }

    pub async fn export_json(&self, conversation_id: &str) -> Result<String> {
        let conversation = self.get_conversation(conversation_id).await?;
        let messages = self.active_path(conversation_id).await?;
        Ok(serde_json::to_string_pretty(&serde_json::json!({
            "format": "confluo.conversation.v1",
            "conversation": conversation,
            "messages": messages,
        }))?)
    }

    pub async fn export_markdown(&self, conversation_id: &str) -> Result<String> {
        let conv = self.get_conversation(conversation_id).await?;
        let mut out = format!("# {}\n\n", conv.title);
        for m in self.active_path(conversation_id).await? {
            let who = match m.role {
                Role::User => "Vous".to_string(),
                Role::Assistant => format!(
                    "Assistant{}",
                    m.model
                        .as_deref()
                        .map(|x| format!(" ({x})"))
                        .unwrap_or_default()
                ),
                Role::System => "Système".to_string(),
                Role::Tool => "Outil".to_string(),
            };
            out.push_str(&format!("## {who}\n\n"));
            for b in &m.content {
                match b {
                    ContentBlock::Text { text } => out.push_str(&format!("{text}\n\n")),
                    ContentBlock::Thinking { text, .. } => {
                        for line in text.lines() {
                            out.push_str(&format!("> {line}\n"));
                        }
                        out.push('\n');
                    }
                    ContentBlock::ToolUse { name, input, .. } => out.push_str(&format!(
                        "Appel d'outil `{name}` :\n\n```json\n{input:#}\n```\n\n"
                    )),
                    ContentBlock::ToolResult { content, .. } => {
                        out.push_str(&format!("Résultat :\n\n```\n{content}\n```\n\n"))
                    }
                    ContentBlock::Image { .. } => out.push_str("*[image]*\n\n"),
                }
            }
        }
        Ok(out)
    }

    // ---------- Providers ----------

    pub async fn list_providers(&self) -> Result<Vec<ProviderConfig>> {
        let rows: Vec<String> =
            sqlx::query_scalar("SELECT config_json FROM providers ORDER BY position, id")
                .fetch_all(&self.pool)
                .await?;
        rows.iter()
            .map(|r| serde_json::from_str(r).map_err(StoreError::from))
            .collect()
    }

    pub async fn get_provider(&self, id: &str) -> Result<ProviderConfig> {
        let raw: String = sqlx::query_scalar("SELECT config_json FROM providers WHERE id = ?")
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| StoreError::NotFound(format!("provider {id}")))?;
        Ok(serde_json::from_str(&raw)?)
    }

    pub async fn providers_is_empty(&self) -> Result<bool> {
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM providers")
            .fetch_one(&self.pool)
            .await?;
        Ok(n == 0)
    }

    /// Crée ou met à jour (la position d'un provider existant est conservée).
    pub async fn save_provider(&self, cfg: &ProviderConfig) -> Result<()> {
        cfg.validate()?;
        let ts = now();
        sqlx::query(
            "INSERT INTO providers (id, config_json, position, created_at, updated_at) \
             VALUES (?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM providers), ?, ?) \
             ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at",
        )
        .bind(&cfg.id)
        .bind(serde_json::to_string(cfg)?)
        .bind(&ts)
        .bind(&ts)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn delete_provider(&self, id: &str) -> Result<()> {
        let r = sqlx::query("DELETE FROM providers WHERE id = ?")
            .bind(id)
            .execute(&self.pool)
            .await?;
        self.expect_affected(r.rows_affected(), id).await
    }

    // ---------- Alias ----------

    pub async fn list_aliases(&self) -> Result<BTreeMap<String, Vec<ModelRef>>> {
        let rows = sqlx::query("SELECT name, targets_json FROM aliases")
            .fetch_all(&self.pool)
            .await?;
        let mut out = BTreeMap::new();
        for r in rows {
            let name: String = r.try_get("name")?;
            let targets: String = r.try_get("targets_json")?;
            out.insert(name, serde_json::from_str(&targets)?);
        }
        Ok(out)
    }

    pub async fn set_alias(&self, name: &str, targets: &[ModelRef]) -> Result<()> {
        let name = name.trim();
        if name.is_empty() || name.contains('/') || name.len() > 64 {
            return Err(StoreError::Invalid(
                "nom d'alias invalide (non vide, sans « / »)".into(),
            ));
        }
        if targets.is_empty() {
            return Err(StoreError::Invalid(
                "un alias doit avoir au moins une cible".into(),
            ));
        }
        sqlx::query(
            "INSERT INTO aliases (name, targets_json) VALUES (?, ?) \
             ON CONFLICT(name) DO UPDATE SET targets_json = excluded.targets_json",
        )
        .bind(name)
        .bind(serde_json::to_string(targets)?)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn delete_alias(&self, name: &str) -> Result<()> {
        let r = sqlx::query("DELETE FROM aliases WHERE name = ?")
            .bind(name)
            .execute(&self.pool)
            .await?;
        self.expect_affected(r.rows_affected(), name).await
    }

    // ---------- Réglages ----------

    pub async fn get_settings(&self) -> Result<AppSettings> {
        let raw: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = ?")
            .bind(SETTINGS_KEY)
            .fetch_optional(&self.pool)
            .await?;
        Ok(match raw {
            Some(r) => serde_json::from_str(&r).unwrap_or_else(|e| {
                tracing::warn!(error = %e, "réglages illisibles : valeurs par défaut");
                AppSettings::default()
            }),
            None => AppSettings::default(),
        })
    }

    pub async fn save_settings(&self, s: &AppSettings) -> Result<()> {
        s.validate().map_err(StoreError::Invalid)?;
        sqlx::query(
            "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .bind(SETTINGS_KEY)
        .bind(serde_json::to_string(s)?)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    // ---------- Journal des requêtes ----------

    pub async fn log_request(&self, r: &RequestRecord) -> Result<()> {
        sqlx::query(
            "INSERT INTO requests (id, ts, source, model, input_tokens, output_tokens, latency_ms, status, error_redacted, client) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&r.id)
        .bind(&r.ts)
        .bind(&r.source)
        .bind(&r.model)
        .bind(r.input_tokens.map(i64::from))
        .bind(r.output_tokens.map(i64::from))
        .bind(r.latency_ms.map(|v| i64::try_from(v).unwrap_or(i64::MAX)))
        .bind(&r.status)
        .bind(r.error_redacted.as_deref().map(confluo_core::redact::redact))
        .bind(&r.client)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn clear_requests(&self) -> Result<()> {
        sqlx::query("DELETE FROM requests")
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn list_requests(&self, limit: u32) -> Result<Vec<RequestRecord>> {
        let rows = sqlx::query(
            "SELECT id, ts, source, model, input_tokens, output_tokens, latency_ms, status, error_redacted, client \
             FROM requests ORDER BY ts DESC LIMIT ?",
        )
        .bind(i64::from(limit.clamp(1, 10_000)))
        .fetch_all(&self.pool)
        .await?;
        rows.iter()
            .map(|r| {
                Ok(RequestRecord {
                    id: r.try_get("id")?,
                    ts: r.try_get("ts")?,
                    source: r.try_get("source")?,
                    model: r.try_get("model")?,
                    input_tokens: r
                        .try_get::<Option<i64>, _>("input_tokens")?
                        .map(|v| v.clamp(0, u32::MAX as i64) as u32),
                    output_tokens: r
                        .try_get::<Option<i64>, _>("output_tokens")?
                        .map(|v| v.clamp(0, u32::MAX as i64) as u32),
                    latency_ms: r
                        .try_get::<Option<i64>, _>("latency_ms")?
                        .map(|v| v.max(0) as u64),
                    status: r.try_get("status")?,
                    error_redacted: r.try_get("error_redacted")?,
                    client: r.try_get("client")?,
                })
            })
            .collect()
    }

    pub async fn usage_summary(&self) -> Result<Vec<UsageSummary>> {
        let rows = sqlx::query(
            "SELECT source, model, COUNT(*) AS n, COALESCE(SUM(input_tokens), 0) AS i, COALESCE(SUM(output_tokens), 0) AS o \
             FROM requests GROUP BY source, model ORDER BY n DESC",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.iter()
            .map(|r| {
                Ok(UsageSummary {
                    source: r.try_get("source")?,
                    model: r.try_get("model")?,
                    requests: r.try_get::<i64, _>("n")?.max(0) as u64,
                    input_tokens: r.try_get::<i64, _>("i")?.max(0) as u64,
                    output_tokens: r.try_get::<i64, _>("o")?.max(0) as u64,
                })
            })
            .collect()
    }

    // ---------- Événements du mode Code ----------

    /// Enregistre un événement du mode Code (édition, tâches, outil) et
    /// renvoie l'enregistrement créé.
    pub async fn log_code_event(
        &self,
        conversation_id: &str,
        message_id: Option<&str>,
        kind: &str,
        payload: &serde_json::Value,
    ) -> Result<CodeEventRecord> {
        let rec = CodeEventRecord {
            id: new_id(),
            conversation_id: conversation_id.to_string(),
            message_id: message_id.map(str::to_string),
            ts: now(),
            kind: kind.to_string(),
            payload: payload.clone(),
        };
        sqlx::query(
            "INSERT INTO code_events (id, conversation_id, message_id, ts, kind, payload_json) \
             VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(&rec.id)
        .bind(&rec.conversation_id)
        .bind(rec.message_id.as_deref())
        .bind(&rec.ts)
        .bind(&rec.kind)
        .bind(serde_json::to_string(&rec.payload)?)
        .execute(&self.pool)
        .await?;
        Ok(rec)
    }

    /// Événements d'une conversation, du plus ancien au plus récent.
    pub async fn list_code_events(
        &self,
        conversation_id: &str,
        limit: u32,
    ) -> Result<Vec<CodeEventRecord>> {
        let rows = sqlx::query(
            "SELECT id, conversation_id, message_id, ts, kind, payload_json \
             FROM code_events WHERE conversation_id = ? ORDER BY ts ASC, id ASC LIMIT ?",
        )
        .bind(conversation_id)
        .bind(i64::from(limit.clamp(1, 10_000)))
        .fetch_all(&self.pool)
        .await?;
        rows.iter()
            .map(|r| {
                let payload: String = r.try_get("payload_json")?;
                Ok(CodeEventRecord {
                    id: r.try_get("id")?,
                    conversation_id: r.try_get("conversation_id")?,
                    message_id: r.try_get("message_id")?,
                    ts: r.try_get("ts")?,
                    kind: r.try_get("kind")?,
                    payload: serde_json::from_str(&payload).unwrap_or(serde_json::Value::Null),
                })
            })
            .collect()
    }

    /// Efface les événements d'une conversation.
    pub async fn clear_code_events(&self, conversation_id: &str) -> Result<()> {
        sqlx::query("DELETE FROM code_events WHERE conversation_id = ?")
            .bind(conversation_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}

#[cfg(test)]
#[path = "db_tests.rs"]
mod tests;
