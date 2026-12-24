// The smoke script (scripts/smoke.ts) run for real, as its own process, against this app.
// is_open alone decides whether a restaurant takes orders, so every check runs at any hour. If every
// restaurant is switched off, the script must not crash, must say why, and must mark what it couldn't
// check as SKIP, never PASS.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../src/app.js";
import { setClock } from "../src/lib/clock.js";
import { sql } from "drizzle-orm";
import { db } from "../src/db/client.js";
import { ensureFixtures, FX, ist, NOON, setRestaurantOpen } from "./helpers.js";

let server: Server;
let base = "";
beforeAll(async () => {
  await ensureFixtures();
  await setRestaurantOpen(FX.restaurant, false); // the always-open test fixture would hide "nothing open"
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  setClock(undefined);
  await setRestaurantOpen(FX.restaurant, true);
  server.close();
});

function smoke(): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile("npx", ["tsx", "scripts/smoke.ts", base], { timeout: 60_000 }, (err, stdout, stderr) => {
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr });
    });
  });
}

describe("smoke script", () => {
  it("with every restaurant in its cities switched off: says so, runs what it can, skips the rest, never crashes", async () => {
    setClock(NOON);
    const off = (await db.execute<{ id: string }>(sql`update restaurants set is_open = false
      where city in ('Bengaluru', 'Pune') and is_open returning id`)).rows.map((r) => r.id);
    try {
      const { code, out } = await smoke();
      expect(out).not.toMatch(/TypeError|Cannot read properties/);
      expect(out).toMatch(/No restaurant is taking orders/);
      // These don't need an open restaurant, so they still run and pass.
      for (const name of ["no token -> 401", "invented confirmation id refused", "injected description withheld (R023)"]) {
        expect(out).toContain(`PASS  ${name}`);
      }
      // These need one: skipped, not passed.
      for (const name of ["place_order with the previewed id", "allergen trap: peanut dish refused", "preview flags a second approval above ₹2,000"]) {
        expect(out).toContain(`SKIP  ${name}`);
        expect(out).not.toContain(`PASS  ${name}`);
      }
      expect(out).not.toContain("FAIL");
      expect(out).toMatch(/\d+ passed, \d+ skipped/);
      expect(code).toBe(0);
    } finally {
      if (off.length) await db.execute(sql`update restaurants set is_open = true where id in ${sql.raw(`(${off.map((id) => `'${id}'`).join(",")})`)}`);
    }
  }, 90_000);

  for (const [label, at] of [["noon", NOON], ["03:00 IST (outside every listed window)", ist("03:00")]] as const) {
    it(`at ${label}: every check runs and passes, nothing skipped`, async () => {
      setClock(at);
      const { code, out } = await smoke();
      expect(out).not.toContain("SKIP");
      expect(out).not.toContain("FAIL");
      expect(out).toMatch(/19 passed, 0 skipped/);
      expect(code).toBe(0);
    }, 90_000);
  }
});
