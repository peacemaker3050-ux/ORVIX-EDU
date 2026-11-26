CREATE TABLE IF NOT EXISTS chat_members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope_key TEXT NOT NULL,
    phone TEXT NOT NULL,
    name TEXT NOT NULL,
    email TEXT DEFAULT '',
    uid TEXT DEFAULT '',
    student_code TEXT DEFAULT '',
    created_at INTEGER NOT NULL,
    UNIQUE(scope_key, phone)
);

CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope_key TEXT NOT NULL,
    group_id TEXT NOT NULL,
    sender_name TEXT NOT NULL,
    sender_phone TEXT NOT NULL,
    message_type TEXT NOT NULL,
    message_text TEXT,
    media_url TEXT,
    created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_scope_group_time
ON chat_messages(scope_key, group_id, created_at DESC);

CREATE TABLE IF NOT EXISTS chat_reactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope_key TEXT NOT NULL,
    group_id TEXT NOT NULL,
    message_id INTEGER NOT NULL,
    phone TEXT NOT NULL,
    reaction TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(scope_key, group_id, message_id, phone)
);

CREATE TABLE IF NOT EXISTS chat_group_settings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope_key TEXT NOT NULL,
    group_id TEXT NOT NULL,
    is_locked INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT,
    updated_at INTEGER NOT NULL,
    UNIQUE(scope_key, group_id)
);

CREATE TABLE IF NOT EXISTS chat_reads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope_key TEXT NOT NULL,
    group_id TEXT NOT NULL,
    message_id INTEGER NOT NULL,
    phone TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(scope_key, group_id, message_id, phone)
);

CREATE TABLE IF NOT EXISTS watcher_state (
    state_key TEXT PRIMARY KEY,
    state_value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
