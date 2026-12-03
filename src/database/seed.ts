import bcrypt from "bcryptjs";
import { env } from "../config/env";
import { db, initializeDatabase } from "./db";

export async function seedDatabase(): Promise<boolean> {
  const { seedUserPhoneNumber, seedUserName, seedUserPassword } = env;

  if (!seedUserPhoneNumber || !seedUserName || !seedUserPassword) {
    return false;
  }

  const result = await db.execute({
    sql: `INSERT INTO users (name, phone_number, password_hash)
          VALUES (?, ?, ?)
          ON CONFLICT(phone_number) DO NOTHING`,
    args: [
      seedUserName.trim(),
      seedUserPhoneNumber,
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
