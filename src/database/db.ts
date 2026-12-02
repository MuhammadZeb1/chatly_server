import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { env } from "../config/env";

export const dataDirectory = path.dirname(env.databasePath);
fs.mkdirSync(dataDirectory, { recursive: true });

export const db = new DatabaseSync(env.databasePath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
`);

export function inTransaction<T>(operation: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        "Database transaction failed and could not be rolled back"
      );
    }
    throw error;
  }
}

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 60),
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    direct_key TEXT UNIQUE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS conversation_members (
    conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (conversation_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL,
    sender_id INTEGER NOT NULL,
    content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 4000),
    message_type TEXT NOT NULL DEFAULT 'text'
      CHECK(message_type IN ('text', 'image', 'voice', 'location')),
    media_key TEXT,
    mime_type TEXT,
    latitude REAL,
    longitude REAL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    FOREIGN KEY (conversation_id, sender_id)
      REFERENCES conversation_members(conversation_id, user_id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_conversation_members_user
    ON conversation_members(user_id, conversation_id);
  CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
    ON messages(conversation_id, id DESC);
`);

const messageColumns = new Set(
  (db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).map(
    ({ name }) => name
  )
);

if (!messageColumns.has("message_type")) {
  db.exec(
    "ALTER TABLE messages ADD COLUMN message_type TEXT NOT NULL DEFAULT 'text' CHECK(message_type IN ('text', 'image', 'voice', 'location'))"
  );
}
if (!messageColumns.has("media_key")) {
  db.exec("ALTER TABLE messages ADD COLUMN media_key TEXT");
}
if (!messageColumns.has("mime_type")) {
  db.exec("ALTER TABLE messages ADD COLUMN mime_type TEXT");
}
if (!messageColumns.has("latitude")) {
  db.exec("ALTER TABLE messages ADD COLUMN latitude REAL");
}
if (!messageColumns.has("longitude")) {
  db.exec("ALTER TABLE messages ADD COLUMN longitude REAL");
}

db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_media_key
    ON messages(media_key) WHERE media_key IS NOT NULL;
`);
