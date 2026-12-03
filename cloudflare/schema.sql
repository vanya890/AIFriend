CREATE TABLE IF NOT EXISTS inbox (
  update_id INTEGER PRIMARY KEY,
  chat_id TEXT NOT NULL,
  received_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  error_code TEXT
);

CREATE INDEX IF NOT EXISTS idx_inbox_chat_status
  ON inbox(chat_id, status, received_at);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  thread_key TEXT NOT NULL,
  message_id INTEGER NOT NULL,
  update_id INTEGER NOT NULL,
  sender_id TEXT,
  sender_name TEXT,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'channel')),
  text TEXT NOT NULL DEFAULT '',
  audio_transcript TEXT,
  media_type TEXT,
  reply_to_message_id INTEGER,
  created_at TEXT NOT NULL,
  UNIQUE(chat_id, message_id, role)
);

CREATE INDEX IF NOT EXISTS idx_messages_context
  ON messages(chat_id, thread_key, id DESC);

CREATE INDEX IF NOT EXISTS idx_messages_sender
  ON messages(chat_id, sender_id, update_id);

CREATE INDEX IF NOT EXISTS idx_messages_owner_thread_history
  ON messages(chat_id, thread_key, sender_id, role, id DESC);

CREATE INDEX IF NOT EXISTS idx_messages_reply_target
  ON messages(chat_id, thread_key, reply_to_message_id, role);

CREATE TABLE IF NOT EXISTS thread_links (
  discussion_chat_id TEXT NOT NULL,
  message_id INTEGER NOT NULL,
  thread_key TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  channel_post_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (discussion_chat_id, message_id)
);

CREATE INDEX IF NOT EXISTS idx_thread_links_thread
  ON thread_links(discussion_chat_id, thread_key);

CREATE INDEX IF NOT EXISTS idx_thread_links_discussion_channel
  ON thread_links(discussion_chat_id, channel_id, thread_key);

CREATE TABLE IF NOT EXISTS long_term_memory (
  chat_id TEXT NOT NULL,
  owner_key TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  facts_json TEXT NOT NULL DEFAULT '[]',
  last_consolidated_update_id INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (chat_id, owner_key)
);


CREATE TABLE IF NOT EXISTS user_memory (
  owner_user_id TEXT PRIMARY KEY,
  summary TEXT NOT NULL DEFAULT '',
  facts_json TEXT NOT NULL DEFAULT '[]',
  last_message_row_id INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversation_summaries (
  chat_id TEXT NOT NULL,
  thread_key TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  last_message_row_id INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (chat_id, thread_key)
);

CREATE TABLE IF NOT EXISTS shared_memory (
  memory_key TEXT PRIMARY KEY,
  summary TEXT NOT NULL DEFAULT '',
  facts_json TEXT NOT NULL DEFAULT '[]',
  last_message_id INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_global_memory
  ON messages(id, role);

CREATE INDEX IF NOT EXISTS idx_messages_owner_memory
  ON messages(sender_id, role, id);

CREATE INDEX IF NOT EXISTS idx_messages_thread_summary
  ON messages(chat_id, thread_key, id);

CREATE TABLE IF NOT EXISTS outbox (
  command_id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  reply_to_message_id INTEGER NOT NULL,
  status TEXT NOT NULL,
  response_text TEXT,
  telegram_message_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS control_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
