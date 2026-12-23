import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { config } from "../config.js";
import * as schema from "./schema.js";

const needsSsl = /sslmode=require|neon\.tech/.test(config.databaseUrl);
export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 10,
  ssl: needsSsl ? { rejectUnauthorized: true } : undefined,
});
export const db = drizzle(pool, { schema });
export type Db = typeof db;
/** A transaction handle, so services can run inside a caller's transaction. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
