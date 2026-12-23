// Live order tracking over server-sent events, through a real HTTP server.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../src/app.js";
import { advanceStatuses } from "../src/domain/orders.js";
import { setClock } from "../src/lib/clock.js";
import { ensureFixtures, FX, NOON } from "./helpers.js";

let server: Server;
let base = "";
beforeAll(async () => {
  await ensureFixtures();
  setClock(NOON);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { setClock(undefined); server.close(); });

const after = (s: number) => new Date(NOON.getTime() + s * 1000);
async function call(path: string, token: string, body?: unknown) {
  const r = await fetch(`${base}/api${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
}
async function evalUser() {
  const r = await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ diet: "veg", allergens: [], city: "Bengaluru" }) });
  return ((await r.json()) as { token: string }).token;
}

/** Reads "event: order" messages off the stream, one at a time. */
function reader(res: Response) {
  const r = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  return async (): Promise<{ status: string } | null> => {
    for (;;) {
      const i = buf.indexOf("\n\n");
      if (i >= 0) {
        const ev = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = ev.split("\n").find((l) => l.startsWith("data: "));
        if (data) return JSON.parse(data.slice(6));
        continue;
      }
      const { value, done } = await r.read();
      if (done) return null;
      buf += value;
    }
  };
}

describe("GET /api/orders/:id/events", () => {
  it("streams the current status, each change, and closes after delivery", async () => {
    const token = await evalUser();
    await call("/cart/items", token, { dish_id: FX.cheap });
    const preview = await call("/checkout/preview", token, {});
    const placed = await call("/orders", token, { confirmation_id: preview.body.confirmation_id });
    expect(placed.status).toBe(201);

    const res = await fetch(`${base}/api/orders/${placed.body.order_id}/events`, { headers: { authorization: `Bearer ${token}` } });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const next = reader(res);
    expect((await next())?.status).toBe("PLACED");

    setClock(after(30));
    await advanceStatuses(after(30));
    expect((await next())?.status).toBe("ACCEPTED");

    setClock(after(601));
    await advanceStatuses(after(601));
    const seen: string[] = [];
    for (let e = await next(); e; e = await next()) seen.push(e.status);
    expect(seen.at(-1)).toBe("DELIVERED"); // and the stream ended (next() returned null)
    setClock(NOON);
  });

  it("refuses someone else's order and requests without a token", async () => {
    const owner = await evalUser();
    await call("/cart/items", owner, { dish_id: FX.cheap });
    const preview = await call("/checkout/preview", owner, {});
    const placed = await call("/orders", owner, { confirmation_id: preview.body.confirmation_id });
    const other = await evalUser();
    const r = await fetch(`${base}/api/orders/${placed.body.order_id}/events`, { headers: { authorization: `Bearer ${other}` } });
    expect(r.status).toBe(404);
    expect((await fetch(`${base}/api/orders/${placed.body.order_id}/events`)).status).toBe(401);
  });
});
