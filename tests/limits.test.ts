import { describe, expect, it } from "vitest";
import { priceCapIn, statedPriceCap } from "../src/agent/limits.js";

describe("price caps stated in chat", () => {
  it.each([
    ["a dessert under 150", 150], ["something spicy under 300 that arrives in 30 minutes", 300], ["below ₹250 please", 250],
    ["budget of 500", 500], ["less than rs 400", 400], ["300 se kam mein kuch", 300], ["up to 600", 600], ["under ₹1,000", 1000], ["max ₹1,00,000", 100000],
  ])("%s -> %s", (text, cap) => expect(priceCapIn(text)).toBe(cap));

  it.each(["arrives within 30 minutes", "under 45 mins", "order for 10 people", "make it two", "chicken biryani for two"])(
    "no cap in %s", (text) => expect(priceCapIn(text)).toBeUndefined());

  it("the latest stated cap wins", () => {
    const m = (id: string, role: "user" | "assistant", text: string) => ({ id, role, parts: [{ type: "text" as const, text }] });
    expect(statedPriceCap([m("1", "user", "dessert under 150"), m("2", "assistant", "None under 150."), m("3", "user", "ok, up to 300 then")])).toBe(300);
    expect(statedPriceCap([m("1", "user", "something nice")])).toBeUndefined();
  });
});
