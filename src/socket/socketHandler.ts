import type { Server, Socket } from "socket.io";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { z } from "zod";
import { env } from "../config/env";
import { db, initializeDatabase } from "../database/db";
import { createMessage, conversationRoom } from "../services/chat";

type ChatSocketData = {
  userId: number;
  role: "user" | "admin";
  status: "pending" | "approved" | "rejected";
  name: string;
};
type AuthenticatedSocket = Socket & { userId: number; data: ChatSocketData };
type Ack = (result: { ok: true; message?: unknown } | { ok: false; error: string }) => void;

const joinSchema = z.object({
  conversationId: z.number().int().positive()
});
const sendSchema = z.object({
  conversationId: z.number().int().positive(),
  content: z.string().trim().min(1).max(4000)
});
const roomMessageSchema = z.object({
  text: z.string().trim().min(1).max(4000)
});

function socketUserId(token: unknown): number {
  if (typeof token !== "string" || token.length === 0) {
    throw new Error("Authentication required");
  }

  try {
    const payload = jwt.verify(token, env.jwtSecret);
    if (
      typeof payload === "string" ||
      typeof (payload as JwtPayload).sub !== "string" ||
      !/^[1-9]\d*$/.test((payload as JwtPayload).sub as string)
    ) {
      throw new Error("Invalid authentication token");
    }

    return Number((payload as JwtPayload).sub);
  } catch {
    throw new Error("Invalid or expired authentication token");
  }
}

function reportSocketError(
  socket: AuthenticatedSocket,
  error: unknown,
  ack?: Ack
): void {
  const message =
    error instanceof Error ? error.message : "Unable to complete chat operation";
  if (!(error instanceof Error)) {
    console.error("Unexpected Socket.IO error", error);
  }
  ack?.({ ok: false, error: message });
  socket.emit("chat:error", { error: message });
}

async function assertChatAccess(socket: AuthenticatedSocket): Promise<void> {
  const result = await db.execute({
    sql: "SELECT role, status FROM users WHERE id = ?",
    args: [socket.userId]
  });
  const row = result.rows[0];
  if (!row) {
    throw new Error("Account no longer exists");
  }
  socket.data.role = String(row.role) as ChatSocketData["role"];
  socket.data.status = String(row.status) as ChatSocketData["status"];
  if (socket.data.role !== "admin" && socket.data.status !== "approved") {
    throw new Error("Your account is waiting for admin approval");
  }
}

export function attachSocketHandlers(io: Server): void {
  io.use((socket, next) => {
    void (async () => {
      const userId = socketUserId(socket.handshake.auth?.token);
      await initializeDatabase();
      const result = await db.execute({
        sql: "SELECT id, name, role, status FROM users WHERE id = ?",
        args: [userId]
      });
      const row = result.rows[0];
      if (!row) {
        next(new Error("Account no longer exists"));
        return;
      }

      Object.assign(socket.data, {
        userId,
        name: String(row.name),
        role: String(row.role) as ChatSocketData["role"],
        status: String(row.status) as ChatSocketData["status"]
      });
      next();
    })().catch((error: unknown) => {
      next(error instanceof Error ? error : new Error("Authentication failed"));
    });
  });

  io.on("connection", (rawSocket) => {
    const socket = rawSocket as AuthenticatedSocket;
    socket.userId = socket.data.userId;
    const userRoom = `user:${socket.userId}`;
    void socket.join(userRoom);
    if (socket.data.role === "admin") {
      void socket.join(["admins", "approved_chat"]);
    } else if (socket.data.status === "approved") {
      void socket.join("approved_chat");
    }
    socket.emit("status_updated", {
      status: socket.data.status,
      user: {
        id: socket.userId,
        name: socket.data.name,
        role: socket.data.role,
        status: socket.data.status
      }
    });

    if (socket.data.role === "admin" || socket.data.status === "approved") {
      void db.execute({
        sql: "SELECT conversation_id FROM conversation_members WHERE user_id = ?",
        args: [socket.userId]
      }).then((result) => {
        const rooms = result.rows.map((row) =>
          conversationRoom(Number(row.conversation_id))
        );
        return socket.join(rooms);
      }).catch((error: unknown) => reportSocketError(socket, error));
    }

    socket.on("conversation:join", (payload: unknown, ack?: Ack) => {
      const parsed = joinSchema.safeParse(payload);
      if (!parsed.success) {
        reportSocketError(socket, new Error("Invalid conversation id"), ack);
        return;
      }

      void assertChatAccess(socket).then(() => db.execute({
        sql: `SELECT 1 FROM conversation_members
              WHERE conversation_id = ? AND user_id = ?`,
        args: [parsed.data.conversationId, socket.userId]
      })).then(async (result) => {
        if (result.rows.length === 0) {
          reportSocketError(socket, new Error("Conversation not found"), ack);
          return;
        }

        await socket.join(conversationRoom(parsed.data.conversationId));
        ack?.({ ok: true });
      }).catch((error: unknown) => reportSocketError(socket, error, ack));
    });

    socket.on("message:send", (payload: unknown, ack?: Ack) => {
      const parsed = sendSchema.safeParse(payload);
      if (!parsed.success) {
        reportSocketError(socket, new Error(parsed.error.issues[0]?.message ?? "Invalid message"), ack);
        return;
      }

      void assertChatAccess(socket).then(() => createMessage(
          parsed.data.conversationId,
          socket.userId,
          { type: "text", content: parsed.data.content }
        )).then((message) => {
        io.to(conversationRoom(parsed.data.conversationId)).emit("message:new", message);
        ack?.({ ok: true, message });
        }).catch((error: unknown) => reportSocketError(socket, error, ack));
    });

    socket.on("send_message", (payload: unknown, ack?: Ack) => {
      const parsed = roomMessageSchema.safeParse(payload);
      if (!parsed.success) {
        reportSocketError(
          socket,
          new Error(parsed.error.issues[0]?.message ?? "Invalid message"),
          ack
        );
        return;
      }

      void assertChatAccess(socket).then(async () => {
        const inserted = await db.execute({
          sql: `INSERT INTO room_messages (sender_id, sender_name, sender_role, text)
                VALUES (?, ?, ?, ?)`,
          args: [
            socket.userId,
            socket.data.name,
            socket.data.role,
            parsed.data.text
          ]
        });
        if (inserted.lastInsertRowid === undefined) {
          throw new Error("Chat message did not return an ID");
        }
        const message = {
          id: Number(inserted.lastInsertRowid),
          senderId: socket.userId,
          senderName: socket.data.name,
          senderRole: socket.data.role,
          text: parsed.data.text,
          createdAt: new Date().toISOString()
        };
        io.to("approved_chat").emit("receive_message", message);
        ack?.({ ok: true, message });
      }).catch((error: unknown) => reportSocketError(socket, error, ack));
    });
  });
}
