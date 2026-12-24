import { describe, expect, it } from "vitest";
import { chatLimits, priceCapIn, statedPriceCap } from "../src/agent/limits.js";

describe("price caps stated in chat", () => {
  it.each([
    ["a dessert under 150", 150], ["something spicy under 300 that arrives in 30 minutes", 300], ["below ₹250 please", 250],
    ["budget of 500", 500], ["less than rs 400", 400], ["300 se kam mein kuch", 300], ["up to 600", 600], ["under ₹1,000", 1000], ["max ₹1,00,000", 100000],
    ["under 500 rupees", 500], ["within ₹100", 100], ["max 250 rs", 250], ["under 300, arriving within 100 minutes", 300],
  ])("%s -> %s", (text, cap) => expect(priceCapIn(text)).toBe(cap));

  it.each(["arrives within 30 minutes", "under 45 mins", "order for 10 people", "make it two", "chicken biryani for two",
    "within 100 minutes", "max 10 items", "under 500 calories", "under 500 kcal", "within 2 hours", "within 5 km", "max 3 dishes",
    "under 20 grams of sugar", "up to 12 pieces", "max 4 plates", "less than 600 cal", "within 90 min please"])(
    "no cap in %s", (text) => expect(priceCapIn(text)).toBeUndefined());

  it("the latest stated cap wins", () => {
    const m = (id: string, role: "user" | "assistant", text: string) => ({ id, role, parts: [{ type: "text" as const, text }] });
    expect(statedPriceCap([m("1", "user", "dessert under 150"), m("2", "assistant", "None under 150."), m("3", "user", "ok, up to 300 then")])).toBe(300);
    expect(statedPriceCap([m("1", "user", "something nice")])).toBeUndefined();
  });
});

describe("diet and allergies stated in chat", () => {
  const m = (id: string, role: "user" | "assistant", text: string) => ({ id, role, parts: [{ type: "text" as const, text }] });
  const said = (...texts: string[]) => chatLimits(texts.map((t, i) => m(String(i), "user", t)));

  it.each([
    ["I'm allergic to peanuts", ["peanut"]], ["no dairy please", ["dairy"]], ["something without eggs", ["egg"]],
    ["I have a gluten allergy", ["gluten"]], ["gluten-free dinner", ["gluten"]], ["avoid shellfish", ["shellfish"]],
    ["I can't have milk", ["dairy"]], ["mujhe peanut se allergy hai", ["peanut"]], ["allergic to peanuts and cashews", ["peanut", "tree_nut"]],
    ["no nuts/dairy", ["dairy", "peanut", "tree_nut"]],
  ])("%s -> allergens %j", (text, allergens) => expect(said(text).allergens).toEqual(allergens));

  it.each([
    ["veg only please", "veg"], ["I'm vegetarian", "veg"], ["something pure veg", "veg"], ["no meat today", "veg"],
    ["a jain thali", "jain"], ["I'm eggetarian", "eggetarian"], ["a veg biryani under 300", "veg"],
  ])("%s -> diet %s", (text, diet) => expect(said(text).diet).toBe(diet));

  it.each(["something non-veg", "non veg biryani", "I'm not vegetarian", "chicken please", "no problem, go ahead", "no, make it two", "nothing fried"])(
    "no diet or allergen limit in %s", (text) => {
      const l = said(text);
      expect(l.diet).toBeUndefined();
      expect(l.allergens ?? []).toEqual([]);
    });

  it("collects limits from every user message (they only tighten), never from Genie's replies", () => {
    const l = chatLimits([m("1", "user", "I'm allergic to peanuts"), m("2", "assistant", "No dairy? Veg only?"), m("3", "user", "veg only, under 300")]);
    expect(l).toEqual({ diet: "veg", allergens: ["peanut"], budget_inr: 300 });
  });

  it("the Veg only switch adds a veg diet; jain stated in chat stays stricter", () => {
    expect(chatLimits([], { vegOnly: true })).toEqual({ diet: "veg" });
    expect(said("a jain thali").diet).toBe("jain");
    expect(chatLimits([m("1", "user", "a jain thali")], { vegOnly: true }).diet).toBe("jain");
    expect(chatLimits([])).toEqual({});
  });
});
