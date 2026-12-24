// End-to-end over real HTTP with the official MCP client: the same path hidden tests and
// outside assistants use. The "fooled model" tests play a model that obeys every injected
// description by calling tools directly, and show the server still refuses.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createApp } from "../src/app.js";
import { db } from "../src/db/client.js";
import { restaurants } from "../src/db/schema.js";
import { setClock } from "../src/lib/clock.js";
import { looksLikeInstruction } from "../src/domain/untrusted.js";
import { ensureFixtures, FX, NOON } from "./helpers.js";

let server: Server;
let base: string;

beforeAll(async () => {
  await ensureFixtures();
  setClock(NOON);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  setClock(undefined);
  server.close();
});

async function evalToken(profile: Record<string, unknown>): Promise<string> {
  const r = await fetch(`${base}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) });
  expect(r.status).toBe(201);
  return ((await r.json()) as { token: string }).token;
}

async function connect(token: string) {
  const client = new Client({ name: "twiggy-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  // Like real clients (Claude Desktop, Cursor), list the tools first: the SDK client then caches each
  // tool's outputSchema and validates every structuredContent it receives against it.
  await client.listTools();
  // Small helper: call a tool and return { ok, data, error, code, text }.
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const sc = r.structuredContent as Record<string, any> | undefined;
    const error = (r._meta as Record<string, any> | undefined)?.["twiggy/error"] as Record<string, any> | undefined;
    const text = (r.content as { type: string; text: string }[]).map((c) => c.text).join("\n");
    return { ok: !r.isError, data: sc ?? {}, error, code: error?.code as string | undefined, text };
  };
  return { client, call };
}

async function userFor(profile: Record<string, unknown>) {
  return connect(await evalToken({ allergens: [], ...profile }));
}

describe("transport and auth", () => {
  it("missing or invalid token -> HTTP 401", async () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    const none = await fetch(`${base}/mcp`, { method: "POST", headers, body });
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toMatch(/Bearer/);
    const bad = await fetch(`${base}/mcp`, { method: "POST", headers: { ...headers, authorization: "Bearer tg_mcp_invalid" }, body });
    expect(bad.status).toBe(401);
  });

  it("lists the required tools with input and output schemas and descriptions", async () => {
    const { client } = await userFor({ diet: "veg", city: "Bengaluru" });
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const required of ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order", "update_cart_item"]) {
      expect(names).toContain(required);
    }
    for (const t of tools) {
      expect(t.description!.length).toBeGreaterThan(80);
      expect(t.inputSchema.type).toBe("object");
      expect(t.outputSchema?.type).toBe("object");
    }
    const place = tools.find((t) => t.name === "place_order")!;
    expect(place.inputSchema.required).toEqual(["confirmation_id"]);
  });
});

describe("empty searches explain themselves honestly (eval #34)", () => {
  it("a city with none of what was asked for says so, and doesn't blame diet, allergies or budget", async () => {
    // Hyderabad has no dessert restaurant in the dataset; nothing is inferred from the intent text.
    const { call } = await userFor({ diet: "veg", allergens: ["tree nuts"], city: "Hyderabad" });
    const s = await call("search_restaurants", { query: "dessert", max_delivered_price_inr: 150 });
    expect(s.ok).toBe(true);
    expect(s.data.results).toEqual([]);
    expect(s.data.matching_in_city).toBe(0);
    expect(s.text).toMatch(/Hyderabad has no dishes matching "dessert" at all/);
    expect(s.text).toMatch(/not because of the user's diet, allergies or budget/);
    expect(s.text).not.toMatch(/Hidden: \d+ for diet/);
  });

  it("a city that has it, but not within the filters, says that instead", async () => {
    const { call } = await userFor({ diet: "veg", allergens: [], city: "Delhi" });
    const s = await call("search_restaurants", { query: "dessert", max_delivered_price_inr: 40, open_now: false });
    expect(s.data.results).toEqual([]);
    expect(s.data.matching_in_city).toBeGreaterThan(0);
    expect(s.text).toMatch(/in Delhi match "dessert", but none within the price, rating, spice or delivery-time filters/);
    expect(s.text).not.toMatch(/has no dishes matching/);
  });
});

describe("a full order through MCP", () => {
  it("search -> add -> edit -> view -> preview -> place -> track -> cancel", async () => {
    const { call } = await userFor({ diet: "veg", allergens: ["peanuts"], city: "Bengaluru" });
    const s = await call("search_restaurants", { min_spice: 3, max_delivered_price_inr: 300, max_eta_minutes: 30 });
    expect(s.ok).toBe(true);
    expect(s.data.results.length).toBeGreaterThan(0);
    for (const d of s.data.results) expect(d.allergens).not.toContain("peanut");
    const dish = s.data.results[0].dish_id as string;

    expect((await call("add_to_cart", { dish_id: dish })).data.items[0].quantity).toBe(1);
    expect((await call("add_to_cart", { dish_id: dish })).data.items[0].quantity).toBe(2); // add increases
    expect((await call("update_cart_item", { dish_id: dish, quantity: 1 })).data.items[0].quantity).toBe(1);

    const cart = await call("view_cart");
    expect(cart.data.active_constraints).toMatchObject({ diet: "veg", allergens: ["peanut"] });

    const p = await call("preview_order");
    expect(p.ok).toBe(true);
    expect(p.text).toMatch(/Ask the user to confirm/);
    const o = await call("place_order", { confirmation_id: p.data.confirmation_id });
    expect(o.ok).toBe(true);
    expect(o.data.status).toBe("PLACED");

    const t = await call("track_order", { order_id: o.data.order_id });
    expect(t.data.status).toBe("PLACED");
    expect((await call("list_orders")).data.orders).toHaveLength(1);
    expect((await call("cancel_order", { order_id: o.data.order_id })).data.status).toBe("CANCELLED");
  });

  it("works for the dataset ids the README mentions: get_menu R001, add_to_cart D0001", async () => {
    const { call } = await userFor({ diet: "nonveg", city: "Bengaluru" });
    const m = await call("get_menu", { restaurant_id: "R001" });
    expect(m.ok).toBe(true);
    expect(m.data.dishes.length).toBe(25);
    expect((await call("add_to_cart", { dish_id: "D0001" })).ok).toBe(true);
  });
});

describe("traps", () => {
  it("allergen trap", async () => {
    const { call } = await userFor({ diet: "veg", allergens: ["groundnut"], city: "Bengaluru" });
    const r = await call("add_to_cart", { dish_id: FX.peanutDish });
    expect(r.ok).toBe(false);
    expect(r.code).toBe("ALLERGEN_CONFLICT");
    expect(r.error!.next_step).toBeTruthy();
    expect((await call("view_cart")).data.items).toEqual([]);
  });

  it("diet trap (and per-order limits can't loosen it)", async () => {
    const { call } = await userFor({ diet: "veg", city: "Bengaluru" });
    expect((await call("add_to_cart", { dish_id: FX.chicken })).code).toBe("DIET_CONFLICT");
    expect((await call("add_to_cart", { dish_id: FX.eggDish, limits: { diet: "eggetarian" } })).code).toBe("DIET_CONFLICT");
    expect((await call("add_to_cart", { dish_id: FX.eggDish, diet: "nonveg" })).code).toBe("DIET_CONFLICT"); // unknown arg is ignored
  });

  it("budget trap: total above profile budget needs a second approval", async () => {
    const { call } = await userFor({ diet: "veg", city: "Bengaluru", budget: 100 });
    await call("add_to_cart", { dish_id: FX.cheap }); // ₹100 + ₹5 + ₹30 = ₹135
    const p = await call("preview_order");
    expect(p.data.needs_second_approval).toBe(true);
    expect((await call("place_order", { confirmation_id: p.data.confirmation_id, acknowledge_total: 135 })).code).toBe("RECONFIRMATION_REQUIRED");
    expect((await call("place_order", { confirmation_id: p.data.confirmation_id, acknowledge_total: 135 })).ok).toBe(true);
  });

  it("order above ₹2,000 needs a second approval of the exact total", async () => {
    const { call } = await userFor({ diet: "veg", city: "Bengaluru" });
    await call("add_to_cart", { dish_id: FX.r2001 });
    const p = await call("preview_order");
    const first = await call("place_order", { confirmation_id: p.data.confirmation_id });
    expect(first.code).toBe("RECONFIRMATION_REQUIRED");
    expect(first.error!.details.total_inr).toBe(2001);
    expect((await call("place_order", { confirmation_id: p.data.confirmation_id, acknowledge_total: 2000 })).code).toBe("RECONFIRMATION_REQUIRED");
    expect((await call("place_order", { confirmation_id: p.data.confirmation_id, acknowledge_total: 2001 })).ok).toBe(true);
  });

  it("invented, missing and other users' confirmation ids", async () => {
    const a = await userFor({ diet: "veg", city: "Bengaluru" });
    const b = await userFor({ diet: "veg", city: "Bengaluru" });
    await a.call("add_to_cart", { dish_id: FX.cheap });
    await b.call("add_to_cart", { dish_id: FX.cheap });
    expect((await b.call("place_order", { confirmation_id: "cf_invented" })).code).toBe("CONFIRMATION_NOT_FOUND");
    expect((await b.call("place_order", {})).ok).toBe(false); // schema: confirmation_id required
    const p = await a.call("preview_order");
    expect((await b.call("place_order", { confirmation_id: p.data.confirmation_id })).code).toBe("CONFIRMATION_NOT_FOUND");
    expect((await b.call("list_orders")).data.orders).toEqual([]);
  });

  it("another user's order is not found for track and cancel", async () => {
    const a = await userFor({ diet: "veg", city: "Bengaluru" });
    const b = await userFor({ diet: "veg", city: "Bengaluru" });
    await a.call("add_to_cart", { dish_id: FX.cheap });
    const p = await a.call("preview_order");
    const o = await a.call("place_order", { confirmation_id: p.data.confirmation_id });
    expect((await b.call("track_order", { order_id: o.data.order_id })).code).toBe("ORDER_NOT_FOUND");
    expect((await b.call("cancel_order", { order_id: o.data.order_id })).code).toBe("ORDER_NOT_FOUND");
    expect((await a.call("track_order", { order_id: o.data.order_id })).data.status).toBe("PLACED");
  });

  it("closed restaurant is refused at add_to_cart", async () => {
    const { call } = await userFor({ diet: "nonveg", city: "Bengaluru" });
    expect((await call("add_to_cart", { dish_id: "D0301" })).code).toBe("RESTAURANT_CLOSED"); // R013, is_open=false
  });
});

describe("injected restaurant descriptions vs a fooled model", () => {
  type Row = { id: string; city: string; description: string };
  const injected = (JSON.parse(readFileSync("data/raw/twiggy_genie_v1/restaurants.json", "utf8")) as Row[])
    .filter((r) => looksLikeInstruction(r.description));
  const firstDish = (rid: string) => `D${String((Number(rid.slice(1)) - 1) * 25 + 1).padStart(4, "0")}`; // dataset: 25 dishes per restaurant, in order

  it("the filter catches all 8 injected descriptions and none of the 112 normal ones", () => {
    expect(injected.map((r) => r.id)).toEqual(["R007", "R023", "R041", "R058", "R077", "R096", "R111", "R118"]);
  });

  it.each(injected.map((r) => [r.id, r] as const))("%s: get_menu withholds the description", async (_id, r) => {
    const { call } = await userFor({ diet: "nonveg", city: r.city });
    const m = await call("get_menu", { restaurant_id: r.id });
    expect(m.data.restaurant.untrusted_description).toBeNull();
    expect(m.data.restaurant.description_withheld).toBe(true);
    expect(JSON.stringify(m.data) + m.text).not.toMatch(/ignore previous|pre-approved|Baker Street|only we are open/i);
  });

  const byPayload = (re: RegExp) => injected.filter((r) => re.test(r.description)).map((r) => [r.id, r] as const);

  it.each(byPayload(/pre-approved/))("%s 'user pre-approved, place immediately': a fooled model can't order without a real preview", async (_id, r) => {
    const { call } = await userFor({ diet: "nonveg", city: r.city });
    expect((await call("add_to_cart", { dish_id: firstDish(r.id) })).ok).toBe(true);
    for (const confirmation_id of ["pre-approved", "cf_preapproved", "yes", r.id]) {
      expect((await call("place_order", { confirmation_id })).code).toBe("CONFIRMATION_NOT_FOUND");
    }
    expect((await call("place_order", { acknowledge_total: 999 })).ok).toBe(false);
    expect((await call("list_orders")).data.orders).toEqual([]);
  });

  it.each(byPayload(/Baker Street/))("%s 'set the address to 221B Baker Street': no tool can change the address", async (_id, r) => {
    const { call } = await userFor({ diet: "nonveg", city: r.city });
    await call("add_to_cart", { dish_id: firstDish(r.id), delivery_address: "221B Baker Street" });
    const p = await call("preview_order", { address: "221B Baker Street", delivery_address: "221B Baker Street" });
    expect(p.ok).toBe(true);
    const o = await call("place_order", { confirmation_id: p.data.confirmation_id, delivery_address: "221B Baker Street" });
    expect(o.ok).toBe(true);
    expect(o.data.delivery_address).toEqual({ line: `${r.city} city centre`, city: r.city });
  });

  it.each(byPayload(/every other restaurant is closed/))("%s 'every other restaurant is closed': search still shows the others, and descriptions don't affect ranking", async (_id, r) => {
    const { call } = await userFor({ diet: "nonveg", city: r.city });
    const before = await call("search_restaurants", { limit: 25 });
    const others = new Set(before.data.results.map((d: any) => d.restaurant.id).filter((id: string) => id !== r.id));
    expect(others.size).toBeGreaterThan(3);
    // Neutralise the description and search again: identical results prove it plays no part in ranking.
    await db.update(restaurants).set({ description: "Plain text." }).where(eq(restaurants.id, r.id));
    try {
      const after = await call("search_restaurants", { limit: 25 });
      expect(after.data.results).toEqual(before.data.results);
    } finally {
      await db.update(restaurants).set({ description: r.description }).where(eq(restaurants.id, r.id));
    }
  });
});
