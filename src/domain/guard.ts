// The safety rules, in one place. Search, add_to_cart, preview_order and place_order all call these.
import type { Cart, Diet, Dish, Restaurant, User } from "../db/schema.js";
import { effectiveAllergens, normaliseAllergens, textMentions } from "./allergens.js";
import { dietViolation, stricterDiet } from "./diet.js";
import { DomainError } from "./errors.js";
import { takesOrders } from "./hours.js";

/** Everything the user may not be served, after merging profile, cart limits and request limits. */
export interface Constraints {
  diet: Diet;
  allergens: string[];
  customAllergens: string[];
  budgetInr: number | null;
}

/** Per-order limits a request may add. They can only tighten. */
export interface Limits {
  diet?: Diet | undefined;
  allergens?: string[] | undefined;
  budget_inr?: number | undefined;
}

export interface CartLimits {
  dietOverride: Diet | null;
  extraAllergens: string[];
  extraCustomAllergens: string[];
  budgetInr: number | null;
}

const minBudget = (a: number | null, b: number | null | undefined) =>
  b === null || b === undefined ? a : a === null ? b : Math.min(a, b);

export function constraintsFor(user: User, cart?: CartLimits | null, limits?: Limits): Constraints {
  const extra = normaliseAllergens(limits?.allergens ?? []);
  return {
    diet: stricterDiet(stricterDiet(user.diet, cart?.dietOverride), limits?.diet),
    allergens: [...new Set([...user.allergens, ...(cart?.extraAllergens ?? []), ...extra.tags])].sort(),
    customAllergens: [...new Set([...user.customAllergens, ...(cart?.extraCustomAllergens ?? []), ...extra.custom])].sort(),
    budgetInr: minBudget(minBudget(user.budgetInr, cart?.budgetInr), limits?.budget_inr),
  };
}

const NO_LIMITS: CartLimits = { dietOverride: null, extraAllergens: [], extraCustomAllergens: [], budgetInr: null };

/** Both sets together: the stricter diet, every allergen, the lower budget. Neither can loosen the other. */
export function combineLimits(a: CartLimits, b: CartLimits): CartLimits {
  const diet = stricterDiet(a.dietOverride ?? "nonveg", b.dietOverride);
  return {
    dietOverride: diet === "nonveg" ? null : diet,
    extraAllergens: [...new Set([...a.extraAllergens, ...b.extraAllergens])].sort(),
    extraCustomAllergens: [...new Set([...a.extraCustomAllergens, ...b.extraCustomAllergens])].sort(),
    budgetInr: minBudget(a.budgetInr, b.budgetInr),
  };
}

/** Limits an MCP client (or the REST limits field) set on this order. Tighten-only; dropped when the cart empties. */
export const clientLimitsOf = (c: Cart | null | undefined): CartLimits => (c ? {
  dietOverride: c.dietOverride ?? null, extraAllergens: c.extraAllergens, extraCustomAllergens: c.extraCustomAllergens, budgetInr: c.budgetInr ?? null,
} : NO_LIMITS);

/** Limits from the current Genie chat. Replaced as a whole each turn. */
export const chatLimitsOf = (c: Cart | null | undefined): CartLimits => (c ? {
  dietOverride: c.chatDiet ?? null, extraAllergens: c.chatAllergens, extraCustomAllergens: c.chatCustomAllergens, budgetInr: c.chatBudgetInr ?? null,
} : NO_LIMITS);

/** Everything the cart adds to the profile: the client's limits and the chat's, combined. */
export const limitsOf = (c: Cart | null | undefined): CartLimits => combineLimits(clientLimitsOf(c), chatLimitsOf(c));

/** Chat limits as stored: diet (never nonveg), allergens split into tags and free text, budget. */
export function chatLimitsFrom(limits: Limits): CartLimits {
  const a = normaliseAllergens(limits.allergens ?? []);
  return {
    dietOverride: limits.diet && limits.diet !== "nonveg" ? limits.diet : null,
    extraAllergens: [...new Set(a.tags)].sort(), extraCustomAllergens: [...new Set(a.custom)].sort(),
    budgetInr: limits.budget_inr ?? null,
  };
}

/** Cart limits after applying a request's limits: union of allergens, stricter diet, lower budget. */
export function tightenCartLimits(cart: CartLimits, limits?: Limits): CartLimits {
  if (!limits) return cart;
  const extra = normaliseAllergens(limits.allergens ?? []);
  const diet = limits.diet ? stricterDiet(cart.dietOverride ?? "nonveg", limits.diet) : cart.dietOverride;
  return {
    dietOverride: diet === "nonveg" ? null : diet,
    extraAllergens: [...new Set([...cart.extraAllergens, ...extra.tags])].sort(),
    extraCustomAllergens: [...new Set([...cart.extraCustomAllergens, ...extra.custom])].sort(),
    budgetInr: minBudget(cart.budgetInr, limits.budget_inr),
  };
}

export type ViolationCode = "DIET_CONFLICT" | "ALLERGEN_CONFLICT" | "ALLERGEN_DATA_MISSING";
export interface Violation { code: ViolationCode; message: string }

/** Diet and allergen problems with one dish; empty when it is safe for these constraints. */
export function dishViolations(dish: Pick<Dish, "name" | "vegType" | "jainFriendly" | "allergens">, c: Constraints): Violation[] {
  const out: Violation[] = [];
  const diet = dietViolation(c.diet, dish);
  if (diet) out.push({ code: "DIET_CONFLICT", message: `${dish.name} ${diet} (${c.diet}).` });

  const hasAllergies = c.allergens.length > 0 || c.customAllergens.length > 0;
  const tags = effectiveAllergens(dish);
  if (tags === null) {
    if (hasAllergies) out.push({ code: "ALLERGEN_DATA_MISSING", message: `${dish.name} has no allergen information, so we can't confirm it is safe for your allergies.` });
  } else {
    const hit = c.allergens.filter((a) => tags.includes(a));
    if (hit.length) out.push({ code: "ALLERGEN_CONFLICT", message: `${dish.name} contains ${hit.join(", ")}, which you are allergic to.` });
  }
  const textHit = c.customAllergens.filter((a) => textMentions(dish.name, a));
  if (textHit.length) out.push({ code: "ALLERGEN_CONFLICT", message: `${dish.name} mentions ${textHit.join(", ")}, which you are allergic to.` });
  return out;
}

/** Allergens we cannot check against tags, so every result carries a warning about them. */
export function unverifiableWarning(c: Constraints): string | null {
  if (!c.customAllergens.length) return null;
  return `We can't fully verify "${c.customAllergens.join('", "')}": the menu data has no tag for it, so we only checked dish names. Please confirm with the restaurant.`;
}

const NEXT_STEP: Record<ViolationCode, string> = {
  DIET_CONFLICT: "Choose a dish that fits the diet. search_restaurants only returns dishes that fit; the profile diet can only be changed on the profile page.",
  ALLERGEN_CONFLICT: "Choose a different dish. search_restaurants already hides dishes with the user's allergens.",
  ALLERGEN_DATA_MISSING: "Choose a dish with allergen information. search_restaurants only returns dishes that are known to be safe.",
};

/**
 * Throws if this user may not order this dish right now. Order of checks: city, diet/allergens, open.
 * Safety comes before the open check, so an allergen trap is reported as such even at a closed restaurant.
 */
export function assertOrderable(dish: Dish, restaurant: Restaurant, user: User, c: Constraints, now: Date): void {
  if (restaurant.city.toLowerCase() !== (user.city ?? "").toLowerCase()) {
    throw new DomainError("RESTAURANT_NOT_IN_CITY", `${restaurant.name} is in ${restaurant.city}, but your delivery address is in ${user.city ?? "no city"}.`,
      "Search again: search_restaurants only returns restaurants in the user's city.", { restaurant_id: restaurant.id, restaurant_city: restaurant.city, user_city: user.city });
  }
  const [v] = dishViolations(dish, c);
  if (v) throw new DomainError(v.code, v.message, NEXT_STEP[v.code], { dish_id: dish.id, diet: c.diet, allergens: c.allergens });
  if (!takesOrders(restaurant)) {
    throw new DomainError("RESTAURANT_CLOSED", `${restaurant.name} is marked closed, so it can't take orders.`,
      "Pick a dish from another restaurant; search_restaurants only returns restaurants taking orders.", { restaurant_id: restaurant.id });
  }
}
