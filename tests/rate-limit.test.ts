// Rate limits on login, signup and Genie chat. /mcp is never throttled, and an eval run (a fresh
// user per intent, all from one machine) must not be slowed. Limits are set low for this file only.
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.LOGIN_RATE_LIMIT_PER_15MIN = "3"; // per IP + email
  process.env.LOGIN_IP_RATE_LIMIT_PER_15MIN = "8"; // per IP, across emails
  process.env.SIGNUP_RATE_LIMIT_PER_HOUR = "2";
  process.env.CHAT_RATE_LIMIT_PER_MIN = "3"; // per user
});

import request from "supertest";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { createApp } from "../src/app.js";

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } };
const model = new MockLanguageModelV4({
  doStream: async () => ({ stream: simulateReadableStream<LanguageModelV4StreamPart>({ chunks: [
    { type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "Hi!" }, { type: "text-end", id: "t" },
    { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage },
  ] }) }),
});
const app = createApp({ testModel: model });
const evalUser = async () => (await request(app).post("/api/eval/token").send({ diet: "veg", allergens: [], city: "Bengaluru" })).body.token as string;
const chat = (token: string) => request(app).post("/api/chat").set("Authorization", `Bearer ${token}`)
  .send({ messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "hi" }] }] });
const expectLimited = (r: request.Response) => {
  expect(r.status).toBe(429);
  expect(r.body.error).toMatchObject({ code: "RATE_LIMITED", next_step: expect.any(String) });
  expect(Number(r.headers["retry-after"])).toBeGreaterThan(0);
};

describe("rate limits", () => {
  it("login: repeated attempts on one account are refused, then any account from that IP", async () => {
    const login = (email: string) => request(app).post("/api/auth/login").send({ email, password: "wrong-password" });
    for (let i = 0; i < 3; i++) expect((await login("victim@example.com")).status).toBe(401);
    expectLimited(await login("victim@example.com"));
    for (let i = 0; i < 4; i++) expect((await login(`other${i}@example.com`)).status).toBe(401); // other accounts: still allowed
    expectLimited(await login("one-more@example.com")); // ...until the per-IP cap
  });

  it("signup: a few accounts per IP per hour", async () => {
    const signup = (i: number) => request(app).post("/api/auth/signup")
      .send({ email: `rl-${Date.now()}-${i}@example.com`, password: "long-enough-1", diet: "veg", allergens: [], address: { city: "Bengaluru" } });
    expect((await signup(1)).status).toBe(201);
    expect((await signup(2)).status).toBe(201);
    expectLimited(await signup(3));
  });

  it("chat: limited per user, so many users from one machine (an eval run) are not slowed", async () => {
    const a = await evalUser();
    for (let i = 0; i < 3; i++) expect((await chat(a)).status).toBe(200);
    expectLimited(await chat(a));
    for (let i = 0; i < 5; i++) expect((await chat(await evalUser())).status).toBe(200); // fresh users, same IP
  });

  it("/mcp is never throttled", async () => {
    const token = await evalUser();
    const list = () => request(app).post("/mcp").set("Authorization", `Bearer ${token}`)
      .set("accept", "application/json, text/event-stream").send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const statuses = await Promise.all(Array.from({ length: 40 }, list).map(async (r) => (await r).status));
    expect(statuses.every((s) => s === 200)).toBe(true);
  });

  it("40 eval tokens in a row (one per intent) are all issued", async () => {
    const r = await Promise.all(Array.from({ length: 40 }, () => request(app).post("/api/eval/token").send({ diet: "veg", city: "Pune" })));
    expect(r.every((x) => x.status === 201)).toBe(true);
  });
});
