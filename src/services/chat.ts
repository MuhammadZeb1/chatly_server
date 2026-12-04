import { db } from "../database/db";
import { HttpError } from "../errors";

export type MessageType = "text" | "image" | "voice" | "location";

export type ChatMessage = {
  id: number;
  conversationId: number;
  senderId: number;
  senderName: string;
  content: string;
  createdAt: string;
  type: MessageType;
  mediaUrl?: string;
  mimeType?: string;
  latitude?: number;
  longitude?: number;
};

export type NewChatMessage =
  | { type: "text"; content: string }
  | { type: "image"; mediaKey: string; mimeType: string }
  | { type: "voice"; mediaKey: string; mimeType: string }
  | { type: "location"; latitude: number; longitude: number };

type MessageRecord = {
  id: number;
  conversationId: number;
  senderId: number;
  senderName: string;
  content: string;
  createdAt: string;
  type: MessageType;
  mediaKey: string | null;
  mimeType: string | null;
  latitude: number | null;
  longitude: number | null;
};

export async function isConversationMember(
  conversationId: number,
  userId: number
): Promise<boolean> {
  const result = await db.execute({
    sql: `SELECT 1 FROM conversation_members
          WHERE conversation_id = ? AND user_id = ?`,
    args: [conversationId, userId]
  });
  return result.rows.length > 0;
}

export async function assertConversationMember(
  conversationId: number,
  userId: number
): Promise<void> {
  if (!(await isConversationMember(conversationId, userId))) {
    throw new HttpError(404, "Conversation not found");
  }
}

export async function createMessage(
  conversationId: number,
  senderId: number,
  input: NewChatMessage
): Promise<ChatMessage> {
  await assertConversationMember(conversationId, senderId);

  const content =
    input.type === "text"
      ? input.content
      : input.type === "image"
        ? "Image"
        : input.type === "voice"
          ? "Voice message"
          : "Shared a location";
  const mediaKey =
    input.type === "image" || input.type === "voice" ? input.mediaKey : null;
  const mimeType =
    input.type === "image" || input.type === "voice" ? input.mimeType : null;
  const latitude = input.type === "location" ? input.latitude : null;
  const longitude = input.type === "location" ? input.longitude : null;

  const inserted = await db.execute({
    sql: `INSERT INTO messages
            (conversation_id, sender_id, content, message_type, media_key, mime_type,
             latitude, longitude)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      conversationId,
      senderId,
      content,
      input.type,
      mediaKey,
      mimeType,
      latitude,
      longitude
    ]
  });

  if (inserted.lastInsertRowid === undefined) {
    throw new Error("Saved message did not return an ID");
  }

  const selected = await db.execute({
    sql: `SELECT m.id, m.conversation_id AS conversationId,
                 m.sender_id AS senderId, u.name AS senderName, m.content,
                 m.created_at AS createdAt, m.message_type AS type,
                 m.media_key AS mediaKey, m.mime_type AS mimeType,
                 m.latitude, m.longitude
          FROM messages m
          JOIN users u ON u.id = m.sender_id
          WHERE m.id = ?`,
    args: [Number(inserted.lastInsertRowid)]
  });
  const row = selected.rows[0];
  if (!row) {
    throw new Error("Saved message could not be loaded");
  }

  const record: MessageRecord = {
    id: Number(row.id),
    conversationId: Number(row.conversationId),
    senderId: Number(row.senderId),
    senderName: String(row.senderName),
    content: String(row.content),
    createdAt: String(row.createdAt),
    type: String(row.type) as MessageType,
    mediaKey: row.mediaKey === null ? null : String(row.mediaKey),
    mimeType: row.mimeType === null ? null : String(row.mimeType),
    latitude: row.latitude === null ? null : Number(row.latitude),
    longitude: row.longitude === null ? null : Number(row.longitude)
  };

  return {
    id: record.id,
    conversationId: record.conversationId,
    senderId: record.senderId,
    senderName: record.senderName,
    content: record.content,
    createdAt: record.createdAt,
    type: record.type,
    ...(record.mediaKey ? { mediaUrl: `/api/media/${record.mediaKey}` } : {}),
    ...(record.mimeType ? { mimeType: record.mimeType } : {}),
    ...(record.latitude !== null ? { latitude: record.latitude } : {}),
    ...(record.longitude !== null ? { longitude: record.longitude } : {})
  };
}

export async function saveMedia(
  mediaKey: string,
  conversationId: number,
  mimeType: string,
  content: Uint8Array
): Promise<void> {
  await db.execute({
    sql: `INSERT INTO media (media_key, conversation_id, mime_type, content)
          VALUES (?, ?, ?, ?)`,
    args: [mediaKey, conversationId, mimeType, content]
  });
}

export async function deleteMedia(mediaKey: string): Promise<void> {
  await db.execute({
    sql: "DELETE FROM media WHERE media_key = ?",
    args: [mediaKey]
  });
}

export async function getMediaRecord(mediaKey: string): Promise<{
  conversationId: number;
  mimeType: string;
  content: Uint8Array;
} | undefined> {
  const result = await db.execute({
    sql: `SELECT conversation_id AS conversationId, mime_type AS mimeType, content
          FROM media WHERE media_key = ?`,
    args: [mediaKey]
  });
  const row = result.rows[0];
  if (!row) {
    return undefined;
  }
  const content: unknown = row.content;
  if (content instanceof ArrayBuffer) {
    return {
      conversationId: Number(row.conversationId),
      mimeType: String(row.mimeType),
      content: new Uint8Array(content)
    };
  }
  if (content instanceof Uint8Array) {
    return {
      conversationId: Number(row.conversationId),
      mimeType: String(row.mimeType),
      content
    };
  }
  throw new Error("Stored media has an invalid binary representation");
}

export function conversationRoom(conversationId: number): string {
  return `conversation:${conversationId}`;
}
