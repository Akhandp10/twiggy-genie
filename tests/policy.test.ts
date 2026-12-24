import { describe, expect, it } from "vitest";
import { buildInstructions, mealTime } from "../src/agent/policy.js";
import { listOrders } from "../src/domain/orders.js";
import { addToCart } from "../src/domain/cart.js";
import { placeOrder, previewOrder } from "../src/domain/checkout.js";
import { ensureFixtures, FX, ist, makeUser, NOON } from "./helpers.js";

describe("meal time in IST", () => {
  it.each([["07:30", "breakfast"], ["12:00", "lunch"], ["17:00", "evening snacks"], ["21:00", "dinner"], ["01:30", "late night"], ["04:59", "late night"], ["05:00", "breakfast"]])(
    "%s -> %s", (t, meal) => expect(mealTime(ist(t))).toContain(meal));
});

describe("preference memory", () => {
  it("list_orders returns the items of past orders, so 'the usual' can be reordered", async () => {
    await ensureFixtures();
    const u = await makeUser();
    await addToCart(u, { dish_id: FX.cheap, quantity: 2 }, NOON);
    const p = await previewOrder(u, {}, NOON);
    await placeOrder(u, { confirmation_id: p.confirmation_id }, NOON);
    const { orders } = await listOrders(u.id, NOON);
    expect(orders[0]!.items).toEqual([expect.objectContaining({ dish_id: FX.cheap, quantity: 2 })]);
  });

  it("instructions carry the time of day and past orders", () => {
    const text = buildInstructions({ cartSummary: "Cart is empty.", recentOrders: "- o1 Desi House 12: DELIVERED", access: { allowed: false, reason: "no preview" }, now: ist("21:00") });
    expect(text).toContain("(dinner)");
    expect(text).toContain("Desi House 12");
  });
});

describe("open state in Genie's instructions", () => {
  it("tells Genie that listed hours never make a restaurant closed, even late at night", () => {
    const text = buildInstructions({ cartSummary: "Cart is empty.", recentOrders: "", access: { allowed: false, reason: "no preview" }, now: ist("01:30") });
    expect(text).toMatch(/closed only when a tool says so/);
    expect(text).toMatch(/never call a restaurant closed, or avoid it, because of its hours or the time of day/);
    expect(text).not.toMatch(/few restaurants are open|opening hours/);
  });
});
