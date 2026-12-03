import bcrypt from "bcryptjs";
import { env } from "../config/env";
import { db, initializeDatabase } from "./db";

export async function seedDatabase(): Promise<boolean> {
  const { seedUserEmail, seedUserName, seedUserPassword } = env;

  if (!seedUserEmail || !seedUserName || !seedUserPassword) {
    return false;
  }

  const result = await db.execute({
    sql: `INSERT INTO users (name, email, password_hash)
          VALUES (?, ?, ?)
          ON CONFLICT(email) DO NOTHING`,
    args: [
      seedUserName.trim(),
      seedUserEmail,
      bcrypt.hashSync(seedUserPassword, 12)
    ]
  });
  return result.rowsAffected > 0;
}

if (require.main === module) {
  void initializeDatabase()
    .then(seedDatabase)
    .then((created) => {
      console.log(
        created
          ? "Configured seed user created."
          : "No seed user created; configure all SEED_USER_* variables or the account already exists."
      );
    })
    .catch((error: unknown) => {
      console.error("Database seed failed", error);
      process.exitCode = 1;
    })
    .finally(() => db.close());
}
