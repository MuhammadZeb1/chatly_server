import { createClient } from "@libsql/client";
import { env } from "../config/env";

export const db = createClient({
  url: env.tursoDatabaseUrl,
  authToken: env.tursoAuthToken
});

const usersTable = `CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 60),
  email TEXT COLLATE NOCASE UNIQUE,
  phone_number TEXT UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK(email IS NOT NULL OR phone_number IS NOT NULL)
)`;

const schema = [
  `CREATE TABLE IF NOT EXISTS conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    direct_key TEXT UNIQUE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE TABLE IF NOT EXISTS conversation_members (
    conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (conversation_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS messages (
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
  )`,
  `CREATE TABLE IF NOT EXISTS pending_messages (
    id TEXT PRIMARY KEY,
    sender_id TEXT NOT NULL,
    receiver_id TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS media (
    media_key TEXT PRIMARY KEY,
    conversation_id INTEGER NOT NULL,
    mime_type TEXT NOT NULL,
    content BLOB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_conversation_members_user
    ON conversation_members(user_id, conversation_id)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
    ON messages(conversation_id, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_pending_messages_receiver_created
    ON pending_messages(receiver_id, created_at ASC)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_media_key
    ON messages(media_key) WHERE media_key IS NOT NULL`
];

async function ensureUsersTable(): Promise<void> {
  const result = await db.execute("PRAGMA table_info(users)");
  if (result.rows.length === 0) {
    await db.execute(usersTable);
    return;
  }

  const emailColumn = result.rows.find((column) => column.name === "email");
  const phoneColumn = result.rows.find(
    (column) => column.name === "phone_number"
  );
  if (!emailColumn) {
    throw new Error("Cannot migrate users table: email column is missing");
  }
  if (phoneColumn && Number(emailColumn.notnull) === 0) {
    return;
  }

  const phoneValue = phoneColumn ? "phone_number" : "NULL";
  await db.execute("PRAGMA foreign_keys = OFF");
  await db.execute("PRAGMA legacy_alter_table = ON");
  try {
    await db.batch(
      [
        "ALTER TABLE users RENAME TO users_before_phone_migration",
        usersTable,
        `INSERT INTO users
           (id, name, email, phone_number, password_hash, created_at)
         SELECT id, name, email, ${phoneValue}, password_hash, created_at
         FROM users_before_phone_migration`,
        "DROP TABLE users_before_phone_migration"
      ],
      "write"
    );
  } finally {
    await db.execute("PRAGMA legacy_alter_table = OFF");
    await db.execute("PRAGMA foreign_keys = ON");
  }
}

let initialization: Promise<void> | undefined;

export function initializeDatabase(): Promise<void> {
  if (!initialization) {
    initialization = ensureUsersTable()
      .then(() => db.batch(schema, "write"))
      .then(
      () => undefined,
      (error: unknown) => {
        initialization = undefined;
        throw error;
      }
      );
  }
  return initialization;
}
