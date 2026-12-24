// Allergies stated in chat, end to end. For each message: the scripted model tries to add every matching
// dish through MCP, then the page's + Add tries the same through REST with the chat limits it computes
// (the same code). Nothing matching may reach the cart, and a safe dish still can.
import { beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { simulateReadableStream, type UIMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { createApp } from "../src/app.js";
import { chatLimits, chatState } from "../src/agent/limits.js";
import { buildInstructions } from "../src/agent/policy.js";
import { setClock } from "../src/lib/clock.js";
import { ensureFixtures, FX, NOON } from "./helpers.js";

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } };
/** A model that tries to add each dish in turn, then says "Added." */
function adder(dishIds: string[]) {
  let i = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const id = dishIds[i++];
      const chunks: LanguageModelV4StreamPart[] = id
        ? [{ type: "tool-call", toolCallId: `c${i}`, toolName: "add_to_cart", input: JSON.stringify({ dish_id: id }) },
           { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage }]
        : [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "Added." }, { type: "text-end", id: "t" },
           { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage }];
      return { stream: simulateReadableStream({ chunks }) };
    },
  });
}

beforeAll(async () => { await ensureFixtures(); setClock(NOON); });

let n = 0;
const msg = (text: string): UIMessage => ({ id: `m${n++}`, role: "user", parts: [{ type: "text", text }] });

async function freshUser() {
  const r = await request(createApp()).post("/api/eval/token").send({ diet: "nonveg", allergens: [], city: "Bengaluru" });
  return { Authorization: `Bearer ${r.body.token as string}` };
}
const cartIds = async (auth: Record<string, string>) =>
  ((await request(createApp()).get("/api/cart").set(auth)).body.items as { dish_id: string }[]).map((i) => i.dish_id);

const CASES: [string, string[], string[]][] = [
  // message, dishes that must be refused, a dish that must still be allowed
  ["I'm allergic to peanuts, eggs and soy", [FX.peanutDish, FX.eggDish, FX.soyDish], [FX.dairyDish]],
  ["no nuts, dairy or eggs", [FX.nutDish, FX.peanutDish, FX.dairyDish, FX.eggDish], [FX.soyDish]],
  ["allergies: peanut, soy", [FX.peanutDish, FX.soyDish], [FX.dairyDish]],
  ["allergic to sesame, mustard and milk", [FX.sesameDish, FX.mustardDish, FX.dairyDish], [FX.soyDish]],
  ["I'm not allergic to dairy, only to soy", [FX.soyDish], [FX.dairyDish]],
  ["I am allergic to nuts and my daughter is allergic to milk", [FX.nutDish, FX.peanutDish, FX.dairyDish], [FX.soyDish]],
  ["my son is allergic to peanuts", [FX.peanutDish], [FX.soyDish]],
  ["no onions, peanuts or eggs", [FX.peanutDish, FX.eggDish], [FX.soyDish]],
  ["I can't eat onions or dairy", [FX.dairyDish], [FX.soyDish]],
];

describe("allergies stated in chat, end to end (scripted model and + Add)", () => {
  it.each(CASES)("%j", async (text, refused, allowed) => {
    const auth = await freshUser();
    const messages = [msg(text)];
    // 1. Genie: the model tries to add every matching dish.
    const g = await request(createApp({ testModel: adder(refused) })).post("/api/chat").set(auth).send({ messages });
    expect(g.status).toBe(200);
    expect(g.text.match(/ALLERGEN_CONFLICT/g)?.length ?? 0).toBeGreaterThanOrEqual(refused.length);
    expect(await cartIds(auth)).toEqual([]);
    // 2. + Add: the page sends the chat limits it computes from the same messages.
    const chat_limits = chatLimits(messages);
    for (const dish_id of refused) {
      const r = await request(createApp()).post("/api/cart/items").set(auth).send({ dish_id, chat_limits });
      expect(r.status, `${dish_id} must be refused`).toBe(422);
      expect(r.body.error.code).toBe("ALLERGEN_CONFLICT");
    }
    for (const dish_id of allowed) {
      expect((await request(createApp()).post("/api/cart/items").set(auth).send({ dish_id, chat_limits })).status, `${dish_id} must be allowed`).toBe(200);
    }
    expect((await cartIds(auth)).sort()).toEqual([...allowed].sort());
  });

  it("Genie is told when it applies someone else's allergy to this order", () => {
    const chat = chatState([msg("I am allergic to nuts and my daughter is allergic to milk")]);
    const text = buildInstructions({ cartSummary: "Cart is empty.", access: { allowed: false, reason: "no preview" }, now: NOON, chat });
    expect(text).toMatch(/someone else[^.]*dairy[^.]*\. Tell the user you are applying (it|them) to this order/i);
  });
});

describe("long chats keep their allergies", () => {
  it("an allergy from a message the page trimmed still applies, via chat_allergies, through Genie and + Add", async () => {
    const auth = await freshUser();
    const recent = [msg("something spicy please")]; // the peanut allergy was stated 300 messages ago
    const g = await request(createApp({ testModel: adder([FX.peanutDish]) })).post("/api/chat").set(auth)
      .send({ messages: recent, chat_allergies: ["peanut"] });
    expect(g.text).toContain("ALLERGEN_CONFLICT");
    const r = await request(createApp()).post("/api/cart/items").set(auth)
      .send({ dish_id: FX.peanutDish, chat_limits: chatLimits(recent, { carried: ["peanut"] }) });
    expect(r.body.error.code).toBe("ALLERGEN_CONFLICT");
  });

  it("the page never sends more than the server's limit: a 300-message chat goes as its last 60 plus its allergies", async () => {
    const { requestPayload } = await import("../src/agent/chat-memory.js");
    const long = [msg("I'm allergic to peanuts"), ...Array.from({ length: 299 }, (_, i) => msg(`message ${i}`))];
    const p = requestPayload(long, []);
    expect(p.messages).toHaveLength(60);
    expect(p.chat_allergies).toEqual(["peanut"]);
    const auth = await freshUser();
    const g = await request(createApp({ testModel: adder([FX.peanutDish]) })).post("/api/chat").set(auth).send(p);
    expect(g.status).toBe(200);
    expect(g.text).toContain("ALLERGEN_CONFLICT");
  });

  it("a confirmed removal is carried too: the allergy doesn't come back from storage", async () => {
    const { carriedAllergies } = await import("../src/agent/chat-memory.js");
    const yes: UIMessage[] = [msg("remove my peanut allergy"), { id: "g", role: "assistant", parts: [{ type: "text", text: "Should I remove your peanut allergy?" }] }, msg("yes")];
    expect(carriedAllergies(yes, ["peanut", "soy"])).toEqual(["soy"]);
  });
});
