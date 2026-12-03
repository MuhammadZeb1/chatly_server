import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { z } from "zod";
import { db } from "../database/db";
import { HttpError } from "../errors";

const sendMessageSchema = z.object({
  id: z.string().uuid().optional(),
  receiverId: z.coerce.number().int().positive(),
  content: z.string().trim().min(1).max(4000)
});

const acknowledgeSchema = z.object({
  messageIds: z.array(z.string().trim().min(1).max(128)).max(500)
});

type PendingMessageRow = {
  id: string;
  sender_id: string;
  receiver_id: string;
  content: string;
  created_at: string;
};

function authenticatedUserId(req: Request): number {
  if (!req.userId) {
    throw new HttpError(401, "Authentication required");
  }
  return req.userId;
}

export async function sendPendingMessage(
  req: Request,
  res: Response
): Promise<void> {
  const senderId = authenticatedUserId(req);
  const parsed = sendMessageSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid message");
  }

  const { receiverId, content } = parsed.data;
  if (senderId === receiverId) {
    throw new HttpError(400, "You cannot send a message to yourself");
  }

  const receiver = await db.execute({
    sql: "SELECT id FROM users WHERE id = ?",
    args: [receiverId]
  });
  if (receiver.rows.length === 0) {
    throw new HttpError(404, "Recipient not found");
  }

  const message: PendingMessageRow = {
    id: parsed.data.id ?? randomUUID(),
    sender_id: String(senderId),
    receiver_id: String(receiverId),
    content,
    created_at: new Date().toISOString()
  };

  const inserted = await db.execute({
    sql: `INSERT INTO pending_messages
            (id, sender_id, receiver_id, content, created_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(id) DO NOTHING`,
    args: [
      message.id,
      message.sender_id,
      message.receiver_id,
      message.content,
      message.created_at
    ]
  });

  const saved = await db.execute({
    sql: `SELECT id, sender_id, receiver_id, content, created_at
          FROM pending_messages WHERE id = ?`,
    args: [message.id]
  });
  const savedRow = saved.rows[0];
  if (!savedRow) {
    throw new Error("Queued message could not be loaded");
  }
  if (
    String(savedRow.sender_id) !== message.sender_id ||
    String(savedRow.receiver_id) !== message.receiver_id ||
    String(savedRow.content) !== message.content
  ) {
    throw new HttpError(409, "Message ID is already in use");
  }

  res.status(inserted.rowsAffected > 0 ? 201 : 200).json({
    message: {
      id: String(savedRow.id),
      sender_id: String(savedRow.sender_id),
      receiver_id: String(savedRow.receiver_id),
      content: String(savedRow.content),
      created_at: String(savedRow.created_at)
    }
  });
}

export async function getPendingMessages(
  req: Request,
  res: Response
): Promise<void> {
  const receiverId = String(authenticatedUserId(req));
  const result = await db.execute({
    sql: `SELECT pending_messages.id, pending_messages.sender_id,
                 pending_messages.receiver_id, pending_messages.content,
                 pending_messages.created_at, users.name AS sender_name
          FROM pending_messages
          LEFT JOIN users ON users.id = CAST(pending_messages.sender_id AS INTEGER)
          WHERE pending_messages.receiver_id = ?
          ORDER BY pending_messages.created_at ASC`,
    args: [receiverId]
  });

  const messages = result.rows.map((row) => ({
    id: String(row.id),
    sender_id: String(row.sender_id),
    receiver_id: String(row.receiver_id),
    content: String(row.content),
    created_at: String(row.created_at),
    ...(typeof row.sender_name === "string"
      ? { sender_name: row.sender_name }
      : {})
  }));
  res.json({ messages });
}

export async function acknowledgePendingMessages(
  req: Request,
  res: Response
): Promise<void> {
  const receiverId = String(authenticatedUserId(req));
  const parsed = acknowledgeSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid message IDs");
  }

  const messageIds = [...new Set(parsed.data.messageIds)];
  if (messageIds.length === 0) {
    res.json({ deletedCount: 0 });
    return;
  }

  const placeholders = messageIds.map(() => "?").join(", ");
  const result = await db.execute({
    sql: `DELETE FROM pending_messages
          WHERE receiver_id = ? AND id IN (${placeholders})`,
    args: [receiverId, ...messageIds]
  });

  res.json({ deletedCount: result.rowsAffected });
}
