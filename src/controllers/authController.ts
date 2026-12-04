import bcrypt from "bcryptjs";
import type { Request, Response } from "express";
import type { Server } from "socket.io";
import { z } from "zod";
import { db } from "../database/db";
import { HttpError } from "../errors";
import { createAuthToken } from "../middleware/auth";
import { normalizePhone } from "../utils/phone";

const phoneNumberSchema = z.string()
  .trim()
  .min(8)
  .max(30)
  .transform((phoneNumber, context) => {
    const normalized = normalizePhone(phoneNumber);
    if (!normalized) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Enter a valid phone number with 8 to 15 digits"
      });
      return z.NEVER;
    }
    return normalized;
  });
const passwordSchema = z.string().min(8).max(72).refine(
  (password) => Buffer.byteLength(password, "utf8") <= 72,
  "Password must be at most 72 bytes"
);
const credentialsSchema = z.object({
  phoneNumber: phoneNumberSchema,
  password: passwordSchema
});
const registerSchema = credentialsSchema.extend({
  name: z.string().trim().min(1).max(60)
});

type UserRecord = {
  id: number;
  name: string;
  phone_number: string | null;
  email: string | null;
  created_at: string;
  last_login_at: string;
  role: "user" | "admin";
  status: "pending" | "approved" | "rejected";
};

function publicUser(user: UserRecord) {
  return {
    id: user.id,
    name: user.name,
    phoneNumber: user.phone_number,
    email: user.email,
    role: user.role,
    status: user.status,
    createdAt: user.created_at,
    lastLoginAt: user.last_login_at
  };
}

function validationError(error: z.ZodError): HttpError {
  return new HttpError(400, error.issues[0]?.message ?? "Invalid request");
}

function isUniquePhoneNumberError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message.includes("users.phone_number")
  );
}

export async function register(req: Request, res: Response): Promise<void> {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    throw validationError(parsed.error);
  }

  const { name, phoneNumber, password } = parsed.data;
  const passwordHash = bcrypt.hashSync(password, 12);

  let userId: number;
  try {
    const result = await db.execute({
      sql: `INSERT INTO users
              (name, phone_number, password_hash, role, status, last_login_at)
            VALUES (?, ?, ?, 'user', 'pending', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
      args: [name, phoneNumber, passwordHash]
    });
    if (result.lastInsertRowid === undefined) {
      throw new Error("User registration did not return an ID");
    }
    userId = Number(result.lastInsertRowid);
  } catch (error) {
    if (isUniquePhoneNumberError(error)) {
      throw new HttpError(409, "An account with this phone number already exists");
    }
    throw error;
  }

  const selected = await db.execute({
    sql: `SELECT id, name, phone_number, email, created_at, last_login_at, role, status
          FROM users WHERE id = ?`,
    args: [userId]
  });
  const row = selected.rows[0];
  if (!row) {
    throw new Error("Registered user could not be loaded");
  }
  const user: UserRecord = {
    id: Number(row.id),
    name: String(row.name),
    phone_number:
      row.phone_number === null ? null : String(row.phone_number),
    email: row.email === null ? null : String(row.email),
    created_at: String(row.created_at),
    last_login_at: String(row.last_login_at),
    role: String(row.role) as UserRecord["role"],
    status: String(row.status) as UserRecord["status"]
  };

  if (user.status === "pending") {
    const io = req.app.get("io") as Server | undefined;
    io?.to("admins").emit("new_pending_user", publicUser(user));
  }
  res.status(201).json({ token: createAuthToken(userId), user: publicUser(user) });
}

export async function login(req: Request, res: Response): Promise<void> {
  const parsed = credentialsSchema.safeParse(req.body);
  if (!parsed.success) {
    throw validationError(parsed.error);
  }

  const result = await db.execute({
    sql: `SELECT id, name, phone_number, email, password_hash, created_at,
                 last_login_at, role, status
          FROM users WHERE phone_number = ?`,
    args: [parsed.data.phoneNumber]
  });
  const foundRow = result.rows[0];
  const user = foundRow
    ? {
        id: Number(foundRow.id),
        name: String(foundRow.name),
        phone_number:
          foundRow.phone_number === null ? null : String(foundRow.phone_number),
        email: foundRow.email === null ? null : String(foundRow.email),
        password_hash: String(foundRow.password_hash),
        created_at: String(foundRow.created_at),
        last_login_at: String(foundRow.last_login_at),
        role: String(foundRow.role) as UserRecord["role"],
        status: String(foundRow.status) as UserRecord["status"]
      }
    : undefined;

  if (!user || !bcrypt.compareSync(parsed.data.password, user.password_hash)) {
    throw new HttpError(401, "Invalid phone number or password");
  }

  await db.execute({
    sql: "UPDATE users SET last_login_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
    args: [user.id]
  });
  const latest = await db.execute({
    sql: `SELECT id, name, phone_number, email, created_at, last_login_at, role, status
          FROM users WHERE id = ?`,
    args: [user.id]
  });
  const row = latest.rows[0];
  if (!row) {
    throw new HttpError(401, "Account no longer exists");
  }

  const authenticatedUser: UserRecord = {
    id: Number(row.id),
    name: String(row.name),
    phone_number: row.phone_number === null ? null : String(row.phone_number),
    email: row.email === null ? null : String(row.email),
    created_at: String(row.created_at),
    last_login_at: String(row.last_login_at),
    role: String(row.role) as UserRecord["role"],
    status: String(row.status) as UserRecord["status"]
  };
  if (authenticatedUser.status === "pending") {
    const io = req.app.get("io") as Server | undefined;
    io?.to("admins").emit("new_pending_user", publicUser(authenticatedUser));
  }

  res.json({
    token: createAuthToken(authenticatedUser.id),
    user: publicUser(authenticatedUser)
  });
}

export async function currentUser(req: Request, res: Response): Promise<void> {
  if (!req.userId) {
    throw new HttpError(401, "Authentication required");
  }

  const result = await db.execute({
    sql: `SELECT id, name, phone_number, email, created_at, last_login_at, role, status
          FROM users WHERE id = ?`,
    args: [req.userId]
  });
  const row = result.rows[0];
  const user: UserRecord | undefined = row
    ? {
        id: Number(row.id),
        name: String(row.name),
        phone_number:
          row.phone_number === null ? null : String(row.phone_number),
        email: row.email === null ? null : String(row.email),
        created_at: String(row.created_at),
        last_login_at: String(row.last_login_at),
        role: String(row.role) as UserRecord["role"],
        status: String(row.status) as UserRecord["status"]
      }
    : undefined;

  if (!user) {
    throw new HttpError(401, "Account no longer exists");
  }

  res.json({ user: publicUser(user) });
}
