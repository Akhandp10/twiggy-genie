// Limits the user states in chat, read in code so the model can't forget them:
// - price caps ("under 300", "below ₹250", "budget 500", "300 se kam") become this order's budget;
// - diets ("veg only", "jain", "no meat") and allergies ("allergic to peanuts", "no dairy", "gluten-free")
//   become this order's diet and extra allergens.
// Genie stores them on the cart at the start of each turn and attaches them to its cart changes; the web
// app sends the same limits (plus the Veg only switch) with the dish cards' + Add and stepper. They can
// only tighten the profile: the server takes the stricter diet, the union of allergens, the lower budget.
// Pure (no server imports), so the browser bundle uses this exact code too.
import type { UIMessage } from "ai";
import { normaliseAllergens } from "../domain/allergens.js";

// A number that is a count, a time, a distance or a nutrient, not money: "within 100 minutes", "max 10 items",
// "under 500 calories". (?!\d) stops the regex from backtracking "100 minutes" into a cap of "10".
const NOT_MONEY = String.raw`(?:min|mins|minutes?|hrs?|hours?|km|kms|kilometers?|m\b|%|people|persons?|pax|portions?|plates?|pieces?|pcs|items?|dishes|dish|servings?|x\b|cal|cals|calories|kcal|g\b|gm|gms|grams?|kg|kgs|ml|litres?|liters?|stars?)`;
const MONEY = String.raw`(?:₹|rs\.?|inr)?\s*(\d{2,6})(?!\d)(?!\s*` + NOT_MONEY + ")";
const PATTERNS = [
  new RegExp(String.raw`\b(?:under|below|less than|max(?:imum)?|at most|upto|up to|within|not more than|budget(?: of| is)?)\s*` + MONEY, "i"),
  new RegExp(MONEY + String.raw`\s*(?:se kam|tak|ke andar|or less|max)\b`, "i"),
];

/** The cap in one message, if any. */
export function priceCapIn(text: string): number | undefined {
  const plain = text.toLowerCase().replace(/(\d),(?=\d{2,3}\b)/g, "$1"); // "₹1,000" and "₹1,00,000"
  for (const re of PATTERNS) {
    const m = re.exec(plain);
    if (m?.[1]) return Number(m[1]);
  }
  return undefined;
}

/** The most recent cap the user stated in this chat (a later "up to 500" replaces "under 300"). */
export function statedPriceCap(messages: UIMessage[]): number | undefined {
  for (const m of [...messages].reverse()) {
    if (m.role !== "user") continue;
    const cap = priceCapIn(m.parts.map((p) => (p.type === "text" ? p.text : "")).join(" "));
    if (cap !== undefined) return cap;
  }
  return undefined;
}

export type ChatDiet = "eggetarian" | "veg" | "jain";
export interface ChatLimits { diet?: ChatDiet; allergens?: string[]; budget_inr?: number }

const DIET_RANK: Record<ChatDiet, number> = { eggetarian: 1, veg: 2, jain: 3 };
const stricter = (a: ChatDiet | undefined, b: ChatDiet | undefined) => (!a ? b : !b ? a : DIET_RANK[b] > DIET_RANK[a] ? b : a);

/** A diet the user asks for in this message, if any. "non-veg" and "not vegetarian" are not veg. */
export function statedDiet(text: string): ChatDiet | undefined {
  const t = ` ${text.toLowerCase()} `;
  if (/\bjain\b/.test(t)) return "jain";
  if (/\bno non[\s-]?veg/.test(t) || /\bvegan\b/.test(t)) return "veg";
  const rest = t.replace(/\b(?:non[\s-]?veg(?:etarian)?|not (?:a )?veg(?:etarian)?)\b/g, " ");
  if (/\b(?:veg|vegetarian|veggie|shakahari)\b/.test(rest) || /\bno (?:meat|chicken|fish|mutton)\b/.test(rest)) return "veg";
  if (/\beggetarian\b/.test(rest)) return "eggetarian";
  return undefined;
}

// "allergic to X", "no X", "without X", "avoid X", "can't have X" ... up to the end of the clause.
const AFTER = /\b(?:allergic to|allerg(?:y|ies) to|avoid|without|no|free of|can'?t have|cannot have|can not have|don'?t eat|do not eat)\s+([a-z][a-z /&+,'-]*?)(?=\s*(?:[.!?;:]|\bplease\b|\btoday\b|\bin it\b|\bfor\b|\bunder\b|\bbelow\b|\bwithin\b|$))/g;
// "gluten allergy", "gluten-free", "lactose intolerant", Hinglish "peanut se allergy"
const BEFORE = /\b([a-z]+(?: [a-z]+)?)(?:\s+se)?[\s-]+(?:allergy|allergic|free|intoleran(?:t|ce))\b/g;

/** Allergen tags the user says to avoid in this message. Only words we can map count ("no rush" is ignored). */
export function statedAllergens(text: string): string[] {
  const t = text.toLowerCase().replace(/[’]/g, "'");
  const phrases = [...t.matchAll(AFTER), ...t.matchAll(BEFORE)].map((m) => m[1]!);
  // keep only the last word or two of a BEFORE match ("I have a gluten" -> "gluten") by trying both
  const candidates = phrases.flatMap((p) => [p, p.split(" ").slice(-1)[0]!]);
  const tags = new Set<string>();
  for (const c of candidates) normaliseAllergens([c]).tags.forEach((tag) => tags.add(tag));
  if (/\bvegan\b/.test(t)) { tags.add("dairy"); tags.add("egg"); }
  return [...tags].sort();
}

const userTexts = (messages: UIMessage[]) => messages.filter((m) => m.role === "user")
  .map((m) => m.parts.map((p) => (p.type === "text" ? p.text : "")).join(" "));

/**
 * This order's limits from the whole chat: the strictest diet and every allergen the user stated
 * (they only add up), the latest price cap, and the Veg only switch. Genie's own words never count.
 */
export function chatLimits(messages: UIMessage[], opts: { vegOnly?: boolean } = {}): ChatLimits {
  let diet: ChatDiet | undefined = opts.vegOnly ? "veg" : undefined;
  const allergens = new Set<string>();
  for (const text of userTexts(messages)) {
    diet = stricter(diet, statedDiet(text));
    statedAllergens(text).forEach((a) => allergens.add(a));
  }
  const budget = statedPriceCap(messages);
  return {
    ...(diet ? { diet } : {}),
    ...(allergens.size ? { allergens: [...allergens].sort() } : {}),
    ...(budget !== undefined ? { budget_inr: budget } : {}),
  };
}

export const hasLimits = (l: ChatLimits) => Boolean(l.diet || l.allergens?.length || l.budget_inr !== undefined);
