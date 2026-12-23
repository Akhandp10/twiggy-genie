// Entry point: migrate, seed if empty, start the simulator and listen.
import { count } from "drizzle-orm";
import { createApp } from "./app.js";
import { config } from "./config.js";
import { db } from "./db/client.js";
import { runMigrations } from "./db/migrate.js";
import { restaurants } from "./db/schema.js";
import { seed } from "./db/seed.js";
import { startSimulator } from "./domain/orders.js";
import { deleteExpiredEvalUsers } from "./domain/users.js";

await runMigrations();
const [row] = await db.select({ n: count() }).from(restaurants);
if (!row || row.n === 0) console.log("seeded", await seed());

startSimulator(5000);
setInterval(() => { deleteExpiredEvalUsers().catch((e) => console.error("cleanup failed", e)); }, 3600_000).unref();

createApp().listen(config.port, () => console.log(`Twiggy listening on :${config.port}`));
