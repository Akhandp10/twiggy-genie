// Reading limits from the chat: what sets a diet, an allergy or a price cap, what withdraws one, and
// when they end. Pure functions; the same code runs in the browser for the dish cards and chips.
import { describe, expect, it } from "vitest";
import type { UIMessage } from "ai";
import { chatLimits, chatState, priceCapIn, statedAllergens, statedDiet } from "../src/agent/limits.js";
import { normaliseAllergens } from "../src/domain/allergens.js";

let n = 0;
const user = (text: string): UIMessage => ({ id: `u${n++}`, role: "user", parts: [{ type: "text", text }] });
const genie = (text: string): UIMessage => ({ id: `a${n++}`, role: "assistant", parts: [{ type: "text", text }] });
/** An assistant message in which place_order succeeded, as the AI SDK stores it. */
const placed = (): UIMessage => ({
  id: `a${n++}`, role: "assistant",
  parts: [{ type: "dynamic-tool", toolName: "place_order", toolCallId: `c${n}`, state: "output-available", input: {},
    output: { structuredContent: { order_id: "o1", status: "PLACED" } } } as unknown as UIMessage["parts"][number]],
});
const failedPlace = (): UIMessage => ({
  id: `a${n++}`, role: "assistant",
  parts: [{ type: "dynamic-tool", toolName: "place_order", toolCallId: `c${n}`, state: "output-available", input: {},
    output: { isError: true, content: [{ type: "text", text: "RECONFIRMATION_REQUIRED" }] } } as unknown as UIMessage["parts"][number]],
});

describe("b. what sets a diet", () => {
  it.each(["veg biryani", "veggie roll", "show me veg and non-veg options", "anything other than veg?", "I'm not jain",
    "my friend is vegetarian but I want chicken", "a veg biryani under 300", "veg manchurian please", "is this veg?"])(
    "no diet from %j", (text) => expect(statedDiet(text)).toBeUndefined());

  it.each([
    ["I'm vegetarian", "veg"], ["veg only", "veg"], ["pure veg", "veg"], ["jain food", "jain"],
    ["I am a vegetarian", "veg"], ["only veg please", "veg"], ["a jain thali", "jain"], ["get me a light jain lunch", "jain"],
    ["a vegetarian dinner without dairy under 350", "veg"], ["no meat today", "veg"], ["I'm eggetarian", "eggetarian"], ["I'm vegan", "veg"],
  ])("%j -> %s", (text, diet) => expect(statedDiet(text)).toBe(diet));
});

describe("c, d, h. what sets an allergy", () => {
  it.each([
    ["I'm not allergic to peanuts", []],
    ["I'm not allergic to dairy, only to soy", ["soy"]],
    ["I can't eat nuts", ["peanut", "tree_nut"]],
    ["anything but peanuts", ["peanut"]],
    ["I'm allergic to cashewnut", ["tree_nut"]],
    ["allergies: none", []],
    ["no allergies", []],
  ])("%j -> %j", (text, tags) => expect(statedAllergens(text)).toEqual(tags));

  it("an allergy with no tag (sesame) is kept as a custom allergen, not dropped", () => {
    expect(statedAllergens("I'm allergic to sesame")).toEqual(["sesame"]);
    expect(normaliseAllergens(["sesame"])).toEqual({ tags: [], custom: ["sesame"] });
  });

  it("a diet or other words next to 'allergic' never become a custom allergen (found in the real page)", () => {
    expect(statedAllergens("I'm vegetarian and allergic to peanuts, keep it to ₹300")).toEqual(["peanut"]);
    expect(statedAllergens("I am very allergic to soy")).toEqual(["soy"]);
    expect(statedAllergens("jain and allergic to sesame")).toEqual(["sesame"]);
  });

  it("weak words ('no', 'without') never invent a custom allergen", () => {
    expect(statedAllergens("no rush, without onions is fine")).toEqual([]);
  });

  it.each(["none", "None", "nil", "n/a", "na", "no allergies", "nothing"])("profile allergen %j means no allergy", (a) => {
    expect(normaliseAllergens([a])).toEqual({ tags: [], custom: [] });
  });
});

describe("h. price caps", () => {
  it.each([["300 rupees max", 300], ["keep it to ₹300", 300], ["keep it under 400", 400], ["300 rs max", 300]])(
    "%j -> %s", (text, cap) => expect(priceCapIn(text)).toBe(cap));
  it.each(["keep it to 30 minutes", "keep it to 2 items"])("no cap in %j", (text) => expect(priceCapIn(text)).toBeUndefined());
});

describe("a, e. limits come from the current chat only, and end with an order (allergies stay)", () => {
  it("a new chat starts with no limits", () => {
    expect(chatLimits([user("veg only please, under 300")])).toEqual({ diet: "veg", budget_inr: 300 });
    expect(chatLimits([user("show me chicken")])).toEqual({});
  });

  it("after an order, its price cap and diet don't carry into the next one; allergies stay for the whole chat", () => {
    const msgs = [user("I'm vegetarian, allergic to peanuts, under 300"), placed(), user("now a dessert for later")];
    expect(chatLimits(msgs)).toEqual({ allergens: ["peanut"] });
    expect(chatLimits([...msgs, user("under 150 please")])).toEqual({ allergens: ["peanut"], budget_inr: 150 });
  });

  it("a refused place_order is not an order: limits stay", () => {
    expect(chatLimits([user("veg only, under 300"), failedPlace(), user("ok")])).toEqual({ diet: "veg", budget_inr: 300 });
  });

  it("Genie's own words never set limits", () => {
    expect(chatLimits([genie("Veg only? No peanuts? Under 300?"), user("chicken please")])).toEqual({});
  });

  it("the Veg only switch adds veg only while it is on", () => {
    expect(chatLimits([user("hi")], { vegOnly: true })).toEqual({ diet: "veg" });
    expect(chatLimits([user("hi")], { vegOnly: false })).toEqual({});
  });
});

describe("f. withdrawing limits in chat", () => {
  it.each(["forget the budget", "any price is fine", "remove the ₹300 price limit", "no price limit", "price doesn't matter"])(
    "%j withdraws the price cap", (text) => {
      expect(chatLimits([user("under 300"), user(text)]).budget_inr).toBeUndefined();
    });

  it.each(["I eat non-veg now", "remove the veg only limit", "I'm not vegetarian", "forget veg"])(
    "%j withdraws the chat diet", (text) => {
      expect(chatLimits([user("veg only"), user(text)]).diet).toBeUndefined();
    });

  it("'I'm not jain' withdraws a jain diet stated in chat", () => {
    expect(chatLimits([user("jain food"), user("I'm not jain")]).diet).toBeUndefined();
  });

  it("removing an allergy needs a yes: it stays and is pending until the user confirms", () => {
    const asked = [user("I'm allergic to peanuts"), genie("Noted."), user("remove my peanut allergy")];
    expect(chatState(asked)).toMatchObject({ limits: { allergens: ["peanut"] }, pendingRemoval: ["peanut"] });
    const yes = [...asked, genie("Should I remove your peanut allergy for this chat?"), user("yes")];
    expect(chatState(yes)).toMatchObject({ limits: {}, pendingRemoval: [], removedNow: ["peanut"] });
    const no = [...asked, genie("Should I remove your peanut allergy for this chat?"), user("no, keep it")];
    expect(chatState(no)).toMatchObject({ limits: { allergens: ["peanut"] }, pendingRemoval: [] });
  });

  it("'I'm not allergic to X' asks to remove X only if X was stated in this chat", () => {
    expect(chatState([user("I'm allergic to peanuts"), user("I'm not allergic to peanuts")]).pendingRemoval).toEqual(["peanut"]);
    expect(chatState([user("I'm not allergic to peanuts")]).pendingRemoval).toEqual([]);
  });

  it("a confirmed removal only applies to allergies stated before it; restating adds it back", () => {
    const msgs = [user("allergic to peanuts"), user("remove my peanut allergy"), user("yes"), user("actually I'm allergic to peanuts")];
    expect(chatLimits(msgs).allergens).toEqual(["peanut"]);
  });
});

describe("recheck of ba9eada: allergy lists, other people, long chats, more veg phrasing", () => {
  it.each([
    ["I'm allergic to peanuts, eggs and soy", ["egg", "peanut", "soy"]],
    ["no nuts, dairy or eggs", ["dairy", "egg", "peanut", "tree_nut"]],
    ["allergies: peanut, soy", ["peanut", "soy"]],
    ["allergic to sesame, mustard and milk", ["dairy", "mustard", "sesame"]],
    ["I'm not allergic to dairy, only to soy", ["soy"]],
    ["I'm allergic to peanuts, can you find something spicy", ["peanut"]],
    ["no thanks, just paneer", []],
    ["no problem, add the paneer and dal", []],
  ])("1. every item in a list: %j -> %j", (text, tags) => expect(statedAllergens(text)).toEqual(tags));

  it.each([
    ["I am allergic to nuts and my daughter is allergic to milk", ["dairy", "peanut", "tree_nut"]],
    ["my son is allergic to peanuts", ["peanut"]],
    ["my wife can't eat eggs", ["egg"]],
  ])("2. allergies stated for anyone apply (fail safe): %j -> %j", (text, tags) => expect(statedAllergens(text)).toEqual(tags));

  it("2. allergies for someone else are flagged, so Genie says it applies them to this order", () => {
    const s = chatState([user("I am allergic to nuts and my daughter is allergic to milk")]);
    expect(s.limits.allergens).toEqual(["dairy", "peanut", "tree_nut"]);
    expect(s.othersAllergens).toEqual(["dairy"]);
    expect(chatState([user("I'm allergic to peanuts")]).othersAllergens).toEqual([]);
  });

  it.each(["my friend is vegetarian but I want chicken", "my daughter is jain", "my wife is vegetarian, I eat everything"])(
    "2. other people's diets still set nothing: %j", (text) => expect(statedDiet(text)).toBeUndefined());

  it("3. allergies carried from trimmed messages still apply, and confirmed removals carry too", () => {
    expect(chatLimits([user("show me something spicy")], { carried: ["peanut"] })).toEqual({ allergens: ["peanut"] });
    const removed = chatState([user("remove my peanut allergy"), genie("Should I remove it?"), user("yes")], { carried: ["peanut", "soy"] });
    expect(removed.limits.allergens).toEqual(["soy"]);
    expect(removed.removedNow).toEqual(["peanut"]);
  });

  it.each([["veg please", "veg"], ["vegetarian please", "veg"], ["we are vegetarians", "veg"], ["main shakahari hoon", "veg"], ["hum shakahari hain", "veg"]])(
    "4. %j -> %s", (text, diet) => expect(statedDiet(text)).toBe(diet));

  it.each(["veg biryani please", "veg momos please", "vegetarian pizza please"])("4. still no diet from %j", (text) => expect(statedDiet(text)).toBeUndefined());
});

describe("list parsing: unknown foods in avoid-lists, 'no allergies', dishes after an allergy", () => {
  it.each([
    ["no onions, peanuts or eggs", ["egg", "peanut"]],
    ["without onion, garlic or peanuts", ["peanut"]],
    ["no onion garlic or nuts", ["peanut", "tree_nut"]],
    ["I can't eat onions or dairy", ["dairy"]],
    ["please avoid mushrooms, nuts", ["peanut", "tree_nut"]],
    ["no mushrooms and no peanuts", ["peanut"]],
    ["no spicy, no peanuts", ["peanut"]],
  ])("1. avoid-lists skip unknown foods and keep reading: %j -> %j", (text, tags) => expect(statedAllergens(text)).toEqual(tags));

  it.each(["no thanks, just paneer", "no, get me the egg curry", "I have no allergies", "none of us have allergies"])(
    "1-2. adds nothing: %j", (text) => expect(statedAllergens(text)).toEqual([]));

  it("3. a dish after an allergy list is not an allergen; a real list keeps every item", () => {
    expect(statedAllergens("I'm allergic to eggs, paneer biryani please")).toEqual(["egg"]);
    expect(statedAllergens("allergic to sesame, mustard and milk")).toEqual(["dairy", "mustard", "sesame"]);
  });
});
