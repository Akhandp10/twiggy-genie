// The database connection drops (Neon closes idle connections, a restart, a network blip): the server
// must log it and keep running, and live tracking must end its stream cleanly instead of crashing.
// Proven with pg_terminate_backend on this file's own connections, found by their application_name.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Before any pg client exists, so every connection this file opens carries a name we can target.
const APP = vi.hoisted(() => {
  const name = `twiggy-drop-${process.pid}`;
  process.env.PGAPPNAME = name;
  return name;
});

import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import pg from "pg";
import { createApp } from "../src/app.js";
import { pool } from "../src/db/client.js";
import { orderEvents } from "../src/domain/orders.js";
import { setClock } from "../src/lib/clock.js";
import { ensureFixtures, FX, NOON } from "./helpers.js";

let server: Server;
let base = "";
let admin: pg.Client;
const crashes: unknown[] = [];
const onCrash = (e: unknown) => crashes.push(e);

beforeAll(async () => {
  await ensureFixtures();
  setClock(NOON);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = new pg.Client({ connectionString: process.env.DATABASE_URL, application_name: "twiggy-drop-admin" });
  await admin.connect();
  process.on("uncaughtException", onCrash);
  process.on("unhandledRejection", onCrash);
});
afterAll(async () => {
  process.off("uncaughtException", onCrash);
  process.off("unhandledRejection", onCrash);
  setClock(undefined);
  server.close();
  await admin.end();
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function api(path: string, token: string, body?: unknown) {
  const r = await fetch(`${base}/api${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
}
async function placedOrder() {
  const r = await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ diet: "veg", allergens: [], city: "Bengaluru" }) });
  const { token, profile } = (await r.json()) as { token: string; profile: { id: string } };
  await api("/cart/items", token, { dish_id: FX.cheap });
  const p = await api("/checkout/preview", token, {});
  const o = await api("/orders", token, { confirmation_id: p.body.confirmation_id });
  expect(o.status).toBe(201);
  return { token, userId: profile.id, orderId: o.body.order_id as string };
}
/** Kills this file's connections (never the admin one); returns how many were killed. */
async function terminate(where = "true") {
  const r = await admin.query(`select pg_terminate_backend(pid) from pg_stat_activity where application_name = $1 and ${where}`, [APP]);
  return r.rowCount ?? 0;
}

describe("database connection drops", () => {
  it("idle connections killed: the pool logs it, stays up, and the next query reconnects", async () => {
    await Promise.all([pool.query("select 1"), pool.query("select 1"), pool.query("select 1")]); // leave idle clients
    expect(pool.idleCount).toBeGreaterThan(0);
    expect(await terminate()).toBeGreaterThan(0);
    await wait(300); // the pool's idle clients see the disconnect and emit "error"
    expect(crashes).toEqual([]);
    const { rows } = await pool.query("select 1 as ok");
    expect(rows[0].ok).toBe(1);
  });

  it("a live-tracking update whose query is killed ends the stream cleanly; the server keeps serving", async () => {
    const { token, userId, orderId } = await placedOrder();
    const res = await fetch(`${base}/api/orders/${orderId}/events`, { headers: { authorization: `Bearer ${token}` } });
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    expect((await reader.read()).value).toContain("event: order"); // the current state arrives first

    // Hold a lock so the update's query blocks, then kill exactly that query's connection.
    await admin.query("begin");
    await admin.query("lock table orders in access exclusive mode");
    try {
      orderEvents.emit("status", { orderId, userId, status: "ACCEPTED" });
      let killed = 0;
      for (let i = 0; i < 50 && killed === 0; i++) {
        await wait(50);
        killed = await terminate("wait_event_type = 'Lock'");
      }
      expect(killed).toBe(1);
    } finally {
      await admin.query("rollback");
    }

    // The stream ends (the browser then falls back to polling) instead of the process crashing.
    let ended = false;
    for (let i = 0; i < 20 && !ended; i++) ended = (await Promise.race([reader.read(), wait(200).then(() => ({ done: false }))])).done === true;
    expect(ended).toBe(true);
    expect(crashes).toEqual([]);
    expect((await fetch(`${base}/health`)).status).toBe(200);
    expect((await api(`/orders/${orderId}`, token)).status).toBe(200);
  });
});
