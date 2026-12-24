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
// An idle client whose connection drops (Neon closes idle connections; restarts; network blips) makes the
// pool emit "error". With no listener Node treats that as an uncaught exception and the server dies.
// The pool has already discarded that client and opens a fresh one on the next query, so logging is enough.
pool.on("error", (err) => { console.error("database connection lost (the pool will reconnect):", err.message); });
export const db = drizzle(pool, { schema });
export type Db = typeof db;
/** A transaction handle, so services can run inside a caller's transaction. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
