import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { eq } from "drizzle-orm";
import { createApp } from "../src/app.js";
import { db } from "../src/db/client.js";
import { authTokens, users } from "../src/db/schema.js";
import { authenticate, hashToken } from "../src/domain/users.js";
import { setClock } from "../src/lib/clock.js";
import { NOON } from "./helpers.js";

const app = createApp();
const email = () => `u${Math.random().toString(36).slice(2)}@example.com`;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

describe("sign up and log in", () => {
  it("hashes passwords with argon2 and never returns them", async () => {
    const e = email();
    const res = await request(app).post("/api/auth/signup").send({ email: e, password: "correct horse", diet: "jain", allergens: ["Peanuts", "sesame"], address: { city: "pune" } });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email: e, diet: "jain", allergens: ["peanut"], custom_allergens: ["sesame"], address: { city: "Pune" } });
    expect(JSON.stringify(res.body)).not.toMatch(/password|argon/i);
    const [row] = await db.select().from(users).where(eq(users.email, e));
    expect(row!.passwordHash).toMatch(/^\$argon2id\$/);
  });

  it("logs in, rejects a wrong password and a duplicate email", async () => {
    const e = email();
    await request(app).post("/api/auth/signup").send({ email: e, password: "correct horse", address: { city: "Delhi" } });
    expect((await request(app).post("/api/auth/login").send({ email: e, password: "correct horse" })).status).toBe(200);
    const bad = await request(app).post("/api/auth/login").send({ email: e, password: "wrong horse" });
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe("INVALID_CREDENTIALS");
    const dup = await request(app).post("/api/auth/signup").send({ email: e, password: "another one", address: { city: "Delhi" } });
    expect(dup.status).toBe(409);
  });

  it("stores only token hashes; logout revokes the session", async () => {
    const res = await request(app).post("/api/auth/signup").send({ email: email(), password: "correct horse", address: { city: "Delhi" } });
    const token = res.body.token as string;
    const rows = await db.select().from(authTokens).where(eq(authTokens.tokenHash, hashToken(token)));
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(await db.select().from(authTokens))).not.toContain(token);
    expect((await request(app).get("/api/me").set(auth(token))).status).toBe(200);
    await request(app).post("/api/auth/logout").set(auth(token));
    expect((await request(app).get("/api/me").set(auth(token))).status).toBe(401);
  });

  it("missing or invalid token -> 401", async () => {
    expect((await request(app).get("/api/cart")).status).toBe(401);
    expect((await request(app).get("/api/cart").set(auth("tg_mcp_nope"))).status).toBe(401);
  });

  it("regenerating the MCP token revokes the old one", async () => {
    const s = await request(app).post("/api/auth/signup").send({ email: email(), password: "correct horse", address: { city: "Delhi" } });
    const t1 = (await request(app).post("/api/me/mcp-token").set(auth(s.body.token))).body.token as string;
    expect(await authenticate(t1)).not.toBeNull();
    const t2 = (await request(app).post("/api/me/mcp-token").set(auth(s.body.token))).body.token as string;
    expect(await authenticate(t1)).toBeNull();
    expect(await authenticate(t2)).not.toBeNull();
  });

  it("profile changes are validated and bump the profile version", async () => {
    const s = await request(app).post("/api/auth/signup").send({ email: email(), password: "correct horse", address: { city: "Delhi" } });
    const r = await request(app).patch("/api/me").set(auth(s.body.token)).send({ diet: "eggetarian", budget_inr: 450, address: { city: "Mumbai", line: "Flat 4" } });
    expect(r.body.user).toMatchObject({ diet: "eggetarian", budget_inr: 450, address: { city: "Mumbai", line: "Flat 4" } });
    expect((await request(app).patch("/api/me").set(auth(s.body.token)).send({ diet: "carnivore" })).status).toBe(400);
    expect((await request(app).patch("/api/me").set(auth(s.body.token)).send({ address: { city: "Mumbai", lat: 28.6, lng: 77.2 } })).status).toBe(400);
  });
});

describe("POST /api/eval/token", () => {
  it("creates a fresh user every time with the given profile", async () => {
    const body = { diet: "eggetarian", allergens: ["peanut", "milk"], city: "bengaluru", budget: 500 };
    const a = await request(app).post("/api/eval/token").send(body);
    const b = await request(app).post("/api/eval/token").send(body);
    expect(a.status).toBe(201);
    expect(a.body.token).not.toBe(b.body.token);
    expect(a.body.profile.id).not.toBe(b.body.profile.id);
    expect(a.body.profile).toMatchObject({ diet: "eggetarian", allergens: ["dairy", "peanut"], budget_inr: 500, address: { city: "Bengaluru", lat: 12.96801, lng: 77.5871 } });
    expect((await request(app).get("/api/cart").set(auth(a.body.token))).status).toBe(200);
  });

  it("unknown city -> 400 listing valid cities", async () => {
    const r = await request(app).post("/api/eval/token").send({ diet: "veg", allergens: [], city: "Gotham" });
    expect(r.status).toBe(400);
    expect(r.body.error.details.valid_cities).toEqual(["Bengaluru", "Chennai", "Delhi", "Hyderabad", "Mumbai", "Pune"]);
  });

  it("rejects a bad diet", async () => {
    expect((await request(app).post("/api/eval/token").send({ diet: "keto", city: "Pune" })).status).toBe(400);
  });

  it("tokens expire", async () => {
    const r = await request(app).post("/api/eval/token").send({ diet: "veg", city: "Pune" });
    const later = new Date(new Date(r.body.expires_at).getTime() + 1000);
    expect(await authenticate(r.body.token, later)).toBeNull();
  });

  it("is loose enough for a full test run (100 quick calls)", async () => {
    const results = await Promise.all(Array.from({ length: 100 }, () => request(app).post("/api/eval/token").send({ diet: "veg", city: "Pune" })));
    expect(results.every((r) => r.status === 201)).toBe(true);
  });
});

describe("REST order flow", () => {
  // Opening hours depend on the time of day: pin it to noon IST so this runs the same at any hour.
  beforeAll(() => setClock(NOON));
  afterAll(() => setClock(undefined));
  it("search -> add -> preview -> place -> track, with stable error shapes", async () => {
    const t = (await request(app).post("/api/eval/token").send({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" })).body.token as string;
    const s = await request(app).post("/api/search").set(auth(t)).send({ cuisine: "South Indian", limit: 3 });
    expect(s.status).toBe(200);
    expect(s.body.results.length).toBeGreaterThan(0);
    const dish = s.body.results.find((r: { restaurant: { open_now: boolean } }) => r.restaurant.open_now)?.dish_id;
    expect(dish).toBeDefined();
    expect((await request(app).post("/api/cart/items").set(auth(t)).send({ dish_id: dish })).status).toBe(200);
    const conflict = await request(app).post("/api/cart/items").set(auth(t)).send({ dish_id: "D0002" });
    expect(conflict.status).toBe(422);
    expect(conflict.body.error).toMatchObject({ code: "DIET_CONFLICT", next_step: expect.any(String) });
    const p = await request(app).post("/api/checkout/preview").set(auth(t)).send({});
    const o = await request(app).post("/api/orders").set(auth(t)).send({ confirmation_id: p.body.confirmation_id });
    expect(o.status).toBe(201);
    expect((await request(app).get(`/api/orders/${o.body.order_id}`).set(auth(t))).body.status).toBe("PLACED");
    const other = (await request(app).post("/api/eval/token").send({ diet: "veg", city: "Bengaluru" })).body.token as string;
    expect((await request(app).get(`/api/orders/${o.body.order_id}`).set(auth(other))).status).toBe(404);
  });

  it("validation errors are 400 with field details", async () => {
    const t = (await request(app).post("/api/eval/token").send({ diet: "veg", city: "Pune" })).body.token as string;
    const r = await request(app).post("/api/cart/items").set(auth(t)).send({ dish_id: "pizza", quantity: -1 });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe("VALIDATION_ERROR");
    expect(r.body.error.details.issues.map((i: { path: string }) => i.path)).toEqual(["dish_id", "quantity"]);
  });
});
