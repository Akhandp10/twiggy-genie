// Applies SQL migrations from ./drizzle. Usage: npm run db:migrate
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { db, pool } from "./client.js";

export async function runMigrations() {
  await migrate(db, { migrationsFolder: "drizzle" });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await runMigrations();
  await pool.end();
  console.log("migrations applied");
}
