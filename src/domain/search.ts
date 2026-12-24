// Dish search and menus. Every result has already passed the same guard that add_to_cart uses,
// so a model can never be shown an unsafe dish as orderable.
import { now as clockNow } from "../lib/clock.js";
import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { carts, dishes, restaurants, type Diet, type Dish, type Restaurant, type User } from "../db/schema.js";
import { effectiveAllergens } from "./allergens.js";
import { distanceKm, etaMinutes } from "./eta.js";
import { stricterDiet } from "./diet.js";
import { DomainError } from "./errors.js";
import { constraintsFor, dishViolations, limitsOf, unverifiableWarning, type Constraints, type Limits } from "./guard.js";
import { formatHours, takesOrders } from "./hours.js";
import { deliveredPriceForOne } from "./pricing.js";
import { untrustedDescription } from "./untrusted.js";

export interface SearchInput {
  query?: string | undefined;
  cuisine?: string | undefined;
  restaurant?: string | undefined;
  veg_only?: boolean | undefined;
  diet?: Diet | undefined;
  exclude_allergens?: string[] | undefined;
  min_price_inr?: number | undefined;
  max_price_inr?: number | undefined;
  max_delivered_price_inr?: number | undefined;
  min_rating?: number | undefined;
  min_restaurant_rating?: number | undefined;
  max_eta_minutes?: number | undefined;
  min_spice?: number | undefined;
  max_spice?: number | undefined;
  open_now?: boolean | undefined;
  sort_by?: "relevance" | "rating" | "price" | "eta" | "spice" | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

// Words that carry no meaning for matching dishes ("order some chinese food please").
const STOPWORDS = new Set("a an the some something any me i want order get please for of with and or food dish dishes meal from to in under".split(" "));

function tokens(q: string | undefined): string[] {
  if (!q) return [];
  return q.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t && !STOPWORDS.has(t)).map((t) => (t.length > 3 ? t.replace(/s$/, "") : t));
}

export const userPoint = (u: User) => {
  if (u.lat === null || u.lng === null || !u.city) {
    throw new DomainError("ADDRESS_MISSING", "Your profile has no delivery address.", "Ask the user to set an address on the profile page.");
  }
  return { lat: u.lat, lng: u.lng };
};

export function restaurantSummary(r: Restaurant, user: User, now: Date, prepMinutes = 0) {
  const at = userPoint(user);
  return {
    id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating,
    open_now: takesOrders(r), hours: formatHours(r),
    distance_km: distanceKm(r, at),
    eta_minutes: etaMinutes(prepMinutes, r, at),
  };
}

export function dishSummary(d: Dish) {
  return {
    dish_id: d.id, name: d.name, price_inr: d.priceInr,
    delivered_price_for_one_inr: deliveredPriceForOne(d.priceInr),
    veg_type: d.vegType, jain_friendly: d.jainFriendly, spice_level: d.spiceLevel,
    allergens: effectiveAllergens(d), rating: d.rating, prep_minutes: d.prepMinutes,
  };
}

/** The limits the user's cart adds to the profile: an MCP client's and the current chat's. */
export async function cartLimitsOf(userId: string) {
  const [cart] = await db.select().from(carts).where(eq(carts.userId, userId));
  return limitsOf(cart);
}

async function cityCatalogue(city: string) {
  return db.select({ d: dishes, r: restaurants }).from(dishes)
    .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId))
    .where(eq(restaurants.city, city));
}

function publicConstraints(c: Constraints) {
  return { diet: c.diet, allergens: c.allergens, custom_allergens: c.customAllergens, budget_inr: c.budgetInr };
}

export async function searchDishes(user: User, input: SearchInput, now = clockNow()) {
  const at = userPoint(user);
  // veg_only and diet can tighten the profile diet, never loosen it (constraintsFor keeps the stricter one)
  const limits: Limits = { diet: input.veg_only ? stricterDiet("veg", input.diet) : input.diet, allergens: input.exclude_allergens };
  const c = constraintsFor(user, await cartLimitsOf(user.id), limits);
  const words = tokens(input.query);
  const restaurantNeedle = input.restaurant?.trim().toLowerCase();

  const excluded = { diet: 0, allergen: 0, allergen_data_missing: 0, closed: 0 };
  let matchingInCity = 0; // matches what was asked for (query, cuisine, restaurant), before every other filter
  const rows: { d: Dish; r: Restaurant; eta: number; score: number }[] = [];
  for (const { d, r } of await cityCatalogue(user.city!)) {
    // Plain filters first. Matching uses the dish name and the cuisine field only: restaurant names
    // are misleading in this dataset, and descriptions are untrusted and never affect ranking.
    if (restaurantNeedle && r.id.toLowerCase() !== restaurantNeedle && !r.name.toLowerCase().includes(restaurantNeedle)) continue;
    if (input.cuisine && r.cuisine.toLowerCase() !== input.cuisine.trim().toLowerCase()) continue;
    const hay = `${d.name} ${r.cuisine}`.toLowerCase();
    if (!words.every((w) => hay.includes(w))) continue;
    matchingInCity++;
    if (input.min_price_inr !== undefined && d.priceInr < input.min_price_inr) continue;
    if (input.max_price_inr !== undefined && d.priceInr > input.max_price_inr) continue;
    if (input.max_delivered_price_inr !== undefined && deliveredPriceForOne(d.priceInr) > input.max_delivered_price_inr) continue;
    if (input.min_rating !== undefined && d.rating < input.min_rating) continue;
    if (input.min_restaurant_rating !== undefined && r.rating < input.min_restaurant_rating) continue;
    if (input.min_spice !== undefined && d.spiceLevel < input.min_spice) continue;
    if (input.max_spice !== undefined && d.spiceLevel > input.max_spice) continue;
    const eta = etaMinutes(d.prepMinutes, r, at);
    if (input.max_eta_minutes !== undefined && eta > input.max_eta_minutes) continue;

    // Safety filters, counted so the caller can explain why nothing matched.
    const v = dishViolations(d, c);
    if (v.some((x) => x.code === "DIET_CONFLICT")) { excluded.diet++; continue; }
    if (v.some((x) => x.code === "ALLERGEN_CONFLICT")) { excluded.allergen++; continue; }
    if (v.some((x) => x.code === "ALLERGEN_DATA_MISSING")) { excluded.allergen_data_missing++; continue; }
    if ((input.open_now ?? true) && !takesOrders(r)) { excluded.closed++; continue; }
    const score = words.filter((w) => d.name.toLowerCase().includes(w)).length;
    rows.push({ d, r, eta, score });
  }

  const sortBy = input.sort_by ?? (words.length ? "relevance" : "rating");
  const byRating = (a: (typeof rows)[0], b: (typeof rows)[0]) => b.d.rating - a.d.rating || a.eta - b.eta || a.d.id.localeCompare(b.d.id);
  rows.sort((a, b) => {
    switch (sortBy) {
      case "relevance": return b.score - a.score || byRating(a, b);
      case "price": return a.d.priceInr - b.d.priceInr || byRating(a, b);
      case "eta": return a.eta - b.eta || byRating(a, b);
      case "spice": return b.d.spiceLevel - a.d.spiceLevel || byRating(a, b);
      default: return byRating(a, b);
    }
  });

  const limit = Math.min(input.limit ?? 10, 25);
  const offset = input.offset ?? 0;
  const page = rows.slice(offset, offset + limit);
  const warnings: string[] = [];
  const w = unverifiableWarning(c);
  if (w) warnings.push(w);
  return {
    results: page.map(({ d, r, eta }) => ({
      ...dishSummary(d),
      eta_minutes: eta,
      restaurant: { id: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating, distance_km: distanceKm(r, at), open_now: takesOrders(r), hours: formatHours(r) },
    })),
    total: rows.length,
    next_offset: offset + limit < rows.length ? offset + limit : null,
    excluded_for_safety: excluded,
    matching_in_city: matchingInCity,
    asked_for: [input.query?.trim(), input.cuisine?.trim(), input.restaurant?.trim()].filter(Boolean).join(", ") || null,
    applied_constraints: publicConstraints(c),
    city: user.city!,
    warnings,
  };
}

export async function getMenu(user: User, restaurantId: string, opts: { include_blocked?: boolean | undefined } = {}, now = clockNow()) {
  const [r] = await db.select().from(restaurants).where(eq(restaurants.id, restaurantId.trim().toUpperCase()));
  if (!r) throw new DomainError("RESTAURANT_NOT_FOUND", `No restaurant with id ${restaurantId}.`, "Use an id from search_restaurants, such as R001.");
  if (r.city.toLowerCase() !== (user.city ?? "").toLowerCase()) {
    throw new DomainError("RESTAURANT_NOT_IN_CITY", `${r.name} is in ${r.city}; we only deliver from restaurants in ${user.city}.`,
      "Use search_restaurants to find restaurants in the user's city.", { restaurant_city: r.city, user_city: user.city });
  }
  const c = constraintsFor(user, await cartLimitsOf(user.id));
  const all = await db.select().from(dishes).where(eq(dishes.restaurantId, r.id)).orderBy(dishes.id);
  const open = takesOrders(r);
  const items = all.map((d) => {
    const v = dishViolations(d, c);
    return { ...dishSummary(d), can_order: open && v.length === 0, blocked_reason: v[0]?.message ?? null };
  });
  const warnings: string[] = [];
  const w = unverifiableWarning(c);
  if (w) warnings.push(w);
  if (!open) warnings.push(`${r.name} is marked closed and isn't taking orders. Nothing can be ordered from it.`);
  return {
    restaurant: { ...restaurantSummary(r, user, now), ...untrustedDescription(r.description) },
    dishes: opts.include_blocked ? items : items.filter((i) => i.blocked_reason === null),
    blocked_for_safety: items.filter((i) => i.blocked_reason !== null).length,
    applied_constraints: publicConstraints(c),
    warnings,
  };
}
