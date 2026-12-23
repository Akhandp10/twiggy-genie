import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "../src/db/client.js";
import { orders } from "../src/db/schema.js";
import { addToCart } from "../src/domain/cart.js";
import { placeOrder, previewOrder } from "../src/domain/checkout.js";
import { advanceStatuses, cancelOrder, listOrders, orderEvents, orderView, statusAt, type StatusEvent } from "../src/domain/orders.js";
import { ensureFixtures, expectCode, makeUser, NOON } from "./helpers.js";

beforeAll(ensureFixtures);
const after = (s: number) => new Date(NOON.getTime() + s * 1000);

async function placed(at = NOON) {
  const u = await makeUser();
  await addToCart(u, { dish_id: "D0001" }, at);
  const p = await previewOrder(u, {}, at);
  const o = await placeOrder(u, { confirmation_id: p.confirmation_id }, at);
  return { u, o };
}

describe("status is derived from time", () => {
  const o = { placedAt: NOON, cancelledAt: null, scheduleSeconds: [30, 90, 300, 600] };
  it.each([
    [0, "PLACED"], [29, "PLACED"], [30, "ACCEPTED"], [89, "ACCEPTED"], [90, "PREPARING"],
    [299, "PREPARING"], [300, "OUT_FOR_DELIVERY"], [600, "DELIVERED"], [86_400, "DELIVERED"],
  ])("after %ss: %s", (s, status) => {
    expect(statusAt(o, after(s))).toBe(status);
  });

  it("never goes backwards as time passes", () => {
    const order = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
    let last = 0;
    for (let s = 0; s < 700; s += 7) {
      const i = order.indexOf(statusAt(o, after(s)));
      expect(i).toBeGreaterThanOrEqual(last);
      last = i;
    }
  });
});

describe("simulator tick", () => {
  it("persists status and announces every step in order, even after a long sleep", async () => {
    const { o } = await placed();
    const seen: StatusEvent[] = [];
    const on = (e: StatusEvent) => { if (e.orderId === o.order_id) seen.push(e); };
    orderEvents.on("status", on);
    try {
      await advanceStatuses(after(45));
      await advanceStatuses(after(10_000)); // the server "slept" through three steps
      await advanceStatuses(after(20_000)); // nothing more to do
    } finally {
      orderEvents.off("status", on);
    }
    expect(seen.map((e) => e.status)).toEqual(["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    const [row] = await db.select().from(orders).where(eq(orders.id, o.order_id));
    expect(row!.status).toBe("DELIVERED");
  });
});

describe("cancel", () => {
  it("is allowed while PLACED or ACCEPTED", async () => {
    const a = await placed();
    expect((await cancelOrder(a.u.id, a.o.order_id, after(5))).status).toBe("CANCELLED");
    const b = await placed();
    expect((await cancelOrder(b.u.id, b.o.order_id, after(60))).status).toBe("CANCELLED");
    // and stays cancelled
    expect((await orderView(b.u.id, b.o.order_id, after(10_000))).status).toBe("CANCELLED");
  });

  it("is refused from PREPARING on, with the current status", async () => {
    const { u, o } = await placed();
    const e = await expectCode(cancelOrder(u.id, o.order_id, after(120)), "CANCEL_NOT_ALLOWED");
    expect(e.details.status).toBe("PREPARING");
  });

  it("a cancelled order is not advanced by the simulator", async () => {
    const { u, o } = await placed();
    await cancelOrder(u.id, o.order_id, after(1));
    await advanceStatuses(after(10_000));
    const [row] = await db.select().from(orders).where(eq(orders.id, o.order_id));
    expect(row!.status).toBe("CANCELLED");
  });
});

describe("per-user isolation", () => {
  it("another user can't read, track or cancel an order: it is 'not found'", async () => {
    const { u, o } = await placed();
    const intruder = await makeUser();
    await expectCode(orderView(intruder.id, o.order_id, NOON), "ORDER_NOT_FOUND");
    await expectCode(cancelOrder(intruder.id, o.order_id, NOON), "ORDER_NOT_FOUND");
    expect((await listOrders(intruder.id)).orders).toEqual([]);
    expect((await listOrders(u.id)).orders.map((x) => x.order_id)).toEqual([o.order_id]);
    expect((await orderView(u.id, o.order_id, NOON)).status).toBe("PLACED");
  });

  it("malformed ids are 'not found', not a server error", async () => {
    const u = await makeUser();
    await expectCode(orderView(u.id, "1; drop table orders", NOON), "ORDER_NOT_FOUND");
  });
});
