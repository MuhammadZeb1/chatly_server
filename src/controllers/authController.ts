import bcrypt from "bcryptjs";
import type { Request, Response } from "express";
import { z } from "zod";
import { db } from "../database/db";
import { HttpError } from "../errors";
import { createAuthToken } from "../middleware/auth";

const phoneNumberSchema = z.string()
  .trim()
  .min(8)
  .max(30)
  .transform((phoneNumber) => phoneNumber.replace(/[\s().-]/g, ""))
  .refine(
    (phoneNumber) => /^\+?\d{8,15}$/.test(phoneNumber),
    "Enter a valid phone number with 8 to 15 digits"
  );
const emailSchema = z.string()
  .trim()
  .email()
  .max(254)
  .transform((email) => email.toLowerCase());
const passwordSchema = z.string().min(8).max(72).refine(
  (password) => Buffer.byteLength(password, "utf8") <= 72,
  "Password must be at most 72 bytes"
);
const credentialFieldsSchema = z.object({
  phoneNumber: phoneNumberSchema.optional(),
  email: emailSchema.optional(),
  password: passwordSchema
});
const credentialsSchema = credentialFieldsSchema.refine(
  (credentials) => Boolean(credentials.phoneNumber || credentials.email),
  { message: "Enter a phone number", path: ["phoneNumber"] }
);

const registerSchema = credentialFieldsSchema.extend({
  name: z.string().trim().min(1).max(60),
  phoneNumber: phoneNumberSchema
});

type UserRecord = {
  id: number;
  name: string;
  email: string | null;
  phone_number: string | null;
  created_at: string;
};

function publicUser(user: UserRecord) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phoneNumber: user.phone_number,
    createdAt: user.created_at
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
      sql: "INSERT INTO users (name, phone_number, password_hash) VALUES (?, ?, ?)",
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
    sql: "SELECT id, name, email, phone_number, created_at FROM users WHERE id = ?",
    args: [userId]
  });
  const row = selected.rows[0];
  if (!row) {
    throw new Error("Registered user could not be loaded");
  }
  const user: UserRecord = {
    id: Number(row.id),
    name: String(row.name),
    email: row.email === null ? null : String(row.email),
    phone_number:
      row.phone_number === null ? null : String(row.phone_number),
    created_at: String(row.created_at)
  };

  res.status(201).json({ token: createAuthToken(userId), user: publicUser(user) });
}

export async function login(req: Request, res: Response): Promise<void> {
  const parsed = credentialsSchema.safeParse(req.body);
  if (!parsed.success) {
    throw validationError(parsed.error);
  }

  const isPhoneLogin = Boolean(parsed.data.phoneNumber);
  const identifier = parsed.data.phoneNumber ?? parsed.data.email;
  if (!identifier) {
    throw new HttpError(400, "Enter a phone number");
  }
  const result = await db.execute({
    sql: `SELECT id, name, email, phone_number, password_hash, created_at
          FROM users WHERE ${isPhoneLogin ? "phone_number" : "email"} = ?`,
    args: [identifier]
  });
  const row = result.rows[0];
  const user = row
    ? {
        id: Number(row.id),
        name: String(row.name),
        email: row.email === null ? null : String(row.email),
        phone_number:
          row.phone_number === null ? null : String(row.phone_number),
        password_hash: String(row.password_hash),
        created_at: String(row.created_at)
      }
    : undefined;

  if (!user || !bcrypt.compareSync(parsed.data.password, user.password_hash)) {
    throw new HttpError(
      401,
      isPhoneLogin ? "Invalid phone number or password" : "Invalid email or password"
    );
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
    sql: "SELECT id, name, email, phone_number, created_at FROM users WHERE id = ?",
    args: [req.userId]
  });
  const row = result.rows[0];
  const user: UserRecord | undefined = row
    ? {
        id: Number(row.id),
        name: String(row.name),
        email: row.email === null ? null : String(row.email),
        phone_number:
          row.phone_number === null ? null : String(row.phone_number),
        created_at: String(row.created_at)
      }
    : undefined;

  if (!user) {
    throw new HttpError(401, "Account no longer exists");
  }

  res.json({ user: publicUser(user) });
}
