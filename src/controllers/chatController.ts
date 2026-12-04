import { randomUUID } from "node:crypto";
import multer from "multer";
import type { Request, Response } from "express";
import type { RequestHandler } from "express";
import type { Server } from "socket.io";
import { z } from "zod";
import { db } from "../database/db";
import { HttpError } from "../errors";
import { normalizePhone } from "../utils/phone";
import {
  assertConversationMember,
  conversationRoom,
  createMessage,
  getMediaRecord,
  deleteMedia,
  saveMedia,
  type ChatMessage,
  type MessageType
} from "../services/chat";

type ConversationRecord = {
  id: number;
  createdAt: string;
  unreadCount: number;
  lastReadMessageId: number | null;
  partner: { id: number; name: string; phoneNumber: string | null };
  lastMessage: null | {
    id: number;
    content: string;
    createdAt: string;
    senderId: number;
  };
};

const userIdSchema = z.coerce.number().int().positive();
const messageSchema = z.object({
  type: z.literal("text"),
  content: z.string().trim().min(1).max(4000)
}).or(z.object({
  content: z.string().trim().min(1).max(4000)
}).transform(({ content }) => ({ type: "text" as const, content }))).or(
  z.object({
    type: z.literal("location"),
    latitude: z.number().finite().min(-90).max(90),
    longitude: z.number().finite().min(-180).max(180)
  })
);
const conversationSchema = z.object({
  userId: userIdSchema
});
const conversationReadSchema = z.object({
  upToMessageId: z.number().int().positive()
});
const messageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z.preprocess(
    (value) => (value === undefined ? undefined : Number(value)),
    z.number().int().positive().optional()
  )
});
const contactMatchSchema = z.object({
  phoneNumbers: z.array(
    z.string().trim().min(6).max(20).regex(/^\+?\d+$/)
  ).max(500)
});
const mediaKindSchema = z.enum(["image", "voice"]);
const contactMatchWindowMs = 60_000;
const contactMatchRequestLimit = 10;
const contactMatchRateLimits = new Map<
  number,
  { windowStartedAt: number; requestCount: number }
>();
const readReceiptWindowMs = 60_000;
const readReceiptRequestLimit = 120;
const readReceiptRateLimits = new Map<
  number,
  { windowStartedAt: number; requestCount: number }
>();
const mediaUploadParser = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 }
});

export const mediaUpload: RequestHandler = (req, res, next) => {
  mediaUploadParser.single("file")(req, res, (error: unknown) => {
    if (!error) {
      next();
      return;
    }

    if (error instanceof multer.MulterError) {
      next(
        new HttpError(
          error.code === "LIMIT_FILE_SIZE" ? 413 : 400,
          error.code === "LIMIT_FILE_SIZE"
            ? "Media files must be 15 MB or smaller"
            : "Invalid media upload"
        )
      );
      return;
    }

    next(error);
  });
};

function authenticatedUserId(req: Request): number {
  if (!req.userId) {
    throw new HttpError(401, "Authentication required");
  }
  return req.userId;
}

async function conversationById(
  conversationId: number,
  userId: number
): Promise<ConversationRecord> {
  const result = await db.execute({
    sql: `SELECT c.id, c.created_at AS createdAt,
                 mine.last_read_message_id AS lastReadMessageId,
                 partner.id AS partnerId, partner.name AS partnerName,
                 partner.phone_number AS partnerPhoneNumber,
                 (SELECT COUNT(*) FROM messages unread
                  WHERE unread.conversation_id = c.id
                    AND unread.sender_id <> mine.user_id
                    AND unread.id > COALESCE(mine.last_read_message_id, 0)
                 ) AS unreadCount,
                 (SELECT m.id FROM messages m
                  WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS lastId,
                 (SELECT m.content FROM messages m
                  WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS lastContent,
                 (SELECT m.created_at FROM messages m
                  WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS lastCreatedAt,
                 (SELECT m.sender_id FROM messages m
                  WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS lastSenderId
          FROM conversations c
          JOIN conversation_members mine
            ON mine.conversation_id = c.id AND mine.user_id = ?
          JOIN conversation_members theirs
            ON theirs.conversation_id = c.id AND theirs.user_id <> mine.user_id
          JOIN users partner ON partner.id = theirs.user_id
          WHERE c.id = ?`,
    args: [userId, conversationId]
  });
  const row = result.rows[0];
  if (!row) {
    throw new HttpError(404, "Conversation not found");
  }

  const lastId = row.lastId === null ? null : Number(row.lastId);
  return {
    id: Number(row.id),
    createdAt: String(row.createdAt),
    unreadCount: Number(row.unreadCount),
    lastReadMessageId:
      row.lastReadMessageId === null ? null : Number(row.lastReadMessageId),
    partner: {
      id: Number(row.partnerId),
      name: String(row.partnerName),
      phoneNumber:
        row.partnerPhoneNumber === null
          ? null
          : String(row.partnerPhoneNumber)
    },
    lastMessage: lastId === null
      ? null
      : {
          id: lastId,
          content: String(row.lastContent),
          createdAt: String(row.lastCreatedAt),
          senderId: Number(row.lastSenderId)
        }
  };
}

export async function listUsers(req: Request, res: Response): Promise<void> {
  const userId = authenticatedUserId(req);
  const searchParsed = z.string().trim().max(100).safeParse(req.query.search ?? "");
  if (!searchParsed.success) {
    throw new HttpError(400, "Search query must be at most 100 characters");
  }

  const searchTerm = searchParsed.data;
  const exactPhoneNumber = normalizePhone(searchTerm);
  if (searchTerm.length < 3 && !exactPhoneNumber) {
    res.json({ users: [] });
    return;
  }

  const conditions: string[] = [];
  const args: (string | number)[] = [userId];
  if (searchTerm.length >= 3) {
    conditions.push("name LIKE ? COLLATE NOCASE", "phone_number LIKE ?");
    args.push(
      `%${searchTerm}%`,
      `%${searchTerm.replace(/[\s().-]/g, "")}%`
    );
  }
  if (exactPhoneNumber) {
    conditions.push("phone_number = ?");
    args.push(exactPhoneNumber);
  }
  const result = await db.execute({
    sql: `SELECT id, name, phone_number FROM users
          WHERE id <> ?
            AND (role = 'admin' OR status = 'approved')
            AND (${conditions.join(" OR ")})
          ORDER BY name COLLATE NOCASE LIMIT 50`,
    args
  });

  res.json({
    users: result.rows.map((row) => ({
      id: Number(row.id),
      name: String(row.name),
      phoneNumber:
        row.phone_number === null ? null : String(row.phone_number)
    }))
  });
}

function enforceContactMatchRateLimit(userId: number): void {
  const now = Date.now();
  if (contactMatchRateLimits.size > 1000) {
    for (const [id, limit] of contactMatchRateLimits) {
      if (now - limit.windowStartedAt >= contactMatchWindowMs) {
        contactMatchRateLimits.delete(id);
      }
    }
  }

  const current = contactMatchRateLimits.get(userId);
  if (!current || now - current.windowStartedAt >= contactMatchWindowMs) {
    contactMatchRateLimits.set(userId, {
      windowStartedAt: now,
      requestCount: 1
    });
    return;
  }
  if (current.requestCount >= contactMatchRequestLimit) {
    throw new HttpError(429, "Too many contact matches. Try again in a minute.");
  }
  current.requestCount += 1;
}

export async function matchContacts(req: Request, res: Response): Promise<void> {
  const userId = authenticatedUserId(req);
  enforceContactMatchRateLimit(userId);

  const parsed = contactMatchSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid contacts");
  }

  const phoneNumbers = [...new Set(parsed.data.phoneNumbers)];
  if (phoneNumbers.length === 0) {
    res.json({ users: [] });
    return;
  }

  const placeholders = phoneNumbers.map(() => "?").join(", ");
  const result = await db.execute({
    sql: `SELECT id, name, phone_number FROM users
          WHERE phone_number IN (${placeholders})
            AND id <> ?
            AND (role = 'admin' OR status = 'approved')
          ORDER BY name COLLATE NOCASE`,
    args: [...phoneNumbers, userId]
  });

  res.json({
    users: result.rows.map((row) => ({
      id: Number(row.id),
      name: String(row.name),
      phoneNumber:
        row.phone_number === null ? null : String(row.phone_number)
    }))
  });
}

export async function listConversations(
  req: Request,
  res: Response
): Promise<void> {
  const userId = authenticatedUserId(req);
  const result = await db.execute({
    sql: `SELECT c.id, c.created_at AS createdAt,
                 mine.last_read_message_id AS lastReadMessageId,
                 partner.id AS partnerId, partner.name AS partnerName,
                 partner.phone_number AS partnerPhoneNumber,
                 (SELECT COUNT(*) FROM messages unread
                  WHERE unread.conversation_id = c.id
                    AND unread.sender_id <> mine.user_id
                    AND unread.id > COALESCE(mine.last_read_message_id, 0)
                 ) AS unreadCount,
                 (SELECT m.id FROM messages m
                  WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS lastId,
                 (SELECT m.content FROM messages m
                  WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS lastContent,
                 (SELECT m.created_at FROM messages m
                  WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS lastCreatedAt,
                 (SELECT m.sender_id FROM messages m
                  WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS lastSenderId
          FROM conversations c
          JOIN conversation_members mine
            ON mine.conversation_id = c.id AND mine.user_id = ?
          JOIN conversation_members theirs
            ON theirs.conversation_id = c.id AND theirs.user_id <> mine.user_id
          JOIN users partner ON partner.id = theirs.user_id
          ORDER BY COALESCE(
            (SELECT MAX(m.id) FROM messages m WHERE m.conversation_id = c.id), c.id
          ) DESC`,
    args: [userId]
  });
  const conversations = result.rows.map((row) => ({
    id: Number(row.id),
    createdAt: String(row.createdAt),
    unreadCount: Number(row.unreadCount),
    lastReadMessageId:
      row.lastReadMessageId === null ? null : Number(row.lastReadMessageId),
    partnerId: Number(row.partnerId),
    partnerName: String(row.partnerName),
    partnerPhoneNumber:
      row.partnerPhoneNumber === null
        ? null
        : String(row.partnerPhoneNumber),
    lastId: row.lastId === null ? null : Number(row.lastId),
    lastContent: row.lastContent === null ? null : String(row.lastContent),
    lastCreatedAt: row.lastCreatedAt === null ? null : String(row.lastCreatedAt),
    lastSenderId: row.lastSenderId === null ? null : Number(row.lastSenderId)
  }));

  res.json({
    conversations: conversations.map((record) => ({
      id: record.id,
      createdAt: record.createdAt,
      unreadCount: record.unreadCount,
      lastReadMessageId: record.lastReadMessageId,
      partner: {
        id: record.partnerId,
        name: record.partnerName,
        phoneNumber: record.partnerPhoneNumber
      },
      lastMessage:
        record.lastId === null
          ? null
          : {
              id: record.lastId,
              content: record.lastContent as string,
              createdAt: record.lastCreatedAt as string,
              senderId: record.lastSenderId as number
            }
    }))
  });
}

function enforceReadReceiptRateLimit(userId: number): void {
  const now = Date.now();
  if (readReceiptRateLimits.size > 1000) {
    for (const [id, limit] of readReceiptRateLimits) {
      if (now - limit.windowStartedAt >= readReceiptWindowMs) {
        readReceiptRateLimits.delete(id);
      }
    }
  }

  const current = readReceiptRateLimits.get(userId);
  if (!current || now - current.windowStartedAt >= readReceiptWindowMs) {
    readReceiptRateLimits.set(userId, {
      windowStartedAt: now,
      requestCount: 1
    });
    return;
  }
  if (current.requestCount >= readReceiptRequestLimit) {
    throw new HttpError(429, "Too many read receipts. Try again in a minute.");
  }
  current.requestCount += 1;
}

export async function markConversationRead(
  req: Request,
  res: Response
): Promise<void> {
  const userId = authenticatedUserId(req);
  const parsedId = userIdSchema.safeParse(req.params.conversationId);
  const parsedBody = conversationReadSchema.safeParse(req.body);
  if (!parsedId.success || !parsedBody.success) {
    throw new HttpError(
      400,
      parsedBody.success
        ? "Invalid conversation id"
        : (parsedBody.error.issues[0]?.message ?? "Invalid read position")
    );
  }

  const conversationId = parsedId.data;
  const { upToMessageId } = parsedBody.data;
  await assertConversationMember(conversationId, userId);
  enforceReadReceiptRateLimit(userId);

  const message = await db.execute({
    sql: "SELECT 1 FROM messages WHERE id = ? AND conversation_id = ?",
    args: [upToMessageId, conversationId]
  });
  if (message.rows.length === 0) {
    throw new HttpError(404, "Message not found in conversation");
  }

  await db.execute({
    sql: `UPDATE conversation_members
          SET last_read_message_id =
            MAX(COALESCE(last_read_message_id, 0), ?)
          WHERE conversation_id = ? AND user_id = ?`,
    args: [upToMessageId, conversationId, userId]
  });

  const result = await db.execute({
    sql: `SELECT mine.last_read_message_id AS lastReadMessageId,
                 (SELECT COUNT(*) FROM messages unread
                  WHERE unread.conversation_id = mine.conversation_id
                    AND unread.sender_id <> mine.user_id
                    AND unread.id > COALESCE(mine.last_read_message_id, 0)
                 ) AS unreadCount
          FROM conversation_members mine
          WHERE mine.conversation_id = ? AND mine.user_id = ?`,
    args: [conversationId, userId]
  });
  const row = result.rows[0];
  if (!row) {
    throw new HttpError(404, "Conversation not found");
  }
  res.json({
    conversationId,
    lastReadMessageId:
      row.lastReadMessageId === null ? null : Number(row.lastReadMessageId),
    unreadCount: Number(row.unreadCount)
  });
}

export async function createConversation(
  req: Request,
  res: Response
): Promise<void> {
  const userId = authenticatedUserId(req);
  const parsed = conversationSchema.safeParse(req.body);
  if (!parsed.success) {
    throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid request");
  }

  const partnerId = parsed.data.userId;
  if (partnerId === userId) {
    throw new HttpError(400, "You cannot start a conversation with yourself");
  }
  const partner = await db.execute({
    sql: "SELECT 1 FROM users WHERE id = ? AND (role = 'admin' OR status = 'approved')",
    args: [partnerId]
  });
  if (partner.rows.length === 0) {
    throw new HttpError(404, "User not found");
  }

  const directKey = [userId, partnerId].sort((a, b) => a - b).join(":");
  const existing = await db.execute({
    sql: "SELECT id FROM conversations WHERE direct_key = ?",
    args: [directKey]
  });
  let conversationId = existing.rows[0] ? Number(existing.rows[0].id) : undefined;

  if (!conversationId) {
    const transaction = await db.transaction("write");
    try {
      const inserted = await transaction.execute({
        sql: "INSERT INTO conversations (direct_key) VALUES (?)",
        args: [directKey]
      });
      if (inserted.lastInsertRowid === undefined) {
        throw new Error("Conversation insert did not return an ID");
      }
      conversationId = Number(inserted.lastInsertRowid);
      await transaction.execute({
        sql: "INSERT INTO conversation_members (conversation_id, user_id) VALUES (?, ?)",
        args: [conversationId, userId]
      });
      await transaction.execute({
        sql: "INSERT INTO conversation_members (conversation_id, user_id) VALUES (?, ?)",
        args: [conversationId, partnerId]
      });
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  }

  res.status(201).json({
    conversation: await conversationById(conversationId, userId)
  });
}

export async function listMessages(req: Request, res: Response): Promise<void> {
  const userId = authenticatedUserId(req);
  const parsedId = userIdSchema.safeParse(req.params.conversationId);
  const query = messageQuerySchema.safeParse(req.query);
  if (!parsedId.success || !query.success) {
    throw new HttpError(400, "Invalid conversation id or message pagination");
  }

  const conversationId = parsedId.data;
  await assertConversationMember(conversationId, userId);
  const { limit, before } = query.data;
  const selectMessages = `SELECT m.id, m.conversation_id AS conversationId,
                                 m.sender_id AS senderId, u.name AS senderName,
                                 m.content, m.created_at AS createdAt,
                                 m.message_type AS type, m.media_key AS mediaKey,
                                 m.mime_type AS mimeType, m.latitude, m.longitude
                          FROM messages m JOIN users u ON u.id = m.sender_id
                          WHERE m.conversation_id = ?`;
  const result = await db.execute({
    sql: before
      ? `${selectMessages} AND m.id < ? ORDER BY m.id DESC LIMIT ?`
      : `${selectMessages} ORDER BY m.id DESC LIMIT ?`,
    args: before
      ? [conversationId, before, limit]
      : [conversationId, limit]
  });

  const messages = result.rows.reverse().map((row) => {
    const mediaKey = row.mediaKey === null ? null : String(row.mediaKey);
    const mimeType = row.mimeType === null ? null : String(row.mimeType);
    const latitude = row.latitude === null ? null : Number(row.latitude);
    const longitude = row.longitude === null ? null : Number(row.longitude);
    return {
      id: Number(row.id),
      conversationId: Number(row.conversationId),
      senderId: Number(row.senderId),
      senderName: String(row.senderName),
      content: String(row.content),
      createdAt: String(row.createdAt),
      type: String(row.type) as MessageType,
      ...(mediaKey ? { mediaUrl: `/api/media/${mediaKey}` } : {}),
      ...(mimeType ? { mimeType } : {}),
      ...(latitude !== null ? { latitude } : {}),
      ...(longitude !== null ? { longitude } : {})
    };
  });
  res.json({ messages });
}

export async function sendMessage(req: Request, res: Response): Promise<void> {
  const userId = authenticatedUserId(req);
  const parsedId = userIdSchema.safeParse(req.params.conversationId);
  const parsedMessage = messageSchema.safeParse(req.body);
  if (!parsedId.success || !parsedMessage.success) {
    throw new HttpError(
      400,
      parsedMessage.success
        ? "Invalid conversation id"
        : (parsedMessage.error.issues[0]?.message ?? "Invalid message")
    );
  }

  const input =
    parsedMessage.data.type === "location"
        ? parsedMessage.data
        : { type: "text" as const, content: parsedMessage.data.content };
  const message = await createMessage(parsedId.data, userId, input);
  const io = req.app.get("io") as Server | undefined;
  io?.to(conversationRoom(parsedId.data)).emit("message:new", message);
  res.status(201).json({ message });
}

function mediaSignatureMatches(
  buffer: Buffer,
  kind: "image" | "voice",
  mimeType: string
): boolean {
  if (kind === "image") {
    if (mimeType === "image/jpeg") {
        return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    }
    if (mimeType === "image/png") {
        return buffer.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
    }
    if (mimeType === "image/webp") {
        return (
          buffer.toString("ascii", 0, 4) === "RIFF" &&
          buffer.toString("ascii", 8, 12) === "WEBP"
        );
    }
    return false;
  }

  if (mimeType === "audio/mp4" || mimeType === "audio/m4a") {
    return buffer.toString("ascii", 4, 8) === "ftyp";
  }
  if (mimeType === "audio/mpeg") {
    return (
        buffer.toString("ascii", 0, 3) === "ID3" ||
        (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)
    );
  }
  if (mimeType === "audio/aac") {
    return buffer[0] === 0xff && (buffer[1] & 0xf6) === 0xf0;
  }
  if (mimeType === "audio/wav") {
    return (
        buffer.toString("ascii", 0, 4) === "RIFF" &&
        buffer.toString("ascii", 8, 12) === "WAVE"
    );
  }
  if (mimeType === "audio/webm") {
    return buffer.subarray(0, 4).equals(Buffer.from("1a45dfa3", "hex"));
  }
  return false;
}

export async function sendMediaMessage(
  req: Request,
  res: Response
): Promise<void> {
  const userId = authenticatedUserId(req);
  const parsedId = userIdSchema.safeParse(req.params.conversationId);
  const parsedKind = mediaKindSchema.safeParse(req.body.type);
  if (!parsedId.success || !parsedKind.success) {
    throw new HttpError(400, "Invalid conversation id or media type");
  }
  if (!req.file) {
    throw new HttpError(400, "Choose an image or voice recording to send");
  }

  const conversationId = parsedId.data;
  const { buffer, mimetype, size } = req.file;
  const kind = parsedKind.data;
  await assertConversationMember(conversationId, userId);

  const allowedMimeTypes =
    kind === "image"
        ? ["image/jpeg", "image/png", "image/webp"]
        : ["audio/mp4", "audio/m4a", "audio/mpeg", "audio/aac", "audio/wav", "audio/webm"];
  if (!allowedMimeTypes.includes(mimetype) || !mediaSignatureMatches(buffer, kind, mimetype)) {
    throw new HttpError(415, "This file format is not supported");
  }
  if (kind === "image" && size > 10 * 1024 * 1024) {
    throw new HttpError(413, "Images must be 10 MB or smaller");
  }

  const mediaKey = randomUUID();
  await saveMedia(mediaKey, conversationId, mimetype, buffer);

  let message: ChatMessage;
  try {
    message = await createMessage(conversationId, userId, {
        type: kind,
        mediaKey,
        mimeType: mimetype
    });
  } catch (error) {
    try {
      await deleteMedia(mediaKey);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Media message failed and its uploaded record could not be removed"
      );
    }
    throw error;
  }

  const io = req.app.get("io") as Server | undefined;
  io?.to(conversationRoom(conversationId)).emit("message:new", message);
  res.status(201).json({ message });
}

export async function readMedia(req: Request, res: Response): Promise<void> {
  const userId = authenticatedUserId(req);
  const parsedMediaKey = z.string().uuid().safeParse(req.params.mediaKey);
  if (!parsedMediaKey.success) {
    throw new HttpError(404, "Media not found");
  }

  const media = await getMediaRecord(parsedMediaKey.data);
  if (!media) {
    throw new HttpError(404, "Media not found");
  }
  await assertConversationMember(media.conversationId, userId);

  res
    .type(media.mimeType)
    .set("Cache-Control", "private, max-age=3600")
    .set("X-Content-Type-Options", "nosniff")
    .send(Buffer.from(media.content));
}
