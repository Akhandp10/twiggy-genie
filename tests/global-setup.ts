// Rebuilds the test database from scratch: drop everything, run migrations, seed the dataset.
import pg from "pg";

export default async function setup() {
  const url = process.env.TEST_DATABASE_URL ?? "postgres://twiggy:twiggy@localhost:54329/twiggy_test";
  if (!/test/.test(url)) throw new Error(`Refusing to wipe a database whose URL doesn't mention "test": ${url}`);
  process.env.DATABASE_URL = url;
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
  await admin.end();
  const { runMigrations } = await import("../src/db/migrate.js");
  const { seed } = await import("../src/db/seed.js");
  const { pool } = await import("../src/db/client.js");
  await runMigrations();
  await seed();
  await pool.end();
}
