-- Événements persistants du mode Code (éditions avec diff, tâches, outils)
-- pour reconstruire la vue diff et la liste des tâches après rechargement.
CREATE TABLE code_events (
    id              TEXT PRIMARY KEY NOT NULL,
    conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
    message_id      TEXT,
    ts              TEXT NOT NULL,
    kind            TEXT NOT NULL,
    payload_json    TEXT NOT NULL
);
CREATE INDEX idx_code_events_conversation ON code_events (conversation_id, ts);
