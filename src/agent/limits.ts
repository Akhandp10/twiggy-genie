// Price caps the user states in chat ("under 300", "below ₹250", "budget 500", "300 se kam"),
// read in code so they can't be forgotten by the model. Genie attaches the cap to every cart change
// as a this-order-only budget: the server then demands a second approval for anything above it.
import type { UIMessage } from "ai";

const MONEY = String.raw`(?:₹|rs\.?|inr)?\s*(\d{2,6})(?!\s*(?:min|mins|minutes|km|%|people|persons|portions|plates|pieces|x\b))`;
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
