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

export function register(req: Request, res: Response): void {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    throw validationError(parsed.error);
  }

  const { name, email, password } = parsed.data;
  const passwordHash = bcrypt.hashSync(password, 12);

  let userId: number;
  try {
    const result = db
      .prepare("INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)")
      .run(name, email, passwordHash);
    userId = Number(result.lastInsertRowid);
  } catch (error) {
    if (isUniqueEmailError(error)) {
      throw new HttpError(409, "An account with this email already exists");
    }
    throw error;
  }

  const user = db
    .prepare("SELECT id, name, email, created_at FROM users WHERE id = ?")
    .get(userId) as UserRecord;

  res.status(201).json({ token: createAuthToken(userId), user: publicUser(user) });
}

export function login(req: Request, res: Response): void {
  const parsed = credentialsSchema.safeParse(req.body);
  if (!parsed.success) {
    throw validationError(parsed.error);
  }

  const user = db
    .prepare("SELECT id, name, email, password_hash, created_at FROM users WHERE email = ?")
    .get(parsed.data.email) as (UserRecord & { password_hash: string }) | undefined;

  if (!user || !bcrypt.compareSync(parsed.data.password, user.password_hash)) {
    throw new HttpError(401, "Invalid email or password");
  }

  res.json({
    token: createAuthToken(user.id),
    user: publicUser(user)
  });
}

export function currentUser(req: Request, res: Response): void {
  if (!req.userId) {
    throw new HttpError(401, "Authentication required");
  }

  const user = db
    .prepare("SELECT id, name, email, created_at FROM users WHERE id = ?")
    .get(req.userId) as UserRecord | undefined;

  if (!user) {
    throw new HttpError(401, "Account no longer exists");
  }

  res.json({ user: publicUser(user) });
}
