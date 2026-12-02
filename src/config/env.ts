import dotenv from "dotenv";
import path from "node:path";
import { z } from "zod";

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_PATH: z.string().trim().min(1).optional(),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
  CORS_ORIGIN: z.string().optional(),
  SEED_USER_NAME: z.string().trim().min(1).max(60).optional(),
  SEED_USER_EMAIL: z.string().email().max(254).optional(),
  SEED_USER_PASSWORD: z.string().min(8).max(72).refine(
    (password) => Buffer.byteLength(password, "utf8") <= 72,
    "SEED_USER_PASSWORD must be at most 72 bytes"
  ).optional()
}).superRefine((value, context) => {
  const seedValues = [
    value.SEED_USER_NAME,
    value.SEED_USER_EMAIL,
    value.SEED_USER_PASSWORD
  ];
  if (seedValues.some(Boolean) && !seedValues.every(Boolean)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "SEED_USER_NAME, SEED_USER_EMAIL, and SEED_USER_PASSWORD must be set together"
    });
  }

  if (value.NODE_ENV === "production") {
    if (!value.DATABASE_PATH) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["DATABASE_PATH"],
        message: "DATABASE_PATH must point to persistent storage in production"
      });
    }
    if (value.CORS_ORIGIN?.split(",").some((origin) => origin.trim() === "*")) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CORS_ORIGIN"],
        message: "Wildcard CORS_ORIGIN is not allowed in production"
      });
    }
  }
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  throw new Error(`Invalid environment configuration: ${parsed.error.message}`);
}

export const env = {
  nodeEnv: parsed.data.NODE_ENV,
  port: parsed.data.PORT,
  databasePath: path.resolve(
    parsed.data.DATABASE_PATH ?? path.resolve(__dirname, "../../data/chatly.db")
  ),
  jwtSecret: parsed.data.JWT_SECRET,
  corsOrigins:
    parsed.data.CORS_ORIGIN === undefined
      ? parsed.data.NODE_ENV === "production"
        ? []
        : ["*"]
      : parsed.data.CORS_ORIGIN.split(",").map((origin) => origin.trim()).filter(Boolean),
  seedUserName: parsed.data.SEED_USER_NAME,
  seedUserEmail: parsed.data.SEED_USER_EMAIL?.toLowerCase(),
  seedUserPassword: parsed.data.SEED_USER_PASSWORD
};
