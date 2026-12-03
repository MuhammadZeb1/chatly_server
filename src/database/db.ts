import { createClient, type Transaction } from "@libsql/client";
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
  role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user', 'admin')),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending', 'approved', 'rejected')),
  last_login_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK(email IS NOT NULL OR phone_number IS NOT NULL)
)`;

const schema = [
  `CREATE TABLE IF NOT EXISTS room_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sender_name TEXT NOT NULL,
    sender_role TEXT NOT NULL CHECK(sender_role IN ('user', 'admin')),
    text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 4000),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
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
  `CREATE INDEX IF NOT EXISTS idx_room_messages_created
    ON room_messages(id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_pending_messages_receiver_created
    ON pending_messages(receiver_id, created_at ASC)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_media_key
    ON messages(media_key) WHERE media_key IS NOT NULL`
];

async function ensureUsersTable(): Promise<void> {
  console.info("[db:migration] users table inspection started");
  const initialInfo = await db.execute("PRAGMA table_info(users)");
  const initialEmailColumn = initialInfo.rows.find(
    (column) => column.name === "email"
  );
  const initialPhoneColumn = initialInfo.rows.find(
    (column) => column.name === "phone_number"
  );
  const mayNeedPhoneMigration =
    initialInfo.rows.length > 0 &&
    (!initialPhoneColumn || Number(initialEmailColumn?.notnull) !== 0);

  if (mayNeedPhoneMigration) {
    await db.execute("PRAGMA foreign_keys = OFF");
  }

  let transaction: Transaction | undefined;
  try {
    transaction = await db.transaction("write");
    const result = await transaction.execute("PRAGMA table_info(users)");
    const oldColumnNames = new Set(
      result.rows.map((column) => String(column.name))
    );

    if (result.rows.length === 0) {
      console.info("[db:migration] users table creation started");
      await transaction.execute(usersTable);
      console.info("[db:migration] users table creation done");
    } else {
      console.info("[db:migration] users table creation skipped (already exists)");
      const emailColumn = result.rows.find((column) => column.name === "email");
      const phoneColumn = result.rows.find(
        (column) => column.name === "phone_number"
      );
      if (!emailColumn) {
        throw new Error("Cannot migrate users table: email column is missing");
      }

      if (!phoneColumn || Number(emailColumn.notnull) !== 0) {
        const phoneValue = phoneColumn ? "phone_number" : "NULL";
        const copyColumns = [
          "id",
          "name",
          "email",
          "phone_number",
          "password_hash",
          "created_at"
        ];
        const sourceColumns = [
          "id",
          "name",
          "email",
          phoneValue,
          "password_hash",
          "created_at"
        ];
        const preservedColumns = ["role", "status", "last_login_at"].filter(
          (columnName) => oldColumnNames.has(columnName)
        );
        copyColumns.push(...preservedColumns);
        sourceColumns.push(
          ...preservedColumns.map((columnName) =>
            columnName === "last_login_at"
              ? "COALESCE(last_login_at, created_at)"
              : columnName
          )
        );
        console.info("[db:migration] users phone migration started", {
          preservedColumns
        });
        const foreignKeys = await transaction.execute("PRAGMA foreign_keys");
        if (Number(foreignKeys.rows[0]?.[0]) !== 0) {
          throw new Error(
            "Refusing phone migration: foreign_keys is ON, DROP TABLE users would cascade-delete chat data"
          );
        }
        await transaction.batch([
          "DROP TABLE IF EXISTS users_before_phone_migration",
          "CREATE TABLE users_before_phone_migration AS SELECT * FROM users",
          "DROP TABLE users",
          usersTable,
          `INSERT INTO users
             (${copyColumns.join(", ")})
           SELECT ${sourceColumns.join(", ")}
           FROM users_before_phone_migration`,
          "DROP TABLE users_before_phone_migration"
        ]);
        console.info("[db:migration] users phone migration done");
      } else {
        console.info(
          "[db:migration] users phone migration skipped (phone schema is current)"
        );
      }
    }

    await addUserColumnIfMissing(
      transaction,
      "role",
      "ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user', 'admin'))"
    );
    await addUserColumnIfMissing(
      transaction,
      "status",
      "ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected'))"
    );
    await addUserColumnIfMissing(
      transaction,
      "last_login_at",
      "ALTER TABLE users ADD COLUMN last_login_at TEXT"
    );
    console.info("[db:migration] last_login_at backfill started");
    await transaction.execute(
      "UPDATE users SET last_login_at = created_at WHERE last_login_at IS NULL"
    );
    console.info("[db:migration] last_login_at backfill done");
    await transaction.commit();
    console.info("[db:migration] users table inspection done");
  } catch (error) {
    console.error("[db:migration] users table migration failed", error);
    throw error;
  } finally {
    transaction?.close();
    if (mayNeedPhoneMigration) {
      await db.execute("PRAGMA foreign_keys = ON");
    }
  }
}

async function addUserColumnIfMissing(
  transaction: Pick<Transaction, "execute">,
  columnName: string,
  alterStatement: string
): Promise<void> {
  console.info(`[db:migration] users.${columnName} column started`);
  const result = await transaction.execute("PRAGMA table_info(users)");
  if (result.rows.some((column) => String(column.name) === columnName)) {
    console.info(
      `[db:migration] users.${columnName} column skipped (already exists)`
    );
    return;
  }

  try {
    await transaction.execute(alterStatement);
    console.info(`[db:migration] users.${columnName} column done`);
  } catch (error) {
    const duplicateColumnMessage = `duplicate column name: ${columnName}`;
    const message =
      typeof error === "object" &&
      error !== null &&
      "message" in error &&
      typeof error.message === "string"
        ? error.message.toLowerCase()
        : "";
    if (
      !message.includes(duplicateColumnMessage)
    ) {
      throw error;
    }
    console.info(
      `[db:migration] users.${columnName} column skipped (created concurrently)`
    );
  }
}

let initialization: Promise<void> | undefined;

export function initializeDatabase(): Promise<void> {
  if (!initialization) {
    console.info("[db:migration] database initialization started", {
      module: __filename,
      deployment: process.env.VERCEL_GIT_COMMIT_SHA ?? "local"
    });
    initialization = ensureUsersTable()
      .then(() => {
        console.info("[db:migration] application schema started");
        return db.batch(schema, "write");
      })
      .then(() => {
        console.info("[db:migration] application schema done");
      })
      .then(
        () => {
          console.info("[db:migration] database initialization done");
        },
        (error: unknown) => {
          initialization = undefined;
          console.error("[db:migration] database initialization failed", error);
          throw error;
        }
      );
  }
  return initialization;
}
