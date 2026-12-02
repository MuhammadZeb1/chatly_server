import fs from "node:fs";
import path from "node:path";
import { dataDirectory, db } from "../database/db";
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

export const mediaDirectory = path.join(dataDirectory, "media");
fs.mkdirSync(mediaDirectory, { recursive: true });

export function isConversationMember(conversationId: number, userId: number): boolean {
  return Boolean(
    db
      .prepare(
        "SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?"
      )
      .get(conversationId, userId)
  );
}

export function assertConversationMember(conversationId: number, userId: number): void {
  if (!isConversationMember(conversationId, userId)) {
    throw new HttpError(404, "Conversation not found");
  }
}

export function createMessage(
  conversationId: number,
  senderId: number,
  input: NewChatMessage
): ChatMessage {
  assertConversationMember(conversationId, senderId);

  const content =
    input.type === "text"
      ? input.content
      : input.type === "image"
        ? "Image"
        : input.type === "voice"
          ? "Voice message"
          : "Shared a location";
  const mediaKey = input.type === "image" || input.type === "voice"
    ? input.mediaKey
    : null;
  const mimeType = input.type === "image" || input.type === "voice"
    ? input.mimeType
    : null;
  const latitude = input.type === "location" ? input.latitude : null;
  const longitude = input.type === "location" ? input.longitude : null;

  const result = db
    .prepare(
      `INSERT INTO messages
         (conversation_id, sender_id, content, message_type, media_key, mime_type,
          latitude, longitude)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      conversationId,
      senderId,
      content,
      input.type,
      mediaKey,
      mimeType,
      latitude,
      longitude
    );

  const record = db
    .prepare(
      `SELECT m.id, m.conversation_id AS conversationId,
              m.sender_id AS senderId, u.name AS senderName, m.content,
              m.created_at AS createdAt, m.message_type AS type,
              m.media_key AS mediaKey, m.mime_type AS mimeType,
              m.latitude, m.longitude
       FROM messages m
       JOIN users u ON u.id = m.sender_id
       WHERE m.id = ?`
    )
    .get(Number(result.lastInsertRowid)) as
    | {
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
      }
    | undefined;

  if (!record) {
    throw new Error("Saved message could not be loaded");
  }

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

export function getMediaRecord(mediaKey: string):
  | { conversationId: number; mimeType: string }
  | undefined {
  return db
    .prepare(
      "SELECT conversation_id AS conversationId, mime_type AS mimeType FROM messages WHERE media_key = ?"
    )
    .get(mediaKey) as { conversationId: number; mimeType: string } | undefined;
}

export function conversationRoom(conversationId: number): string {
  return `conversation:${conversationId}`;
}
