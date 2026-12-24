// Shared test fixtures. Times are fixed so opening-hours checks are deterministic.
import { eq } from "drizzle-orm";
import { db } from "../src/db/client.js";
import { dishes, restaurants, users, type Diet, type User } from "../src/db/schema.js";
import { createEvalUser } from "../src/domain/users.js";
import { DomainError, type ErrorCode } from "../src/domain/errors.js";

/** A Date at the given Asia/Kolkata wall-clock time on 2026-12-23. */
export function ist(hhmm: string): Date {
  return new Date(`2026-12-23T${hhmm}:00+05:30`);
}
export const NOON = ist("12:00");

export async function makeUser(p: { diet?: Diet; allergens?: string[]; city?: string; budget?: number | null } = {}): Promise<User> {
  const { user } = await createEvalUser({ diet: p.diet ?? "nonveg", allergens: p.allergens ?? [], city: p.city ?? "Bengaluru", budget: p.budget ?? null });
  return user;
}

export async function reloadUser(id: string): Promise<User> {
  const [u] = await db.select().from(users).where(eq(users.id, id));
  return u!;
}

/**
 * A test-only restaurant in Bengaluru (always open) with dishes at prices chosen to hit exact totals.
 * Fees: total = subtotal + round(5% GST) + ₹30. So 1876 -> ₹2000 exactly, 1877 -> ₹2001.
 */
export const FX = { restaurant: "R900", r2000: "D9001", r2001: "D9002", unknownAllergens: "D9003", cheap: "D9004", eggDish: "D9005", peanutDish: "D9006", chicken: "D9007",
  soyDish: "D9008", dairyDish: "D9009", nutDish: "D9010", sesameDish: "D9011", mustardDish: "D9012" } as const;
export async function ensureFixtures() {
  await db.insert(restaurants).values({
    id: FX.restaurant, name: "Fixture Kitchen 900", city: "Bengaluru", cuisine: "Fixture", description: "Test restaurant.",
    // placed at the city centre, so it does not move the computed centre
    lat: 12.96801, lng: 77.5871, rating: 1, openMinute: 0, closeMinute: 0, isOpen: true, priceBand: 1,
  }).onConflictDoNothing();
  const base = { restaurantId: FX.restaurant, jainFriendly: false, spiceLevel: 1, prepMinutes: 10, rating: 1 } as const;
  await db.insert(dishes).values([
    { ...base, id: FX.r2000, name: "Fixture Feast A", vegType: "veg", allergens: [], priceInr: 1876 },
    { ...base, id: FX.r2001, name: "Fixture Feast B", vegType: "veg", allergens: [], priceInr: 1877 },
    { ...base, id: FX.unknownAllergens, name: "Fixture Mystery Curry", vegType: "veg", allergens: null, priceInr: 150 },
    { ...base, id: FX.cheap, name: "Fixture Khichdi", vegType: "veg", allergens: [], priceInr: 100 },
    { ...base, id: FX.eggDish, name: "Fixture Omelette", vegType: "egg", allergens: ["egg"], priceInr: 120 },
    { ...base, id: FX.peanutDish, name: "Fixture Peanut Salad", vegType: "veg", allergens: ["peanut"], priceInr: 140 },
    { ...base, id: FX.chicken, name: "Fixture Chicken Bowl", vegType: "nonveg", allergens: [], priceInr: 160 },
    // One dish per allergen, for end-to-end allergy tests. Sesame and mustard have no tag: matched by name.
    { ...base, id: FX.soyDish, name: "Fixture Soy Chunks", vegType: "veg", allergens: ["soy"], priceInr: 110 },
    { ...base, id: FX.dairyDish, name: "Fixture Milk Pudding", vegType: "veg", allergens: ["dairy"], priceInr: 110 },
    { ...base, id: FX.nutDish, name: "Fixture Cashew Curry", vegType: "veg", allergens: ["tree_nut"], priceInr: 110 },
    { ...base, id: FX.sesameDish, name: "Fixture Sesame Noodles", vegType: "veg", allergens: [], priceInr: 110 },
    { ...base, id: FX.mustardDish, name: "Fixture Mustard Greens", vegType: "veg", allergens: [], priceInr: 110 },
  ]).onConflictDoNothing();
}

export async function setRestaurantOpen(id: string, isOpen: boolean) {
  await db.update(restaurants).set({ isOpen }).where(eq(restaurants.id, id));
}

/** Asserts that `p` rejects with a DomainError of this code, and returns it. */
export async function expectCode(p: Promise<unknown>, code: ErrorCode): Promise<DomainError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof DomainError && e.code === code) return e;
    throw new Error(`expected ${code}, got ${e instanceof DomainError ? e.code : String(e)}`);
  }
  throw new Error(`expected ${code}, but it succeeded`);
}
