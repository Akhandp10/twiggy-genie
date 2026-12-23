import { describe, expect, it } from "vitest";
import { allowNullOptionals, dropNulls, explainLlmError } from "../src/agent/genie.js";

describe("optional fields may be null", () => {
  const schema = {
    type: "object", required: ["dish_id"],
    properties: {
      dish_id: { type: "string" }, quantity: { type: "integer" },
      limits: { type: "object", properties: { budget_inr: { type: "integer" } } },
      sort_by: { enum: ["rating", "price"] },
    },
  };
  it("widens optional fields only, recursively", () => {
    const s = allowNullOptionals(schema);
    expect(s.properties.dish_id).toEqual({ type: "string" });
    expect(s.properties.quantity.type).toEqual(["integer", "null"]);
    expect(s.properties.limits.type).toEqual(["object", "null"]);
    expect(s.properties.limits.properties.budget_inr.type).toEqual(["integer", "null"]);
    expect(s.properties.sort_by).toEqual({ anyOf: [{ enum: ["rating", "price"] }, { type: "null" }] });
  });
  it("drops nulls before the MCP call", () => {
    expect(dropNulls({ dish_id: "D1", quantity: null, limits: { budget_inr: null, allergens: ["egg"] } }))
      .toEqual({ dish_id: "D1", limits: { allergens: ["egg"] } });
  });
});

describe("LLM error messages", () => {
  const groqTpm = { statusCode: 429, message: "Rate limit reached for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000. Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing" };
  const geminiDaily = { statusCode: 429, message: "You exceeded your current quota, please check your plan and billing details." };
  it("a per-minute limit says wait a minute", () => expect(explainLlmError(groqTpm)).toMatch(/wait a minute/));
  it("a spent daily quota says so", () => expect(explainLlmError(geminiDaily)).toMatch(/today's free AI quota/));
});
