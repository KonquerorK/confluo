-- Schéma initial de Confluo.
-- Les PRAGMA (WAL, foreign_keys) sont posés à la connexion, pas ici.

CREATE TABLE settings (
    key   TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
);

-- Configuration NON secrète des providers (les clés sont dans le keyring).
CREATE TABLE providers (
    id          TEXT PRIMARY KEY NOT NULL,
    config_json TEXT NOT NULL,
    position    INTEGER NOT NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

CREATE TABLE aliases (
    name         TEXT PRIMARY KEY NOT NULL,
    targets_json TEXT NOT NULL
);

CREATE TABLE conversations (
    id             TEXT PRIMARY KEY NOT NULL,
    title          TEXT NOT NULL,
    model          TEXT,
    pinned         INTEGER NOT NULL DEFAULT 0,
    tags_json      TEXT NOT NULL DEFAULT '[]',
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL,
    active_leaf_id TEXT
);
CREATE INDEX idx_conversations_order ON conversations (pinned DESC, updated_at DESC);

-- Messages en ARBRE : parent_id permet branches et versions (édition, régénération).
CREATE TABLE messages (
    id              TEXT PRIMARY KEY NOT NULL,
    conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
    parent_id       TEXT REFERENCES messages (id) ON DELETE CASCADE,
    role            TEXT NOT NULL,
    content_json    TEXT NOT NULL,
    model           TEXT,
    status          TEXT NOT NULL,
    error_json      TEXT,
    usage_json      TEXT,
    created_at      TEXT NOT NULL
);
CREATE INDEX idx_messages_conversation ON messages (conversation_id, created_at);
CREATE INDEX idx_messages_parent ON messages (parent_id);

-- Recherche plein texte (texte des messages), maintenue par l'application.
CREATE VIRTUAL TABLE messages_fts USING fts5 (
    text,
    conversation_id UNINDEXED,
    message_id UNINDEXED,
    tokenize = 'unicode61 remove_diacritics 2'
);

-- Journal des requêtes (API locale et app) : jamais de prompt ni de clé.
CREATE TABLE requests (
    id             TEXT PRIMARY KEY NOT NULL,
    ts             TEXT NOT NULL,
    source         TEXT NOT NULL,
    model          TEXT NOT NULL,
    input_tokens   INTEGER,
    output_tokens  INTEGER,
    latency_ms     INTEGER,
    status         TEXT NOT NULL,
    error_redacted TEXT,
    client         TEXT
);
CREATE INDEX idx_requests_ts ON requests (ts DESC);
