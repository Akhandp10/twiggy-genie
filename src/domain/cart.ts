// The cart: one per user, dishes from one restaurant only. Every write locks the cart row.
import { now as clockNow } from "../lib/clock.js";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, type Db, type Tx } from "../db/client.js";
import { cartItems, carts, dishes, restaurants, users, type Cart, type Dish, type Restaurant, type User } from "../db/schema.js";
import { DomainError } from "./errors.js";
import { etaMinutes } from "./eta.js";
import { assertOrderable, chatLimitsFrom, chatLimitsOf, clientLimitsOf, combineLimits, constraintsFor, dishViolations, limitsOf, tightenCartLimits, unverifiableWarning, type CartLimits, type Limits } from "./guard.js";
import { takesOrders } from "./hours.js";
import { priceLines, reconfirmReasons } from "./pricing.js";
import { dishSummary, restaurantSummary, userPoint } from "./search.js";

export const MAX_QUANTITY_PER_ITEM = 50;

export interface CartLine { d: Dish; r: Restaurant; quantity: number; eaters: string[] }

/** Creates the cart row if needed and locks it until the transaction ends. */
export async function lockCart(tx: Tx, userId: string): Promise<Cart> {
  await tx.insert(carts).values({ userId }).onConflictDoNothing();
  const [cart] = await tx.select().from(carts).where(eq(carts.userId, userId)).for("update");
  return cart!;
}

export async function loadLines(ex: Db | Tx, userId: string): Promise<CartLine[]> {
  const rows = await ex.select({ d: dishes, r: restaurants, quantity: cartItems.quantity, eaters: cartItems.eaters }).from(cartItems)
    .innerJoin(dishes, eq(dishes.id, cartItems.dishId))
    .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId))
    .where(eq(cartItems.userId, userId))
    .orderBy(cartItems.addedAt, cartItems.dishId);
  return rows;
}

/** Fresh profiles of everyone (other than the owner) that cart lines are for. */
export async function loadEaters(ex: Db | Tx, lines: { eaters: string[] }[]): Promise<Map<string, User>> {
  const ids = [...new Set(lines.flatMap((l) => l.eaters))];
  if (!ids.length) return new Map();
  return new Map((await ex.select().from(users).where(inArray(users.id, ids))).map((u) => [u.id, u]));
}

/** Who a line is for: the owner if nobody is listed. People whose account is gone are dropped. */
export function eatersOf(line: { eaters: string[] }, owner: User, members: Map<string, User>): User[] {
  const people = line.eaters.flatMap((id) => (id === owner.id ? [owner] : members.has(id) ? [members.get(id)!] : []));
  return people.length ? people : [owner];
}

/**
 * The guard for one cart line: city and hours from the owner (it's delivered to the owner), diet and
 * allergens from every person the line is for. The owner's per-order limits apply only to the owner.
 */
export function assertLineOrderable(d: Dish, r: Restaurant, owner: User, cartLimits: CartLimits, eaters: User[], now: Date): void {
  for (const person of eaters) {
    const c = person.id === owner.id ? constraintsFor(owner, cartLimits) : constraintsFor(person);
    try {
      assertOrderable(d, r, owner, c, now);
    } catch (e) {
      if (e instanceof DomainError && person.id !== owner.id && (e.code === "DIET_CONFLICT" || e.code.startsWith("ALLERGEN"))) {
        throw new DomainError(e.code, `For ${person.name ?? "a group member"}: ${e.message}`, e.nextStep, { ...e.details, for_user: person.name ?? person.id });
      }
      throw e;
    }
  }
}

/** Problems with one line, for every person it is for (used by view_cart). */
export function lineViolations(d: Dish, owner: User, cartLimits: CartLimits, eaters: User[]): string[] {
  return eaters.flatMap((person) => {
    const c = person.id === owner.id ? constraintsFor(owner, cartLimits) : constraintsFor(person);
    return dishViolations(d, c).map((v) => (person.id === owner.id ? v.message : `For ${person.name ?? "a group member"}: ${v.message}`));
  });
}

export { limitsOf };

/**
 * Empties the cart and drops the limits an MCP client set on it. The chat's limits stay: they belong to the
 * chat, and Genie replaces them on its next turn. Bumps the version, so old confirmation ids die.
 */
export async function resetCart(tx: Tx, userId: string): Promise<void> {
  await tx.delete(cartItems).where(eq(cartItems.userId, userId));
  await tx.update(carts).set({
    restaurantId: null, extraAllergens: [], extraCustomAllergens: [], dietOverride: null, budgetInr: null,
    version: sql`${carts.version} + 1`, updatedAt: new Date(),
  }).where(eq(carts.userId, userId));
}

/** The cart as the user and any assistant should see it, including active constraints and problems. */
export async function viewCart(user: User, now = clockNow()) {
  const [cart] = await db.select().from(carts).where(eq(carts.userId, user.id));
  const lines = await loadLines(db, user.id);
  const members = await loadEaters(db, lines);
  const c = constraintsFor(user, limitsOf(cart));
  const totals = priceLines(lines.map((l) => ({ unitPriceInr: l.d.priceInr, quantity: l.quantity })));
  const r = lines[0]?.r ?? null;
  const maxPrep = Math.max(0, ...lines.map((l) => l.d.prepMinutes));
  const issues: { dish_id: string; message: string }[] = [];
  for (const l of lines) {
    for (const message of lineViolations(l.d, user, limitsOf(cart), eatersOf(l, user, members))) issues.push({ dish_id: l.d.id, message });
  }
  if (r && !takesOrders(r)) issues.push({ dish_id: lines[0]!.d.id, message: `${r.name} is marked closed and isn't taking orders; this cart can't be ordered.` });
  const reasons = lines.length ? reconfirmReasons(totals.totalInr, c.budgetInr) : [];
  const warnings: string[] = [];
  const w = unverifiableWarning(c);
  if (w) warnings.push(w);
  return {
    restaurant: r ? restaurantSummary(r, user, now, maxPrep) : null,
    items: lines.map((l) => ({
      ...dishSummary(l.d), quantity: l.quantity, line_total_inr: l.d.priceInr * l.quantity,
      // Group orders: names of the other people this line is for (empty for your own dishes).
      shared_with: eatersOf(l, user, members).filter((u) => u.id !== user.id).map((u) => u.name ?? "group member"),
    })),
    item_count: lines.reduce((s, l) => s + l.quantity, 0),
    subtotal_inr: totals.subtotalInr, gst_inr: totals.gstInr, delivery_fee_inr: totals.deliveryFeeInr, total_inr: totals.totalInr,
    eta_minutes: r ? etaMinutes(maxPrep, r, userPoint(user)) : null,
    active_constraints: {
      diet: c.diet, allergens: c.allergens, custom_allergens: c.customAllergens, budget_inr: c.budgetInr,
      profile: { diet: user.diet, allergens: user.allergens, custom_allergens: user.customAllergens, budget_inr: user.budgetInr },
      this_order_only: {
        diet: cart?.dietOverride ?? null, allergens: [...(cart?.extraAllergens ?? []), ...(cart?.extraCustomAllergens ?? [])], budget_inr: cart?.budgetInr ?? null,
      },
    },
    needs_second_approval: reasons.length > 0,
    second_approval_reasons: reasons,
    delivery_address: { line: user.addressLine, city: user.city },
    issues,
    warnings,
  };
}

export async function findDish(tx: Tx, dishId: string) {
  const [row] = await tx.select({ d: dishes, r: restaurants }).from(dishes)
    .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId))
    .where(eq(dishes.id, dishId.trim().toUpperCase()));
  if (!row) throw new DomainError("DISH_NOT_FOUND", `No dish with id ${dishId}.`, "Use a dish_id from search_restaurants or get_menu, such as D0001.");
  return row;
}

export interface AddInput { dish_id: string; quantity?: number | undefined; limits?: Limits | undefined }

/** Adds `quantity` (default 1) to whatever is already in the cart for this dish. */
export async function addToCart(user: User, input: AddInput, now = clockNow()) {
  const quantity = input.quantity ?? 1;
  await db.transaction(async (tx) => {
    const cart = await lockCart(tx, user.id);
    const { d, r } = await findDish(tx, input.dish_id);
    const newLimits = tightenCartLimits(clientLimitsOf(cart), input.limits); // stored: the client's own set only
    assertOrderable(d, r, user, constraintsFor(user, combineLimits(newLimits, chatLimitsOf(cart))), now);

    if (cart.restaurantId && cart.restaurantId !== r.id) {
      const [current] = await tx.select({ name: restaurants.name }).from(restaurants).where(eq(restaurants.id, cart.restaurantId));
      throw new DomainError("CART_RESTAURANT_CONFLICT",
        `The cart already has dishes from ${current?.name ?? cart.restaurantId}. A cart can only hold dishes from one restaurant.`,
        "Ask the user whether to keep the current cart or empty it (clear_cart) before adding from another restaurant. The cart was not changed.",
        { cart_restaurant_id: cart.restaurantId, cart_restaurant_name: current?.name, requested_restaurant_id: r.id });
    }
    const [existing] = await tx.select().from(cartItems).where(and(eq(cartItems.userId, user.id), eq(cartItems.dishId, d.id)));
    const newQty = (existing?.quantity ?? 0) + quantity;
    if (newQty > MAX_QUANTITY_PER_ITEM) {
      throw new DomainError("QUANTITY_LIMIT", `At most ${MAX_QUANTITY_PER_ITEM} of one dish per order.`, "Use a smaller quantity.");
    }
    // If group members already have this dish, the owner joins that line (and was checked above).
    const eaters = existing?.eaters.length && !existing.eaters.includes(user.id) ? [...existing.eaters, user.id] : (existing?.eaters ?? []);
    await tx.insert(cartItems).values({ userId: user.id, dishId: d.id, quantity: newQty, eaters })
      .onConflictDoUpdate({ target: [cartItems.userId, cartItems.dishId], set: { quantity: newQty, eaters } });
    await tx.update(carts).set({ restaurantId: r.id, ...newLimits, version: sql`${carts.version} + 1`, updatedAt: now })
      .where(eq(carts.userId, user.id));
  });
  return viewCart(user, now);
}

export interface UpdateInput { dish_id: string; quantity: number; limits?: Limits | undefined }

/** Sets the quantity of a dish already in the cart; 0 removes it. */
export async function updateCartItem(user: User, input: UpdateInput, now = clockNow()) {
  await db.transaction(async (tx) => {
    const cart = await lockCart(tx, user.id);
    const dishId = input.dish_id.trim().toUpperCase();
    const [existing] = await tx.select().from(cartItems).where(and(eq(cartItems.userId, user.id), eq(cartItems.dishId, dishId)));
    if (!existing) {
      throw new DomainError("CART_ITEM_NOT_FOUND", `${dishId} is not in the cart.`, "Call view_cart to see what is in it, or add_to_cart to add a new dish.");
    }
    const newLimits = tightenCartLimits(clientLimitsOf(cart), input.limits); // stored: the client's own set only
    if (input.quantity === 0) {
      await tx.delete(cartItems).where(and(eq(cartItems.userId, user.id), eq(cartItems.dishId, dishId)));
      const left = await tx.select({ id: cartItems.dishId }).from(cartItems).where(eq(cartItems.userId, user.id));
      if (left.length === 0) return resetCart(tx, user.id);
    } else {
      if (input.quantity > MAX_QUANTITY_PER_ITEM) {
        throw new DomainError("QUANTITY_LIMIT", `At most ${MAX_QUANTITY_PER_ITEM} of one dish per order.`, "Use a smaller quantity.");
      }
      if (input.quantity > existing.quantity) {
        const { d, r } = await findDish(tx, dishId);
        const members = await loadEaters(tx, [existing]);
        assertLineOrderable(d, r, user, combineLimits(newLimits, chatLimitsOf(cart)), eatersOf(existing, user, members), now);
      }
      await tx.update(cartItems).set({ quantity: input.quantity }).where(and(eq(cartItems.userId, user.id), eq(cartItems.dishId, dishId)));
    }
    await tx.update(carts).set({ ...newLimits, version: sql`${carts.version} + 1`, updatedAt: now }).where(eq(carts.userId, user.id));
  });
  return viewCart(user, now);
}

/**
 * Replaces the current chat's limits (Genie does this at the start of every turn; the web app with every + Add,
 * stepper change, New chat and Veg only switch). They never touch the limits an MCP client set, and checks
 * always combine both with the profile, so nothing here can loosen anything. Any real change bumps the cart
 * version, so a preview made under the old limits is stale; setting the same limits again changes nothing.
 */
export async function setChatLimits(userId: string, limits: Limits): Promise<void> {
  await db.transaction(async (tx) => {
    const cart = await lockCart(tx, userId);
    const next = chatLimitsFrom(limits);
    if (JSON.stringify(next) === JSON.stringify(chatLimitsOf(cart))) return;
    await tx.update(carts).set({
      chatDiet: next.dietOverride, chatAllergens: next.extraAllergens, chatCustomAllergens: next.extraCustomAllergens, chatBudgetInr: next.budgetInr,
      version: sql`${carts.version} + 1`, updatedAt: new Date(),
    }).where(eq(carts.userId, userId));
  });
}

export async function clearCart(user: User, now = clockNow()) {
  await db.transaction(async (tx) => {
    await lockCart(tx, user.id);
    await resetCart(tx, user.id);
  });
  return viewCart(user, now);
}
