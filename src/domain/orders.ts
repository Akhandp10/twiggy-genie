// Order lifecycle. The status is DERIVED from placed_at + schedule, so it is right after a restart
// or a sleep; the simulator tick only persists and broadcasts it. It never skips or goes back.
import { now as clockNow } from "../lib/clock.js";
import { EventEmitter } from "node:events";
import { and, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { orderItems, orders, type Order, type OrderStatus } from "../db/schema.js";
import { DomainError } from "./errors.js";

export const LIFECYCLE = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
const CANCELLABLE: OrderStatus[] = ["PLACED", "ACCEPTED"];

/** Status at `now`: CANCELLED if cancelled, else the last lifecycle step whose time has come. */
export function statusAt(o: Pick<Order, "placedAt" | "cancelledAt" | "scheduleSeconds">, now: Date): OrderStatus {
  if (o.cancelledAt) return "CANCELLED";
  const elapsed = (now.getTime() - o.placedAt.getTime()) / 1000;
  const reached = o.scheduleSeconds.filter((s) => elapsed >= s).length; // schedule is ascending
  return LIFECYCLE[Math.min(reached, LIFECYCLE.length - 1)]!;
}

/** Every step with the time it happens (or will), so a client can show progress without gaps. */
export function timeline(o: Order, now: Date) {
  const at = [o.placedAt, ...o.scheduleSeconds.map((s) => new Date(o.placedAt.getTime() + s * 1000))];
  const steps: { status: OrderStatus; at: string; reached: boolean }[] = LIFECYCLE.map((status, i) => {
    const when = at[i]!;
    const cancelledBefore = o.cancelledAt !== null && when.getTime() > o.cancelledAt.getTime();
    return { status, at: when.toISOString(), reached: !cancelledBefore && when.getTime() <= now.getTime() };
  }).filter((s) => !(o.cancelledAt && !s.reached));
  if (o.cancelledAt) steps.push({ status: "CANCELLED", at: o.cancelledAt.toISOString(), reached: true });
  return steps;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => new DomainError("ORDER_NOT_FOUND", "No order with that id for this user.", "Call list_orders to see this user's orders.");

/** Every lookup is scoped by user id; another user's order id is indistinguishable from a made-up one. */
async function findOrder(userId: string, orderId: string): Promise<Order> {
  if (!UUID.test(orderId.trim())) throw notFound();
  const [o] = await db.select().from(orders).where(and(eq(orders.id, orderId.trim()), eq(orders.userId, userId)));
  if (!o) throw notFound();
  return o;
}

export async function orderView(userId: string, orderId: string, now = clockNow()) {
  const o = await findOrder(userId, orderId);
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, o.id));
  const status = statusAt(o, now);
  return {
    order_id: o.id, status,
    restaurant: { id: o.restaurantId, name: o.restaurantName },
    items: items.map((i) => ({ dish_id: i.dishId, name: i.name, unit_price_inr: i.unitPriceInr, quantity: i.quantity })),
    subtotal_inr: o.subtotalInr, gst_inr: o.gstInr, delivery_fee_inr: o.deliveryFeeInr, total_inr: o.totalInr,
    eta_minutes: o.etaMinutes,
    estimated_delivery_at: new Date(o.placedAt.getTime() + o.etaMinutes * 60_000).toISOString(),
    delivery_address: { line: o.addressLine, city: o.city },
    placed_at: o.placedAt.toISOString(),
    can_cancel: CANCELLABLE.includes(status),
    timeline: timeline(o, now),
  };
}

export async function listOrders(userId: string, now = clockNow(), limit = 10) {
  const rows = await db.select().from(orders).where(eq(orders.userId, userId)).orderBy(desc(orders.placedAt)).limit(Math.min(limit, 50));
  const items = rows.length ? await db.select().from(orderItems).where(inArray(orderItems.orderId, rows.map((o) => o.id))) : [];
  return {
    orders: rows.map((o) => ({
      order_id: o.id, status: statusAt(o, now), restaurant_id: o.restaurantId, restaurant_name: o.restaurantName,
      total_inr: o.totalInr, placed_at: o.placedAt.toISOString(),
      items: items.filter((i) => i.orderId === o.id).map((i) => ({ dish_id: i.dishId, name: i.name, quantity: i.quantity })),
    })),
  };
}

/** Allowed only while PLACED or ACCEPTED, i.e. before the kitchen starts PREPARING. */
export async function cancelOrder(userId: string, orderId: string, now = clockNow()) {
  await findOrder(userId, orderId);
  await db.transaction(async (tx) => {
    const [o] = await tx.select().from(orders).where(and(eq(orders.id, orderId.trim()), eq(orders.userId, userId))).for("update");
    const status = statusAt(o!, now);
    if (!CANCELLABLE.includes(status)) {
      throw new DomainError("CANCEL_NOT_ALLOWED", `This order is ${status}; orders can only be cancelled before PREPARING.`,
        "Tell the user the order can no longer be cancelled and offer to track it.", { status });
    }
    await tx.update(orders).set({ cancelledAt: now, status: "CANCELLED" }).where(eq(orders.id, o!.id));
  });
  orderEvents.emit("status", { orderId: orderId.trim(), userId, status: "CANCELLED" as OrderStatus });
  return orderView(userId, orderId, now);
}

export interface StatusEvent { orderId: string; userId: string; status: OrderStatus }
/** Status changes, for live tracking (SSE). One event per step, in order. */
export const orderEvents = new EventEmitter();
orderEvents.setMaxListeners(0);

/** Simulator tick: persist the derived status of active orders and announce each step reached. */
export async function advanceStatuses(now = clockNow()): Promise<StatusEvent[]> {
  const active = await db.select().from(orders).where(notInArray(orders.status, ["DELIVERED", "CANCELLED"]));
  const events: StatusEvent[] = [];
  for (const o of active) {
    const from = LIFECYCLE.indexOf(o.status as (typeof LIFECYCLE)[number]);
    const to = LIFECYCLE.indexOf(statusAt(o, now) as (typeof LIFECYCLE)[number]);
    if (to <= from) continue;
    // Only move forward, and only if nobody changed it meanwhile (e.g. a cancel).
    const updated = await db.update(orders).set({ status: LIFECYCLE[to]! })
      .where(and(eq(orders.id, o.id), eq(orders.status, o.status), sql`${orders.cancelledAt} is null`)).returning({ id: orders.id });
    if (!updated.length) continue;
    for (let i = from + 1; i <= to; i++) events.push({ orderId: o.id, userId: o.userId, status: LIFECYCLE[i]! });
  }
  for (const e of events) orderEvents.emit("status", e);
  return events;
}

export function startSimulator(intervalMs = 5000): () => void {
  const timer = setInterval(() => { advanceStatuses().catch((e) => console.error("simulator tick failed", e)); }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

