import bcrypt from "bcryptjs";
import { env } from "../config/env";
import { db } from "./db";

export function seedDatabase(): boolean {
  const { seedUserEmail, seedUserName, seedUserPassword } = env;

  if (!seedUserEmail || !seedUserName || !seedUserPassword) {
    return false;
  }

  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(seedUserEmail);
  if (existing) {
    return false;
  }

  db.prepare(
    "INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)"
  ).run(seedUserName.trim(), seedUserEmail, bcrypt.hashSync(seedUserPassword, 12));
  return true;
}

if (require.main === module) {
  const created = seedDatabase();
  console.log(
    created
      ? "Configured seed user created."
      : "No seed user created; configure all SEED_USER_* variables or the account already exists."
  );
  db.close();
}
