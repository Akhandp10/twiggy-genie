// The cart: one per user, dishes from one restaurant only. Every write locks the cart row.
import { now as clockNow } from "../lib/clock.js";
import { and, eq, sql } from "drizzle-orm";
import { db, type Db, type Tx } from "../db/client.js";
import { cartItems, carts, dishes, restaurants, type Cart, type Dish, type Restaurant, type User } from "../db/schema.js";
import { DomainError } from "./errors.js";
import { etaMinutes } from "./eta.js";
import { assertOrderable, constraintsFor, dishViolations, tightenCartLimits, unverifiableWarning, type CartLimits, type Limits } from "./guard.js";
import { isOpenAt } from "./hours.js";
import { priceLines, reconfirmReasons } from "./pricing.js";
import { dishSummary, restaurantSummary, userPoint } from "./search.js";

export const MAX_QUANTITY_PER_ITEM = 50;

export interface CartLine { d: Dish; r: Restaurant; quantity: number }

/** Creates the cart row if needed and locks it until the transaction ends. */
export async function lockCart(tx: Tx, userId: string): Promise<Cart> {
  await tx.insert(carts).values({ userId }).onConflictDoNothing();
  const [cart] = await tx.select().from(carts).where(eq(carts.userId, userId)).for("update");
  return cart!;
}

export async function loadLines(ex: Db | Tx, userId: string): Promise<CartLine[]> {
  const rows = await ex.select({ d: dishes, r: restaurants, quantity: cartItems.quantity }).from(cartItems)
    .innerJoin(dishes, eq(dishes.id, cartItems.dishId))
    .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId))
    .where(eq(cartItems.userId, userId))
    .orderBy(cartItems.addedAt, cartItems.dishId);
  return rows;
}

export const limitsOf = (c: Cart | null | undefined): CartLimits => ({
  dietOverride: c?.dietOverride ?? null,
  extraAllergens: c?.extraAllergens ?? [],
  extraCustomAllergens: c?.extraCustomAllergens ?? [],
  budgetInr: c?.budgetInr ?? null,
});

/** Empties the cart and drops its per-order limits. Bumps the version, so old confirmation ids die. */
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
  const c = constraintsFor(user, limitsOf(cart));
  const totals = priceLines(lines.map((l) => ({ unitPriceInr: l.d.priceInr, quantity: l.quantity })));
  const r = lines[0]?.r ?? null;
  const maxPrep = Math.max(0, ...lines.map((l) => l.d.prepMinutes));
  const issues: { dish_id: string; message: string }[] = [];
  for (const l of lines) {
    for (const v of dishViolations(l.d, c)) issues.push({ dish_id: l.d.id, message: v.message });
  }
  if (r && !isOpenAt(r, now)) issues.push({ dish_id: lines[0]!.d.id, message: `${r.name} is closed now; this cart can't be ordered until it opens.` });
  const reasons = lines.length ? reconfirmReasons(totals.totalInr, c.budgetInr) : [];
  const warnings: string[] = [];
  const w = unverifiableWarning(c);
  if (w) warnings.push(w);
  return {
    restaurant: r ? restaurantSummary(r, user, now, maxPrep) : null,
    items: lines.map((l) => ({
      ...dishSummary(l.d), quantity: l.quantity, line_total_inr: l.d.priceInr * l.quantity,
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

async function findDish(tx: Tx, dishId: string) {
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
    const newLimits = tightenCartLimits(limitsOf(cart), input.limits);
    assertOrderable(d, r, user, constraintsFor(user, newLimits), now);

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
    await tx.insert(cartItems).values({ userId: user.id, dishId: d.id, quantity: newQty })
      .onConflictDoUpdate({ target: [cartItems.userId, cartItems.dishId], set: { quantity: newQty } });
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
    const newLimits = tightenCartLimits(limitsOf(cart), input.limits);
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
        assertOrderable(d, r, user, constraintsFor(user, newLimits), now);
      }
      await tx.update(cartItems).set({ quantity: input.quantity }).where(and(eq(cartItems.userId, user.id), eq(cartItems.dishId, dishId)));
    }
    await tx.update(carts).set({ ...newLimits, version: sql`${carts.version} + 1`, updatedAt: now }).where(eq(carts.userId, user.id));
  });
  return viewCart(user, now);
}

export async function clearCart(user: User, now = clockNow()) {
  await db.transaction(async (tx) => {
    await lockCart(tx, user.id);
    await resetCart(tx, user.id);
  });
  return viewCart(user, now);
}
