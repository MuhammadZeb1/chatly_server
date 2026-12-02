import type { Server, Socket } from "socket.io";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { z } from "zod";
import { env } from "../config/env";
import { db } from "../database/db";
import { createMessage, conversationRoom } from "../services/chat";

type AuthenticatedSocket = Socket & { userId: number };
type Ack = (result: { ok: true; message?: unknown } | { ok: false; error: string }) => void;

const joinSchema = z.object({
  conversationId: z.number().int().positive()
});
const sendSchema = z.object({
  conversationId: z.number().int().positive(),
  content: z.string().trim().min(1).max(4000)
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

export function attachSocketHandlers(io: Server): void {
  io.use((socket, next) => {
    try {
      const userId = socketUserId(socket.handshake.auth?.token);
      if (!db.prepare("SELECT 1 FROM users WHERE id = ?").get(userId)) {
        next(new Error("Account no longer exists"));
        return;
      }

      (socket.data as { userId: number }).userId = userId;
      next();
    } catch (error) {
      next(error instanceof Error ? error : new Error("Authentication failed"));
    }
  });

  io.on("connection", (rawSocket) => {
    const socket = rawSocket as AuthenticatedSocket;
    socket.userId = (socket.data as { userId: number }).userId;

    const memberships = db
      .prepare("SELECT conversation_id FROM conversation_members WHERE user_id = ?")
      .all(socket.userId) as Array<{ conversation_id: number }>;
    void socket.join(memberships.map(({ conversation_id }) => conversationRoom(conversation_id)));

    socket.on("conversation:join", (payload: unknown, ack?: Ack) => {
      const parsed = joinSchema.safeParse(payload);
      if (!parsed.success) {
        reportSocketError(socket, new Error("Invalid conversation id"), ack);
        return;
      }

      const membership = db
        .prepare(
          "SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?"
        )
        .get(parsed.data.conversationId, socket.userId);

      if (!membership) {
        reportSocketError(socket, new Error("Conversation not found"), ack);
        return;
      }

      void socket.join(conversationRoom(parsed.data.conversationId));
      ack?.({ ok: true });
    });

    socket.on("message:send", (payload: unknown, ack?: Ack) => {
      const parsed = sendSchema.safeParse(payload);
      if (!parsed.success) {
        reportSocketError(socket, new Error(parsed.error.issues[0]?.message ?? "Invalid message"), ack);
        return;
      }

      try {
        const message = createMessage(
          parsed.data.conversationId,
          socket.userId,
          { type: "text", content: parsed.data.content }
        );
        io.to(conversationRoom(parsed.data.conversationId)).emit("message:new", message);
        ack?.({ ok: true, message });
      } catch (error) {
        reportSocketError(socket, error, ack);
      }
    });
  });
}
