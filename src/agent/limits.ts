// Limits the user states in chat, read in code so the model can't forget or invent them:
// - price caps ("under 300", "300 rupees max", "keep it to ₹300") become this order's budget;
// - diets ("I'm vegetarian", "veg only", "pure veg", "jain food") become this order's diet;
// - allergies ("allergic to peanuts", "I can't eat nuts", "anything but peanuts") become extra allergens.
//
// They are recomputed on every turn from the CURRENT chat only, so a new chat starts with none. Reading the
// messages in order:
// - a later price cap replaces an earlier one; "forget the budget" withdraws it;
// - "I eat non-veg now" or "remove the veg only limit" withdraws a stated diet;
// - removing an allergy needs a yes: "remove my peanut allergy" only makes it pending, and the next user
//   message must approve it;
// - when an order is placed, the price cap and diet end (they were for that order); allergies stay.
// The Veg only switch adds veg while it is on.
//
// Genie stores the result on the cart as the chat's limits (apart from any MCP client's limits) at the start
// of each turn; the web app sends the same result with + Add, the stepper, New chat and the switch. The server
// combines them with the profile, so they can only tighten it. Pure (no server imports): the browser bundle
// uses this exact code too.
import type { UIMessage } from "ai";
import { normaliseAllergens } from "../domain/allergens.js";
import { isApproval } from "./approval.js";

// ---------- price caps ----------

// A number that is a count, a time, a distance or a nutrient, not money: "within 100 minutes", "max 10 items",
// "under 500 calories". (?!\d) stops the regex from backtracking "100 minutes" into a cap of "10".
const NOT_MONEY = String.raw`(?:min|mins|minutes?|hrs?|hours?|km|kms|kilometers?|m\b|%|people|persons?|pax|portions?|plates?|pieces?|pcs|items?|dishes|dish|servings?|x\b|cal|cals|calories|kcal|g\b|gm|gms|grams?|kg|kgs|ml|litres?|liters?|stars?)`;
const MONEY = String.raw`(?:₹|rs\.?|inr)?\s*(\d{2,6})(?!\d)(?!\s*` + NOT_MONEY + String.raw`)(?:\s*(?:rupees?|rs\b\.?|inr|bucks))?`;
const CAP_BEFORE = String.raw`(?:under|below|less than|max(?:imum)?|at most|upto|up to|within|not more than|budget(?: of| is)?|keep (?:it|the total|the bill|the order|the price|total|bill|price)\s+(?:to|under|below|within|at))`;
const PATTERNS = [
  new RegExp(String.raw`\b` + CAP_BEFORE + String.raw`\s*` + MONEY, "i"),
  new RegExp(MONEY + String.raw`\s*(?:se kam|tak|ke andar|or less|max)\b`, "i"),
];
const PRICE_WITHDRAW = [
  /\b(?:no|without (?:a|any))\s+(?:price\s+)?(?:budget|price limit|price cap|limit on (?:the )?price)\b/,
  /\bany price\b/,
  /\b(?:price|budget|cost)\s+(?:doesn'?t|does not|won'?t)\s+matter\b/,
  /\b(?:forget|remove|drop|cancel|clear|ignore|lift)\s+(?:the |my )?(?:under\s*)?(?:₹|rs\.?\s*)?(?:\d+\s*)?(?:price|budget)(?:\s+(?:limit|cap))?\b/,
  /\b(?:forget|remove|drop|cancel|clear|ignore|lift)\s+(?:the |my )?(?:under\s*)?(?:₹|rs\.?\s*)?\d+\s*(?:limit|cap)\b/,
];

const lower = (text: string) => text.toLowerCase().replace(/[’‘]/g, "'");

/** The cap in one message, if any. */
export function priceCapIn(text: string): number | undefined {
  const plain = lower(text).replace(/(\d),(?=\d{2,3}\b)/g, "$1"); // "₹1,000" and "₹1,00,000"
  for (const re of PATTERNS) {
    const m = re.exec(plain);
    if (m?.[1]) return Number(m[1]);
  }
  return undefined;
}

/** "forget the budget", "any price is fine", "remove the ₹300 price limit". */
export function withdrawsPriceCap(text: string): boolean {
  const t = lower(text);
  return PRICE_WITHDRAW.some((re) => re.test(t));
}

/** The price cap in force at the end of this chat (see chatState). */
export function statedPriceCap(messages: UIMessage[]): number | undefined {
  return chatState(messages).limits.budget_inr;
}

// ---------- diets ----------

export type ChatDiet = "eggetarian" | "veg" | "jain";
export interface ChatLimits { diet?: ChatDiet; allergens?: string[]; budget_inr?: number }

const DIET_RANK: Record<ChatDiet, number> = { eggetarian: 1, veg: 2, jain: 3 };
const stricter = (a: ChatDiet | undefined, b: ChatDiet | undefined) => (!a ? b : !b ? a : DIET_RANK[b] > DIET_RANK[a] ? b : a);

const SELF = String.raw`\b(?:i'?m|i am|im|we'?re|we are)\s+(?:an?\s+)?(?:strict(?:ly)?\s+|pure\s+|only\s+)?`;
const MEAL = String.raw`(?:food|meals?|lunch|dinner|breakfast|thali|tiffin)`;
const VEG = String.raw`(?:veg|vegetarians?|veggies?|shakahari)`;
const DIET_PATTERNS: [ChatDiet, RegExp][] = [
  ["jain", new RegExp(SELF + String.raw`jain\b`)],
  ["jain", new RegExp(String.raw`\bjain\s+(?:` + MEAL.slice(3, -1) + String.raw`|only)\b`)],
  ["jain", /\b(?:only|pure|strict(?:ly)?)\s+jain\b/],
  ["veg", new RegExp(SELF + String.raw`(?:vegan|` + VEG.slice(3, -1) + String.raw`)\b`)],
  ["veg", new RegExp(String.raw`\b(?:vegan|veg|vegetarian)\s+only\b`)],
  ["veg", new RegExp(String.raw`\b(?:only|pure|strict(?:ly)?)\s+(?:vegan|veg|vegetarian)\b(?!\s*(?:and|or|\/|&)\s*non)`)],
  ["veg", new RegExp(String.raw`\b(?:vegan|veg|vegetarian|shakahari)\s+` + MEAL + String.raw`\b`)],
  ["veg", /\bno\s+(?:meat|chicken|fish|mutton|non[\s-]?veg)\b/],
  ["veg", /\bi\s+(?:don'?t|do not|never)\s+eat\s+(?:meat|non[\s-]?veg|chicken|fish)\b/],
  // The whole clause is just the diet: "veg please", "vegetarian please", "pure veg". ("veg biryani please" isn't.)
  ["veg", /^\s*(?:pure\s+|only\s+|strictly\s+)?(?:veg|vegetarian|veggie)(?:\s+(?:please|pls|plz|only|food|ji|bhai))*\s*$/],
  // Hindi: "main shakahari hoon", "hum shakahari hain", "main jain hoon".
  ["veg", /\b(?:main|mai|mein|hum|ham)\s+(?:pure\s+|sirf\s+)?(?:shakahari|vegetarian|veg)\s+(?:hoon|hu|hun|hain|hai|he)\b/],
  ["jain", /\b(?:main|mai|mein|hum|ham)\s+jain\s+(?:hoon|hu|hun|hain|hai|he)\b/],
  ["eggetarian", new RegExp(SELF + String.raw`eggetarian\b`)],
  ["eggetarian", /\beggetarian\s+(?:food|meals?|lunch|dinner|only)\b/],
];
// Someone else's diet ("my friend is vegetarian", "she's jain") says nothing about this order.
const OTHER_PERSON = /\b(?:my|our|his|her|their)\s+\w+(?:\s+\w+)?\s+(?:is|are)\b|\b(?:he|she|they)(?:'s|'re| is| are)\b/;

const clauses = (text: string) => lower(text).split(/[.;!?,]|(?<!\banything\s)\bbut\b/).map((c) => ` ${c.trim()} `).filter((c) => c.trim());

/** A diet the user says THEY keep (or want for this order). Dish names like "veg biryani" are not diets. */
export function statedDiet(text: string): ChatDiet | undefined {
  let diet: ChatDiet | undefined;
  for (const c of clauses(text)) {
    if (OTHER_PERSON.test(c)) continue;
    for (const [d, re] of DIET_PATTERNS) if (re.test(c)) diet = stricter(diet, d);
  }
  return diet;
}

/** "I'm not vegetarian", "I eat non-veg now", "remove the veg only limit": which stated diet is withdrawn. */
export function withdrawnDiet(text: string): ChatDiet | "all" | undefined {
  const t = lower(text);
  const not = /\b(?:i'?m|i am|im|we'?re|we are)\s+not\s+(?:an?\s+)?(vegan|veg|vegetarian|veggie|jain|eggetarian)\b/.exec(t);
  if (not) return not[1] === "jain" ? "jain" : not[1] === "eggetarian" ? "eggetarian" : "all";
  if (/\bi\s+(?:eat|want|can have|am (?:ok|okay|fine) with|'m (?:ok|okay|fine) with)\s+non[\s-]?veg/.test(t)
    || /\bnon[\s-]?veg\s+is\s+(?:fine|ok|okay|allowed)\b/.test(t)
    || /\bno longer\s+(?:veg|vegetarian|jain)\b/.test(t)
    || /\b(?:forget|remove|drop|cancel|clear|turn off|switch off)\s+(?:the |my )?(?:veg(?:etarian)?|jain|eggetarian|diet)(?:\s+only)?(?:\s+(?:limit|filter|diet|rule))?\b/.test(t)) return "all";
  return undefined;
}

// ---------- allergies ----------

// Someone else's allergy ("my daughter is allergic to milk", "my wife can't eat eggs") still applies to the
// order: fail safe. Diets are different: another person's diet doesn't decide this order (OTHER_PERSON above).
const OTHER_FOR_ALLERGY = /\b(?:my|our|his|her|their)\s+\w+(?:\s+\w+)?\s+(?:is|are|has|have|can'?t|cannot|can not|doesn'?t|does not|don'?t|gets)\b|\b(?:he|she|they)\b/;
// Clauses for allergies: a list keeps its commas ("peanuts, eggs and soy"). Split only at sentence ends,
// "but", ", only ..." (after a "not allergic"), and "and my daughter ..." (another person's statement).
const allergyClauses = (text: string) => lower(text)
  .split(/[.;!?]|(?<!\banything\s)\bbut\b|,\s*(?=(?:and\s+)?only\b)|,?\s*\band\s+(?=(?:my|our|his|her|their)\s)|,\s*(?=(?:my|our|his|her|their)\s+\w+(?:\s+\w+)?\s+(?:is|are|has|have|can))/)
  .map((c) => ` ${(c ?? "").trim()} `).filter((c) => c.trim());
const ITEM_SEP = /\s*(?:,|;|\/|&|\+|\band\b|\bor\b)\s*/;

const CLAUSE_END = String.raw`(?=\s*(?:[^a-z /&+,'-]|\bplease\b|\btoday\b|\bin it\b|\bfor\b|\bunder\b|\bbelow\b|\bwithin\b|\bis\b|\bare\b|$))`;
// Strong: the user names an allergy. An unknown word here is kept as a custom allergen ("sesame").
const STRONG_AFTER = new RegExp(String.raw`\b(?:allergic to|allerg(?:y|ies) to|intolerant to)\s+([a-z][a-z /&+,'-]*?)` + CLAUSE_END, "g");
// "gluten allergy", "lactose intolerant", "peanut se allergy". Not "... allergic": in "I'm vegetarian and
// allergic to peanuts" the word before "allergic" is not an allergen (STRONG_AFTER reads "to peanuts").
const STRONG_BEFORE = /\b([a-z]+(?: [a-z]+)?)(?:\s+se)?[\s-]+(?:allerg(?:y|ies)|intoleran(?:t|ce))\b/g;
// Weak: "no X", "without X", "avoid X" ... Only words that map to an allergen tag count ("no rush" is ignored).
const WEAK_AFTER = new RegExp(String.raw`\b(?:avoid|without|no|free of|can'?t have|cannot have|can not have|can'?t eat|cannot eat|can not eat|don'?t eat|do not eat|anything but|anything except|except)\s+([a-z][a-z /&+,'-]*?)` + CLAUSE_END, "g");
const WEAK_BEFORE = /\b([a-z]+(?: [a-z]+)?)[\s-]+free\b/g;
// "allergies: peanut, soy", "allergy - milk"
const STRONG_LIST = new RegExp(String.raw`\ballerg(?:y|ies)\s*(?::|-|=)\s*([a-z][a-z /&+,'-]*?)` + CLAUSE_END, "g");
const NEGATED = /\b(?:not|n't|no longer|never been)\s+(?:been\s+)?allergic\b|\bno\s+allerg(?:y|ies)\s+to\b/;
const ONLY_TO = /^\s*(?:and\s+)?only\s+(?:to\s+)?([a-z][a-z /&+,'-]*?)\s*$/;
const REMOVE = [
  /\b(?:remove|drop|delete|forget|clear|cancel)\s+(?:my |the )?([a-z][a-z /&+,'-]*?)\s+allerg(?:y|ies)\b/,
  /\b(?:remove|drop|delete|forget|clear|cancel)\s+(?:my |the )?allerg(?:y|ies)\s+(?:to|for)\s+([a-z][a-z /&+,'-]*?)\s*$/,
];
const NOT_AN_ALLERGEN = new Set(["a", "an", "the", "it", "this", "that", "any", "anything", "something", "food", "foods", "stuff", "things", "everything",
  "allergies", "allergy", "none", "my", "me", "very", "really", "severely", "also", "and", "veg", "vegetarian", "vegan", "jain", "eggetarian", "non veg", "nonveg"]);

/** Allergens in a phrase: canonical tags, plus (only when `strong`) free text we can't map, like "sesame". */
function allergensIn(phrase: string, strong: boolean): string[] {
  const full = normaliseAllergens([phrase]);
  if (full.tags.length) return [...full.tags, ...(strong ? full.custom.filter(okCustom) : [])];
  const last = phrase.trim().split(/\s+/).slice(-1)[0] ?? "";
  const one = normaliseAllergens([last]);
  if (one.tags.length) return one.tags;
  return strong ? full.custom.filter(okCustom) : [];
}
// Words that show a phrase is an instruction or filler, not an allergen ("keep it", "find me", "some more").
const NOT_ALLERGEN_WORDS = new Set(["keep", "it", "to", "get", "give", "show", "find", "want", "can", "you", "add", "order", "make", "me", "some", "just",
  "also", "only", "please", "now", "today", "dish", "dishes", "more", "something", "anything", "the", "a", "an", "is", "are", "be", "my", "your", "of",
  "have", "has", "had", "us", "we", "i", "no", "none", "any", "not"]); // "I have no allergies", "none of us have allergies"
const okCustom = (c: string) => !NOT_AN_ALLERGEN.has(c) && c.split(" ").length <= 2 && c.length >= 3
  && !c.split(" ").some((w) => NOT_ALLERGEN_WORDS.has(w));

// "no thanks, just paneer", "no problem": the "no" isn't about food at all.
const NOT_ABOUT_FOOD = new Set(["thanks", "thank", "problem", "problems", "worries", "rush", "hurry", "need", "way", "issue", "issues", "more", "idea", "clue", "worry"]);
const tagsOf = (item: string) => normaliseAllergens([item]).tags;

/**
 * Every allergen in a list.
 * - Avoid-lists ("no onions, peanuts or eggs", "I can't eat onions or dairy") skip foods that aren't allergens
 *   and keep reading; only exact allergen words count, so "no thanks, just paneer" adds nothing.
 * - Allergy lists ("allergic to sesame, mustard and milk") keep unknown single words as custom allergens, but
 *   stop at anything else: "allergic to eggs, paneer biryani please" gives egg, not "paneer biryani".
 */
function listAllergens(phrase: string, strong: boolean): string[] {
  const items = phrase.split(ITEM_SEP).map((x) => x.trim().replace(/^(?:no|not|without|avoid|any)\s+/, "")).filter(Boolean);
  if (!strong) {
    if (NOT_ABOUT_FOOD.has(items[0]?.split(" ")[0] ?? "")) return [];
    return [...new Set(items.flatMap(tagsOf))];
  }
  const out: string[] = [];
  for (const [k, item] of items.entries()) {
    const tags = tagsOf(item);
    if (tags.length) { out.push(...tags); continue; }
    if (k === 0) { const first = allergensIn(item, true); if (!first.length) break; out.push(...first); continue; }
    if (!item.includes(" ") && okCustom(item)) { out.push(item); continue; } // "sesame, mustard"
    break; // "paneer biryani please": the list ended
  }
  return out;
}

function readAllergies(text: string): { add: string[]; remove: string[]; others: string[] } {
  const add = new Set<string>();
  const remove = new Set<string>();
  const others = new Set<string>();
  let negatedBefore = false;
  for (const c of allergyClauses(text)) {
    const only = negatedBefore ? ONLY_TO.exec(c) : null;
    if (only) { listAllergens(only[1]!, true).forEach((a) => add.add(a)); continue; }
    if (NEGATED.test(c)) {
      negatedBefore = true;
      for (const m of c.matchAll(STRONG_AFTER)) listAllergens(m[1]!, true).forEach((a) => remove.add(a));
      continue;
    }
    const removal = REMOVE.map((re) => re.exec(c)).find(Boolean);
    if (removal) { listAllergens(removal[1]!, true).forEach((a) => remove.add(a)); continue; }
    const found = new Set<string>();
    for (const m of c.matchAll(STRONG_AFTER)) listAllergens(m[1]!, true).forEach((a) => found.add(a));
    for (const m of c.matchAll(STRONG_LIST)) listAllergens(m[1]!, true).forEach((a) => found.add(a));
    for (const m of c.matchAll(STRONG_BEFORE)) allergensIn(m[1]!, true).forEach((a) => found.add(a));
    for (const m of c.matchAll(WEAK_AFTER)) listAllergens(m[1]!, false).forEach((a) => found.add(a));
    for (const m of c.matchAll(WEAK_BEFORE)) allergensIn(m[1]!, false).forEach((a) => found.add(a));
    if (/\bvegan\b/.test(c) && !OTHER_FOR_ALLERGY.test(c)) { found.add("dairy"); found.add("egg"); }
    found.forEach((a) => add.add(a));
    if (OTHER_FOR_ALLERGY.test(c)) found.forEach((a) => others.add(a)); // applies to the order, said for someone else
  }
  return { add: [...add].sort(), remove: [...remove].sort(), others: [...others].sort() };
}

/** Allergens the user says to avoid in this message. */
export function statedAllergens(text: string): string[] {
  return readAllergies(text).add;
}

// ---------- the whole chat ----------

const textOf = (m: UIMessage) => m.parts.map((p) => (p.type === "text" ? p.text : "")).join(" ");

/** Did this assistant message place an order? (A refused place_order doesn't count.) */
function placedAnOrder(m: UIMessage): boolean {
  return m.parts.some((p) => {
    const t = p as unknown as { type: string; toolName?: string; state?: string; output?: { isError?: boolean; structuredContent?: { status?: string } } };
    return t.type === "dynamic-tool" && t.toolName === "place_order" && t.state === "output-available"
      && !t.output?.isError && t.output?.structuredContent?.status === "PLACED";
  });
}

export interface ChatState {
  limits: ChatLimits;
  /** Allergies the user asked to remove; they still apply until the next message says yes. */
  pendingRemoval: string[];
  /** Allergies removed by the latest user message (that "yes" answered this, not an order preview). */
  removedNow: string[];
  /** Allergies stated for someone else ("my daughter is allergic to milk"); they apply to this order too. */
  othersAllergens: string[];
}

export interface ChatOptions {
  vegOnly?: boolean;
  /** Allergies this chat already has from messages the page no longer keeps (see chat-memory.ts). */
  carried?: string[];
}

/** This chat's limits, read message by message (see the top of this file). Genie's own words never count. */
export function chatState(messages: UIMessage[], opts: ChatOptions = {}): ChatState {
  let diet: ChatDiet | undefined;
  let budget: number | undefined;
  const allergens = new Set<string>(opts.carried ?? []);
  const others = new Set<string>();
  let pending: string[] = [];
  let removedNow: string[] = [];
  for (const m of messages) {
    if (m.role === "assistant") {
      if (placedAnOrder(m)) { diet = undefined; budget = undefined; }
      continue;
    }
    if (m.role !== "user") continue;
    const text = textOf(m);
    removedNow = [];
    if (pending.length) {
      if (isApproval(text)) { pending.forEach((a) => allergens.delete(a)); removedNow = pending; }
      pending = [];
      if (removedNow.length) continue;
    }
    const w = withdrawnDiet(text);
    if (w === "all" || (w && w === diet)) diet = undefined;
    else diet = stricter(diet, statedDiet(text)); // "remove the veg only limit" must not re-add veg
    const cap = priceCapIn(text);
    if (cap !== undefined) budget = cap;
    else if (withdrawsPriceCap(text)) budget = undefined;
    const a = readAllergies(text);
    a.add.forEach((x) => allergens.add(x));
    a.others.forEach((x) => others.add(x));
    pending = a.remove.filter((x) => allergens.has(x) && !a.add.includes(x));
  }
  if (opts.vegOnly) diet = stricter(diet, "veg");
  return {
    limits: {
      ...(diet ? { diet } : {}),
      ...(allergens.size ? { allergens: [...allergens].sort() } : {}),
      ...(budget !== undefined ? { budget_inr: budget } : {}),
    },
    pendingRemoval: pending,
    removedNow,
    othersAllergens: [...others].filter((x) => allergens.has(x)).sort(),
  };
}

/** This chat's limits (see chatState). */
export function chatLimits(messages: UIMessage[], opts: ChatOptions = {}): ChatLimits {
  return chatState(messages, opts).limits;
}

export const hasLimits = (l: ChatLimits) => Boolean(l.diet || l.allergens?.length || l.budget_inr !== undefined);
