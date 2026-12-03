import type { Request, Response } from "express";
import type { Server } from "socket.io";
import { z } from "zod";
import { db } from "../database/db";
import { HttpError } from "../errors";
import { conversationRoom } from "../services/chat";

const userIdSchema = z.coerce.number().int().positive();
const statusSchema = z.enum(["pending", "approved", "rejected"]);

function publicUser(row: Record<string, unknown>) {
  return {
    id: Number(row.id),
    name: String(row.name),
    email: row.email === null ? null : String(row.email),
    phoneNumber: row.phone_number === null ? null : String(row.phone_number),
    role: String(row.role),
    status: String(row.status),
    createdAt: String(row.created_at),
    lastLoginAt: String(row.last_login_at)
  };
}

function authenticatedUserId(req: Request): number {
  if (!req.userId) {
    throw new HttpError(401, "Authentication required");
  }
  return req.userId;
}

export async function listAdminUsers(req: Request, res: Response): Promise<void> {
  const parsedStatus = req.query.status === undefined
    ? undefined
    : statusSchema.safeParse(req.query.status);
  if (parsedStatus && !parsedStatus.success) {
    throw new HttpError(400, "Invalid status filter");
  }

  const result = await db.execute({
    sql: `SELECT id, name, email, phone_number, role, status, created_at, last_login_at
          FROM users
          WHERE role = 'user' ${parsedStatus?.success ? "AND status = ?" : ""}
          ORDER BY last_login_at DESC, created_at DESC`,
    args: parsedStatus?.success ? [parsedStatus.data] : []
  });
  res.json({ users: result.rows.map((row) => publicUser(row)) });
}

export async function updateUserStatus(req: Request, res: Response): Promise<void> {
  const parsedId = userIdSchema.safeParse(req.params.id);
  const parsedStatus = statusSchema.safeParse(req.body?.status);
  if (!parsedId.success || !parsedStatus.success) {
    throw new HttpError(400, "Invalid user ID or status");
  }

  const userResult = await db.execute({
    sql: `SELECT id, name, email, phone_number, role, status, created_at, last_login_at
          FROM users WHERE id = ? AND role = 'user'`,
    args: [parsedId.data]
  });
  if (!userResult.rows[0]) {
    throw new HttpError(404, "User not found");
  }

  await db.execute({
    sql: "UPDATE users SET status = ? WHERE id = ? AND role = 'user'",
    args: [parsedStatus.data, parsedId.data]
  });
  const refreshed = await db.execute({
    sql: `SELECT id, name, email, phone_number, role, status, created_at, last_login_at
          FROM users WHERE id = ?`,
    args: [parsedId.data]
  });
  const userRow = refreshed.rows[0];
  if (!userRow) {
    throw new Error("Updated user could not be reloaded");
  }

  const user = publicUser(userRow);
  const io = req.app.get("io") as Server | undefined;
  const room = `user:${user.id}`;
  const conversations = await db.execute({
    sql: "SELECT conversation_id FROM conversation_members WHERE user_id = ?",
    args: [user.id]
  });
  const conversationRooms = conversations.rows.map((row) =>
    conversationRoom(Number(row.conversation_id))
  );
  if (user.status === "approved") {
    await io?.in(room).socketsJoin("approved_chat");
    if (conversationRooms.length) {
      await io?.in(room).socketsJoin(conversationRooms);
    }
  } else {
    await io?.in(room).socketsLeave("approved_chat");
    if (conversationRooms.length) {
      await io?.in(room).socketsLeave(conversationRooms);
    }
  }
  io?.to(room).emit("status_updated", { user, status: user.status });
  res.json({ user });
}

export async function listRoomMessages(req: Request, res: Response): Promise<void> {
  authenticatedUserId(req);
  const result = await db.execute(
    `SELECT id, sender_id AS senderId, sender_name AS senderName,
            sender_role AS senderRole, text, created_at AS createdAt
     FROM room_messages ORDER BY id DESC LIMIT 100`
  );
  res.json({
    messages: result.rows.reverse().map((row) => ({
      id: Number(row.id),
      senderId: Number(row.senderId),
      senderName: String(row.senderName),
      senderRole: String(row.senderRole),
      text: String(row.text),
      createdAt: String(row.createdAt)
    }))
  });
}
