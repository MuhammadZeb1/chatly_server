import bcrypt from "bcryptjs";
import type { Request, Response } from "express";
import { z } from "zod";
import { db } from "../database/db";
import { HttpError } from "../errors";
import { createAuthToken } from "../middleware/auth";

const credentialsSchema = z.object({
  email: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
  password: z.string().min(8).max(72).refine(
    (password) => Buffer.byteLength(password, "utf8") <= 72,
    "Password must be at most 72 bytes"
  )
});

const registerSchema = credentialsSchema.extend({
  name: z.string().trim().min(1).max(60)
});

type UserRecord = {
  id: number;
  name: string;
  email: string;
  created_at: string;
};

function publicUser(user: UserRecord): Omit<UserRecord, "created_at"> & { createdAt: string } {
  const { created_at, ...publicFields } = user;
  return { ...publicFields, createdAt: created_at };
}

function validationError(error: z.ZodError): HttpError {
  return new HttpError(400, error.issues[0]?.message ?? "Invalid request");
}

function isUniqueEmailError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message.includes("UNIQUE constraint failed: users.email")
  );
}

export async function register(req: Request, res: Response): Promise<void> {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    throw validationError(parsed.error);
  }

  const { name, email, password } = parsed.data;
  const passwordHash = bcrypt.hashSync(password, 12);

  let userId: number;
  try {
    const result = await db.execute({
      sql: "INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)",
      args: [name, email, passwordHash]
    });
    if (result.lastInsertRowid === undefined) {
      throw new Error("User registration did not return an ID");
    }
    userId = Number(result.lastInsertRowid);
  } catch (error) {
    if (isUniqueEmailError(error)) {
      throw new HttpError(409, "An account with this email already exists");
    }
    throw error;
  }

  const selected = await db.execute({
    sql: "SELECT id, name, email, created_at FROM users WHERE id = ?",
    args: [userId]
  });
  const row = selected.rows[0];
  if (!row) {
    throw new Error("Registered user could not be loaded");
  }
  const user: UserRecord = {
    id: Number(row.id),
    name: String(row.name),
    email: String(row.email),
    created_at: String(row.created_at)
  };

  res.status(201).json({ token: createAuthToken(userId), user: publicUser(user) });
}

export async function login(req: Request, res: Response): Promise<void> {
  const parsed = credentialsSchema.safeParse(req.body);
  if (!parsed.success) {
    throw validationError(parsed.error);
  }

  const result = await db.execute({
    sql: "SELECT id, name, email, password_hash, created_at FROM users WHERE email = ?",
    args: [parsed.data.email]
  });
  const row = result.rows[0];
  const user = row
    ? {
        id: Number(row.id),
        name: String(row.name),
        email: String(row.email),
        password_hash: String(row.password_hash),
        created_at: String(row.created_at)
      }
    : undefined;

  if (!user || !bcrypt.compareSync(parsed.data.password, user.password_hash)) {
    throw new HttpError(401, "Invalid email or password");
  }

  res.json({
    token: createAuthToken(user.id),
    user: publicUser(user)
  });
}

export async function currentUser(req: Request, res: Response): Promise<void> {
  if (!req.userId) {
    throw new HttpError(401, "Authentication required");
  }

  const result = await db.execute({
    sql: "SELECT id, name, email, created_at FROM users WHERE id = ?",
    args: [req.userId]
  });
  const row = result.rows[0];
  const user: UserRecord | undefined = row
    ? {
        id: Number(row.id),
        name: String(row.name),
        email: String(row.email),
        created_at: String(row.created_at)
      }
    : undefined;

  if (!user) {
    throw new HttpError(401, "Account no longer exists");
  }

  res.json({ user: publicUser(user) });
}
