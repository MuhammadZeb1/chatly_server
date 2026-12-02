import type { NextFunction, Request, Response } from "express";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { env } from "../config/env";
import { HttpError } from "../errors";

declare global {
  namespace Express {
    interface Request {
      userId?: number;
    }
  }
}

export function createAuthToken(userId: number): string {
  return jwt.sign({ sub: String(userId) }, env.jwtSecret, { expiresIn: "7d" });
}

export function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  const authorization = req.header("authorization");
  const token = authorization?.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : undefined;

  if (!token) {
    next(new HttpError(401, "Authentication required"));
    return;
  }

  try {
    const payload = jwt.verify(token, env.jwtSecret);
    if (
      typeof payload === "string" ||
      typeof (payload as JwtPayload).sub !== "string" ||
      !/^[1-9]\d*$/.test((payload as JwtPayload).sub as string)
    ) {
      next(new HttpError(401, "Invalid authentication token"));
      return;
    }

    req.userId = Number((payload as JwtPayload).sub);
    next();
  } catch {
    next(new HttpError(401, "Invalid or expired authentication token"));
  }
}
