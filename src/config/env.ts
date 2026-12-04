import dotenv from "dotenv";
import { z } from "zod";
import { normalizePhone } from "../utils/phone";

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  TURSO_DATABASE_URL: z.string().trim().min(1, "TURSO_DATABASE_URL is required"),
  TURSO_AUTH_TOKEN: z.string().trim().min(1, "TURSO_AUTH_TOKEN is required"),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
  CORS_ORIGIN: z.string().optional(),
  SEED_USER_NAME: z.string().trim().min(1).max(60).optional(),
  SEED_USER_PHONE_NUMBER: z.string()
    .trim()
    .min(8)
    .max(30)
    .transform((phoneNumber, context) => {
      const normalized = normalizePhone(phoneNumber);
      if (!normalized) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "SEED_USER_PHONE_NUMBER must be a valid phone number"
        });
        return z.NEVER;
      }
      return normalized;
    })
    .optional(),
  SEED_USER_PASSWORD: z.string().min(8).max(72).refine(
    (password) => Buffer.byteLength(password, "utf8") <= 72,
    "SEED_USER_PASSWORD must be at most 72 bytes"
  ).optional()
}).superRefine((value, context) => {
  const seedValues = [
    value.SEED_USER_NAME,
    value.SEED_USER_PHONE_NUMBER,
    value.SEED_USER_PASSWORD
  ];
  if (seedValues.some(Boolean) && !seedValues.every(Boolean)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "SEED_USER_NAME, SEED_USER_PHONE_NUMBER, and SEED_USER_PASSWORD must be set together"
    });
  }

});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  throw new Error(`Invalid environment configuration: ${parsed.error.message}`);
}

export const env = {
  nodeEnv: parsed.data.NODE_ENV,
  port: parsed.data.PORT,
  tursoDatabaseUrl: parsed.data.TURSO_DATABASE_URL,
  tursoAuthToken: parsed.data.TURSO_AUTH_TOKEN,
  jwtSecret: parsed.data.JWT_SECRET,
  corsOrigins:
    parsed.data.CORS_ORIGIN === undefined
      ? parsed.data.NODE_ENV === "production"
        ? []
        : ["*"]
      : parsed.data.CORS_ORIGIN.split(",").map((origin) => origin.trim()).filter(Boolean),
  seedUserName: parsed.data.SEED_USER_NAME,
  seedUserPhoneNumber: parsed.data.SEED_USER_PHONE_NUMBER,
  seedUserPassword: parsed.data.SEED_USER_PASSWORD
};
