// Group orders. The host starts a group for one restaurant and shares a link; friends who join add
// dishes to the host's cart. Every line is checked against the diet and allergens of each person it
// is for (see assertLineOrderable), and city, hours and delivery use the host's address. Only the
// host can preview and place, with the usual confirmation and second-approval rules on the total.
import { randomBytes } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { db } from "../db/client.js";
import { cartItems, carts, groupMembers, groupOrders, restaurants, users, type User } from "../db/schema.js";
import { now as clockNow } from "../lib/clock.js";
import { addToCart, assertLineOrderable, eatersOf, findDish, limitsOf, loadEaters, lockCart, MAX_QUANTITY_PER_ITEM, resetCart, viewCart } from "./cart.js";
import { DomainError } from "./errors.js";
import { getMenu } from "./search.js";
import { sql } from "drizzle-orm";

const GROUP_TTL_HOURS = 3;
const name = (u: User) => u.name ?? "Guest"; // never show emails to other members

async function openGroup(code: string, now: Date) {
  const [g] = await db.select().from(groupOrders).where(eq(groupOrders.code, code.trim()));
  if (!g) throw new DomainError("GROUP_NOT_FOUND", "No group order with that code.", "Ask the host for a new link.");
  if (g.closedAt || g.expiresAt.getTime() <= now.getTime()) {
    throw new DomainError("GROUP_CLOSED", "This group order is closed (already ordered or expired).", "Ask the host to start a new group order.");
  }
  const [host] = await db.select().from(users).where(eq(users.id, g.hostUserId));
  return { g, host: host! };
}

async function assertMember(code: string, user: User, hostId: string) {
  if (user.id === hostId) return;
  const [m] = await db.select().from(groupMembers).where(and(eq(groupMembers.code, code), eq(groupMembers.userId, user.id)));
  if (!m) throw new DomainError("GROUP_NOT_MEMBER", "Join this group order first.", "Open the group link and join.");
}

/** Starts (or returns) the host's open group for a restaurant: the one in the cart, or restaurant_id. */
export async function createGroup(host: User, input: { restaurant_id?: string | undefined }, now = clockNow()) {
  const [cart] = await db.select().from(carts).where(eq(carts.userId, host.id));
  const restaurantId = (input.restaurant_id ?? cart?.restaurantId ?? "").trim().toUpperCase();
  if (!restaurantId) throw new DomainError("VALIDATION_ERROR", "Pick a restaurant for the group order.", "Add a dish to the cart first, or pass restaurant_id.");
  const [r] = await db.select().from(restaurants).where(eq(restaurants.id, restaurantId));
  if (!r) throw new DomainError("RESTAURANT_NOT_FOUND", `No restaurant with id ${restaurantId}.`, "Use an id from search.");
  if (r.city.toLowerCase() !== (host.city ?? "").toLowerCase()) {
    throw new DomainError("RESTAURANT_NOT_IN_CITY", `${r.name} is in ${r.city}, but your address is in ${host.city}.`, "Pick a restaurant in your city.");
  }
  if (cart?.restaurantId && cart.restaurantId !== r.id) {
    throw new DomainError("CART_RESTAURANT_CONFLICT", "Your cart has dishes from another restaurant.", "Empty the cart or start the group for that restaurant.");
  }
  const [existing] = await db.select().from(groupOrders)
    .where(and(eq(groupOrders.hostUserId, host.id), isNull(groupOrders.closedAt), gt(groupOrders.expiresAt, now)));
  if (existing?.restaurantId === r.id) return groupView(host, existing.code, now);
  if (existing) await db.update(groupOrders).set({ closedAt: now }).where(eq(groupOrders.code, existing.code));
  const code = randomBytes(9).toString("base64url");
  await db.insert(groupOrders).values({ code, hostUserId: host.id, restaurantId: r.id, createdAt: now, expiresAt: new Date(now.getTime() + GROUP_TTL_HOURS * 3_600_000) });
  return groupView(host, code, now);
}

export async function joinGroup(user: User, code: string, now = clockNow()) {
  const { g } = await openGroup(code, now);
  if (user.id !== g.hostUserId) await db.insert(groupMembers).values({ code: g.code, userId: user.id }).onConflictDoNothing();
  return groupView(user, g.code, now);
}

/** What a member sees: the menu filtered by *their own* diet and allergens, and the shared cart. */
export async function groupView(user: User, code: string, now = clockNow()) {
  const { g, host } = await openGroup(code, now);
  await assertMember(g.code, user, host.id);
  // The viewer's limits, but the host's address (that's where it is delivered).
  const asDelivered: User = { ...user, city: host.city, lat: host.lat, lng: host.lng, addressLine: host.addressLine };
  const menu = await getMenu(asDelivered, g.restaurantId, {}, now);
  const members = await db.select({ u: users }).from(groupMembers).innerJoin(users, eq(users.id, groupMembers.userId)).where(eq(groupMembers.code, g.code));
  const cart = await viewCart(host, now);
  const lineRows = await db.select().from(cartItems).where(eq(cartItems.userId, host.id));
  const mine = new Set(lineRows.filter((l) => (l.eaters.length ? l.eaters : [host.id]).includes(user.id)).map((l) => l.dishId));
  return {
    code: g.code, is_host: user.id === host.id, host_name: name(host), expires_at: g.expiresAt.toISOString(),
    restaurant: menu.restaurant, dishes: menu.dishes, blocked_for_you: menu.blocked_for_safety, your_limits: menu.applied_constraints,
    members: [name(host) + " (host)", ...members.map((m) => name(m.u))],
    cart: {
      items: cart.items.map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, line_total_inr: i.line_total_inr, for: i.shared_with, mine: mine.has(i.dish_id) })),
      total_inr: cart.total_inr, issues: cart.issues,
    },
  };
}

/** A member adds a dish (for themselves) to the host's cart. */
export async function addGroupItem(user: User, code: string, input: { dish_id: string; quantity?: number | undefined }, now = clockNow()) {
  const { g, host } = await openGroup(code, now);
  await assertMember(g.code, user, host.id);
  if (user.id === host.id) { await addToCart(host, input, now); return groupView(user, g.code, now); }
  const quantity = input.quantity ?? 1;
  await db.transaction(async (tx) => {
    const cart = await lockCart(tx, host.id);
    const [freshHost] = await tx.select().from(users).where(eq(users.id, host.id));
    const { d, r } = await findDish(tx, input.dish_id);
    if (r.id !== g.restaurantId) throw new DomainError("GROUP_WRONG_RESTAURANT", `This group orders from one restaurant only.`, "Pick a dish from the group's menu.");
    if (cart.restaurantId && cart.restaurantId !== r.id) throw new DomainError("CART_RESTAURANT_CONFLICT", "The host's cart now holds another restaurant's dishes.", "Ask the host.");
    const [existing] = await tx.select().from(cartItems).where(and(eq(cartItems.userId, host.id), eq(cartItems.dishId, d.id)));
    const before = existing ? (existing.eaters.length ? existing.eaters : [host.id]) : [];
    const eaters = before.includes(user.id) ? before : [...before, user.id];
    const members = await loadEaters(tx, [{ eaters }]);
    assertLineOrderable(d, r, freshHost!, limitsOf(cart), eatersOf({ eaters }, freshHost!, members), now);
    const newQty = (existing?.quantity ?? 0) + quantity;
    if (newQty > MAX_QUANTITY_PER_ITEM) throw new DomainError("QUANTITY_LIMIT", `At most ${MAX_QUANTITY_PER_ITEM} of one dish per order.`, "Use a smaller quantity.");
    await tx.insert(cartItems).values({ userId: host.id, dishId: d.id, quantity: newQty, eaters })
      .onConflictDoUpdate({ target: [cartItems.userId, cartItems.dishId], set: { quantity: newQty, eaters } });
    await tx.update(carts).set({ restaurantId: r.id, version: sql`${carts.version} + 1`, updatedAt: now }).where(eq(carts.userId, host.id));
  });
  return groupView(user, g.code, now);
}

/** A member removes a dish only they added. Shared dishes are the host's call. */
export async function removeGroupItem(user: User, code: string, dishId: string, now = clockNow()) {
  const { g, host } = await openGroup(code, now);
  await assertMember(g.code, user, host.id);
  await db.transaction(async (tx) => {
    await lockCart(tx, host.id);
    const id = dishId.trim().toUpperCase();
    const [line] = await tx.select().from(cartItems).where(and(eq(cartItems.userId, host.id), eq(cartItems.dishId, id)));
    const eaters = line ? (line.eaters.length ? line.eaters : [host.id]) : [];
    if (!line || !eaters.includes(user.id)) throw new DomainError("CART_ITEM_NOT_FOUND", "You have no such dish in this group cart.", "Refresh the group page.");
    if (eaters.length > 1 && user.id !== host.id) throw new DomainError("GROUP_ITEM_SHARED", "Others want this dish too.", "Ask the host to change it.");
    await tx.delete(cartItems).where(and(eq(cartItems.userId, host.id), eq(cartItems.dishId, id)));
    const left = await tx.select({ id: cartItems.dishId }).from(cartItems).where(eq(cartItems.userId, host.id));
    if (!left.length) await resetCart(tx, host.id);
    else await tx.update(carts).set({ version: sql`${carts.version} + 1`, updatedAt: now }).where(eq(carts.userId, host.id));
  });
  return groupView(user, g.code, now);
}
