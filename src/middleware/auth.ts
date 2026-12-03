import type { NextFunction, Request, Response } from "express";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { env } from "../config/env";
import { db } from "../database/db";
import { HttpError } from "../errors";

declare global {
  namespace Express {
    interface Request {
      userId?: number;
      userRole?: "user" | "admin";
      userStatus?: "pending" | "approved" | "rejected";
    }
  }
}

export function createAuthToken(userId: number): string {
  return jwt.sign({ sub: String(userId) }, env.jwtSecret, { expiresIn: "7d" });
}

export async function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  const authorization = req.header("authorization");
  const token = authorization?.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : undefined;

  if (!token) {
    next(new HttpError(401, "Authentication required"));
    return;
  }

  let payload: string | JwtPayload;
  try {
    payload = jwt.verify(token, env.jwtSecret);
  } catch {
    next(new HttpError(401, "Invalid or expired authentication token"));
    return;
  }
  if (
    typeof payload === "string" ||
    typeof payload.sub !== "string" ||
    !/^[1-9]\d*$/.test(payload.sub)
  ) {
    next(new HttpError(401, "Invalid authentication token"));
    return;
  }

  const userId = Number(payload.sub);
  try {
    const result = await db.execute({
      sql: "SELECT role, status FROM users WHERE id = ?",
      args: [userId]
    });
    const user = result.rows[0];
    if (!user) {
      next(new HttpError(401, "Account no longer exists"));
      return;
    }
    req.userId = userId;
    req.userRole = String(user.role) as "user" | "admin";
    req.userStatus = String(user.status) as "pending" | "approved" | "rejected";
    next();
  } catch (error) {
    next(error);
  }
}

export function requireAdmin(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  if (req.userRole !== "admin") {
    next(new HttpError(403, "Admin access required"));
    return;
  }
  next();
}

export function requireChatAccess(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  if (req.userRole !== "admin" && req.userStatus !== "approved") {
    next(new HttpError(403, "Your account is waiting for admin approval"));
    return;
  }
  next();
}
