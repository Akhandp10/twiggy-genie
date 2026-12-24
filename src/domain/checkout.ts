// preview_order and place_order: the confirmation-id flow.
//
// Why this lives in code: a prompt can only ask a model to wait for "yes". Here the server makes an
// unconfirmed order impossible: place_order needs an id that only preview_order creates, that belongs
// to this user, is unexpired and unused, and still matches the exact cart, prices, total and address.
import { now as clockNow } from "../lib/clock.js";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { config } from "../config.js";
import { db, type Tx } from "../db/client.js";
import { carts, confirmations, groupOrders, orderItems, orders, users, type Cart, type User } from "../db/schema.js";
import { assertLineOrderable, eatersOf, limitsOf, loadEaters, loadLines, lockCart, resetCart, type CartLine } from "./cart.js";
import { DomainError } from "./errors.js";
import { etaMinutes } from "./eta.js";
import { clientLimitsOf, constraintsFor, tightenCartLimits, unverifiableWarning } from "./guard.js";
import { priceLines, reconfirmReasons } from "./pricing.js";
import { userPoint } from "./search.js";
import { orderView } from "./orders.js";

/** Re-checks every rule against the current database state and computes what would be ordered. */
async function buildCheckout(tx: Tx, user: User, cart: Cart, now: Date) {
  const lines: CartLine[] = await loadLines(tx, user.id);
  if (!lines.length) throw new DomainError("CART_EMPTY", "The cart is empty.", "Add dishes with add_to_cart first.");
  const at = userPoint(user);
  const c = constraintsFor(user, limitsOf(cart));
  const members = await loadEaters(tx, lines); // fresh profiles of group members
  for (const l of lines) assertLineOrderable(l.d, l.r, user, limitsOf(cart), eatersOf(l, user, members), now);

  const restaurant = lines[0]!.r;
  const totals = priceLines(lines.map((l) => ({ unitPriceInr: l.d.priceInr, quantity: l.quantity })));
  const eta = etaMinutes(Math.max(...lines.map((l) => l.d.prepMinutes)), restaurant, at);
  const reasons = reconfirmReasons(totals.totalInr, c.budgetInr);
  const items = lines.map((l) => ({ dish_id: l.d.id, name: l.d.name, unit_price_inr: l.d.priceInr, quantity: l.quantity, line_total_inr: l.d.priceInr * l.quantity }));
  const address = { line: user.addressLine!, city: user.city!, lat: at.lat, lng: at.lng };

  // Anything that would change what the user agreed to goes into the fingerprint.
  const fingerprint = createHash("sha256").update(JSON.stringify({
    user: user.id, profileVersion: user.profileVersion, cartVersion: cart.version,
    restaurant: restaurant.id, items: items.map((i) => [i.dish_id, i.quantity, i.unit_price_inr]),
    totals, address, constraints: c,
    // Group orders: who each line is for, and their profile versions (a member's new allergy invalidates the preview).
    eaters: lines.map((l) => eatersOf(l, user, members).map((u) => [u.id, u.profileVersion])),
  })).digest("hex");

  const warnings: string[] = [];
  const w = unverifiableWarning(c);
  if (w) warnings.push(w);
  return { restaurant, items, totals, eta, reasons, address, constraints: c, fingerprint, warnings };
}

async function lockUser(tx: Tx, userId: string): Promise<User> {
  const [u] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
  if (!u) throw new DomainError("UNAUTHORIZED", "User not found.", "Get a new token.");
  return u;
}

export interface PreviewInput { budget_inr?: number | undefined }

export async function previewOrder(authUser: User, input: PreviewInput = {}, now = clockNow()) {
  return db.transaction(async (tx) => {
    const user = await lockUser(tx, authUser.id); // fresh profile, not the one cached at login
    let cart = await lockCart(tx, user.id);
    if (input.budget_inr !== undefined) {
      const tightened = tightenCartLimits(clientLimitsOf(cart), { budget_inr: input.budget_inr });
      if (tightened.budgetInr !== cart.budgetInr) {
        [cart] = (await tx.update(carts).set({ budgetInr: tightened.budgetInr, version: sql`${carts.version} + 1`, updatedAt: now })
          .where(eq(carts.userId, user.id)).returning()) as [Cart];
      }
    }
    const s = await buildCheckout(tx, user, cart, now);
    const id = `cf_${randomBytes(24).toString("base64url")}`;
    const expiresAt = new Date(now.getTime() + config.confirmationTtlMinutes * 60_000);
    const preview = {
      confirmation_id: id,
      expires_at: expiresAt.toISOString(),
      restaurant: { id: s.restaurant.id, name: s.restaurant.name },
      items: s.items,
      subtotal_inr: s.totals.subtotalInr, gst_inr: s.totals.gstInr, delivery_fee_inr: s.totals.deliveryFeeInr,
      total_inr: s.totals.totalInr,
      eta_minutes: s.eta,
      delivery_address: { line: s.address.line, city: s.address.city },
      applied_constraints: { diet: s.constraints.diet, allergens: s.constraints.allergens, custom_allergens: s.constraints.customAllergens, budget_inr: s.constraints.budgetInr },
      needs_second_approval: s.reasons.length > 0,
      second_approval_reasons: s.reasons,
      warnings: s.warnings,
    };
    await tx.insert(confirmations).values({
      id, userId: user.id, fingerprint: s.fingerprint, totalInr: s.totals.totalInr, preview,
      needsReconfirm: s.reasons.length > 0, reconfirmReasons: s.reasons, expiresAt, createdAt: now,
    });
    return preview;
  });
}

export interface PlaceInput { confirmation_id: string; acknowledge_total?: number | undefined }

export async function placeOrder(authUser: User, input: PlaceInput, now = clockNow()) {
  const result = await db.transaction(async (tx) => {
    // Lock order: user -> confirmation -> cart. Two simultaneous calls queue here; the second
    // then sees used_at set. orders.confirmation_id is also UNIQUE as a last line of defence.
    const user = await lockUser(tx, authUser.id);
    const [conf] = await tx.select().from(confirmations)
      .where(and(eq(confirmations.id, input.confirmation_id), eq(confirmations.userId, user.id))).for("update");
    if (!conf) {
      throw new DomainError("CONFIRMATION_NOT_FOUND", "That confirmation id does not exist for this user.",
        "Call preview_order to get a real confirmation_id, show the preview to the user, and wait for their approval.");
    }
    if (conf.usedAt) {
      const [o] = await tx.select({ id: orders.id }).from(orders).where(eq(orders.confirmationId, conf.id));
      throw new DomainError("CONFIRMATION_USED", "This confirmation id was already used; no second order was created.",
        "Use track_order with the existing order id. For a new order, build a cart and call preview_order again.", { order_id: o?.id });
    }
    if (conf.expiresAt.getTime() <= now.getTime()) {
      throw new DomainError("CONFIRMATION_EXPIRED", `This confirmation expired at ${conf.expiresAt.toISOString()}.`,
        "Call preview_order again, show the new preview to the user and ask them to confirm.");
    }
    const cart = await lockCart(tx, user.id);
    const s = await buildCheckout(tx, user, cart, now); // throws RESTAURANT_CLOSED, ALLERGEN_CONFLICT, ...
    if (s.fingerprint !== conf.fingerprint) {
      throw new DomainError("CONFIRMATION_STALE", "The cart, prices, address or profile changed after this preview, so it no longer matches.",
        "Call preview_order again and show the user the new preview.");
    }
    if (conf.needsReconfirm) {
      if (!conf.reconfirmRequestedAt) {
        // First attempt is always refused, even if acknowledge_total was sent. The id stays unused.
        await tx.update(confirmations).set({ reconfirmRequestedAt: now }).where(eq(confirmations.id, conf.id));
        return { kind: "reconfirm" as const, conf, mismatch: false };
      }
      if (input.acknowledge_total !== conf.totalInr) return { kind: "reconfirm" as const, conf, mismatch: input.acknowledge_total !== undefined };
    }

    const [order] = await tx.insert(orders).values({
      userId: user.id, confirmationId: conf.id, restaurantId: s.restaurant.id, restaurantName: s.restaurant.name,
      status: "PLACED", scheduleSeconds: config.orderScheduleSeconds,
      subtotalInr: s.totals.subtotalInr, gstInr: s.totals.gstInr, deliveryFeeInr: s.totals.deliveryFeeInr, totalInr: s.totals.totalInr,
      etaMinutes: s.eta, addressLine: s.address.line, city: s.address.city, lat: s.address.lat, lng: s.address.lng, placedAt: now,
    }).returning();
    await tx.insert(orderItems).values(s.items.map((i) => ({ orderId: order!.id, dishId: i.dish_id, name: i.name, unitPriceInr: i.unit_price_inr, quantity: i.quantity })));
    await tx.update(confirmations).set({ usedAt: now }).where(eq(confirmations.id, conf.id));
    await resetCart(tx, user.id);
    await tx.update(groupOrders).set({ closedAt: now }).where(and(eq(groupOrders.hostUserId, user.id), isNull(groupOrders.closedAt)));
    return { kind: "placed" as const, orderId: order!.id };
  });

  if (result.kind === "reconfirm") {
    const { conf, mismatch } = result;
    throw new DomainError("RECONFIRMATION_REQUIRED",
      mismatch
        ? `acknowledge_total must equal the exact total, ₹${conf.totalInr}.`
        : `This order needs a second approval: ${conf.reconfirmReasons.join(" ")}`,
      `Tell the user the total is ₹${conf.totalInr} and why, and ask them to approve that amount. Only if they say yes, call place_order again with the same confirmation_id and acknowledge_total=${conf.totalInr}.`,
      { total_inr: conf.totalInr, reasons: conf.reconfirmReasons, confirmation_id: conf.id });
  }
  return orderView(authUser.id, result.orderId, now);
}
