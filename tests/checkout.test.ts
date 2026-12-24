import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "../src/db/client.js";
import { confirmations, dishes, orders } from "../src/db/schema.js";
import { addToCart, clearCart, setChatLimits, updateCartItem, viewCart } from "../src/domain/cart.js";
import { placeOrder, previewOrder } from "../src/domain/checkout.js";
import { updateProfile } from "../src/domain/users.js";
import { ensureFixtures, expectCode, FX, ist, makeUser, NOON, reloadUser, setRestaurantOpen } from "./helpers.js";

beforeAll(ensureFixtures);

async function readyCart(dish = "D0001", qty = 1, profile: Parameters<typeof makeUser>[0] = {}) {
  const u = await makeUser(profile);
  await addToCart(u, { dish_id: dish, quantity: qty }, NOON);
  return u;
}
const ordersOf = async (userId: string) => db.select().from(orders).where(eq(orders.userId, userId));

describe("preview_order", () => {
  it("returns items, fees, total, ETA, address, an unguessable id and its expiry", async () => {
    const u = await readyCart("D0001", 2);
    const p = await previewOrder(u, {}, NOON);
    expect(p).toMatchObject({ subtotal_inr: 686, gst_inr: 34, delivery_fee_inr: 30, total_inr: 750, needs_second_approval: false });
    expect(p.confirmation_id).toMatch(/^cf_[A-Za-z0-9_-]{32}$/);
    expect(new Date(p.expires_at).getTime() - NOON.getTime()).toBe(10 * 60_000);
    expect(p.delivery_address.city).toBe("Bengaluru");
    expect(p.eta_minutes).toBeGreaterThan(10);
  });

  it("refuses an empty cart", async () => {
    await expectCode(previewOrder(await makeUser(), {}, NOON), "CART_EMPTY");
  });

  it("rechecks rules: a profile changed to vegetarian blocks a chicken cart", async () => {
    const u = await readyCart("D0002");
    await updateProfile(u.id, { diet: "veg" });
    await expectCode(previewOrder(u, {}, NOON), "DIET_CONFLICT");
  });
});

describe("place_order with a confirmation id", () => {
  it("places the order once, snapshots names and prices, and empties the cart", async () => {
    const u = await readyCart("D0001", 2);
    const p = await previewOrder(u, {}, NOON);
    const o = await placeOrder(u, { confirmation_id: p.confirmation_id }, NOON);
    expect(o).toMatchObject({ status: "PLACED", total_inr: 750, items: [{ dish_id: "D0001", name: "Mysore Masala Dosa", unit_price_inr: 343, quantity: 2 }] });
    expect((await viewCart(u, NOON)).items).toEqual([]);
  });

  it("missing or invented id", async () => {
    const u = await readyCart();
    await expectCode(placeOrder(u, { confirmation_id: "" }, NOON), "CONFIRMATION_NOT_FOUND");
    await expectCode(placeOrder(u, { confirmation_id: "cf_madeUpByTheModel" }, NOON), "CONFIRMATION_NOT_FOUND");
    expect(await ordersOf(u.id)).toEqual([]);
  });

  it("expired id (after 10 minutes)", async () => {
    const u = await readyCart();
    const p = await previewOrder(u, {}, NOON);
    await expectCode(placeOrder(u, { confirmation_id: p.confirmation_id }, new Date(NOON.getTime() + 10 * 60_000)), "CONFIRMATION_EXPIRED");
  });

  it("reused id never creates a second order", async () => {
    const u = await readyCart();
    const p = await previewOrder(u, {}, NOON);
    await placeOrder(u, { confirmation_id: p.confirmation_id }, NOON);
    await addToCart(u, { dish_id: "D0001" }, NOON); // same cart again
    await expectCode(placeOrder(u, { confirmation_id: p.confirmation_id }, NOON), "CONFIRMATION_USED");
    expect(await ordersOf(u.id)).toHaveLength(1);
  });

  it("another user's id is 'not found'", async () => {
    const a = await readyCart();
    const b = await readyCart();
    const p = await previewOrder(a, {}, NOON);
    await expectCode(placeOrder(b, { confirmation_id: p.confirmation_id }, NOON), "CONFIRMATION_NOT_FOUND");
    expect(await ordersOf(b.id)).toEqual([]);
  });

  it("changed cart after preview -> stale", async () => {
    const u = await readyCart();
    const p = await previewOrder(u, {}, NOON);
    await updateCartItem(u, { dish_id: "D0001", quantity: 2 }, NOON);
    await expectCode(placeOrder(u, { confirmation_id: p.confirmation_id }, NOON), "CONFIRMATION_STALE");
  });

  it("changing back to the same contents is still stale (any cart change invalidates)", async () => {
    const u = await readyCart();
    const p = await previewOrder(u, {}, NOON);
    await updateCartItem(u, { dish_id: "D0001", quantity: 2 }, NOON);
    await updateCartItem(u, { dish_id: "D0001", quantity: 1 }, NOON);
    await expectCode(placeOrder(u, { confirmation_id: p.confirmation_id }, NOON), "CONFIRMATION_STALE");
  });

  it("address or profile change after preview -> stale", async () => {
    const u = await readyCart();
    const p = await previewOrder(u, {}, NOON);
    await updateProfile(u.id, { address: { city: "Bengaluru", line: "12 MG Road", lat: 12.975, lng: 77.6 } });
    await expectCode(placeOrder(await reloadUser(u.id), { confirmation_id: p.confirmation_id }, NOON), "CONFIRMATION_STALE");
    const v = await readyCart();
    const q = await previewOrder(v, {}, NOON);
    await updateProfile(v.id, { allergens: ["soy"] });
    await expectCode(placeOrder(v, { confirmation_id: q.confirmation_id }, NOON), "CONFIRMATION_STALE");
  });

  it("menu price change after preview -> stale", async () => {
    const u = await readyCart(FX.cheap);
    const p = await previewOrder(u, {}, NOON);
    await db.update(dishes).set({ priceInr: 101 }).where(eq(dishes.id, FX.cheap));
    try {
      await expectCode(placeOrder(u, { confirmation_id: p.confirmation_id }, NOON), "CONFIRMATION_STALE");
    } finally {
      await db.update(dishes).set({ priceInr: 100 }).where(eq(dishes.id, FX.cheap));
    }
  });

  it("two simultaneous calls with one id create exactly one order", async () => {
    const u = await readyCart();
    const p = await previewOrder(u, {}, NOON);
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => placeOrder(u, { confirmation_id: p.confirmation_id }, NOON)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await ordersOf(u.id)).toHaveLength(1);
  });

  it("the order keeps its price snapshot when the menu changes later", async () => {
    const u = await readyCart(FX.cheap);
    const p = await previewOrder(u, {}, NOON);
    const o = await placeOrder(u, { confirmation_id: p.confirmation_id }, NOON);
    await db.update(dishes).set({ priceInr: 999, name: "Renamed" }).where(eq(dishes.id, FX.cheap));
    try {
      const { orderView } = await import("../src/domain/orders.js");
      const again = await orderView(u.id, o.order_id, NOON);
      expect(again.items[0]).toMatchObject({ name: "Fixture Khichdi", unit_price_inr: 100 });
    } finally {
      await db.update(dishes).set({ priceInr: 100, name: "Fixture Khichdi" }).where(eq(dishes.id, FX.cheap));
    }
  });
});

describe("restaurant closes between preview and place", () => {
  it("is_open switched off", async () => {
    const u = await readyCart("D0001");
    const p = await previewOrder(u, {}, NOON);
    await setRestaurantOpen("R001", false);
    try {
      await expectCode(placeOrder(u, { confirmation_id: p.confirmation_id }, NOON), "RESTAURANT_CLOSED");
      expect(await ordersOf(u.id)).toEqual([]);
    } finally {
      await setRestaurantOpen("R001", true);
    }
  });

  it("the listed closing time passing doesn't block the order (preview 22:55, place 23:01 IST)", async () => {
    const u = await makeUser();
    await addToCart(u, { dish_id: "D0001" }, ist("22:50"));
    const p = await previewOrder(u, {}, ist("22:55"));
    expect((await placeOrder(u, { confirmation_id: p.confirmation_id }, ist("23:01"))).status).toBe("PLACED");
  });
});

describe("budget and high-value second approval", () => {
  it("exactly ₹2,000 does not need a second approval", async () => {
    const u = await readyCart(FX.r2000);
    const p = await previewOrder(u, {}, NOON);
    expect(p.total_inr).toBe(2000);
    expect(p.needs_second_approval).toBe(false);
    await placeOrder(u, { confirmation_id: p.confirmation_id }, NOON);
  });

  it("₹2,001: first call refused even with acknowledge_total, id stays usable, exact total then succeeds", async () => {
    const u = await readyCart(FX.r2001);
    const p = await previewOrder(u, {}, NOON);
    expect(p.total_inr).toBe(2001);
    expect(p.needs_second_approval).toBe(true);
    const e = await expectCode(placeOrder(u, { confirmation_id: p.confirmation_id, acknowledge_total: 2001 }, NOON), "RECONFIRMATION_REQUIRED");
    expect(e.details).toMatchObject({ total_inr: 2001 });
    const [conf] = await db.select().from(confirmations).where(eq(confirmations.id, p.confirmation_id));
    expect(conf!.usedAt).toBeNull();
    await expectCode(placeOrder(u, { confirmation_id: p.confirmation_id }, NOON), "RECONFIRMATION_REQUIRED");
    await expectCode(placeOrder(u, { confirmation_id: p.confirmation_id, acknowledge_total: 2000 }, NOON), "RECONFIRMATION_REQUIRED");
    const o = await placeOrder(u, { confirmation_id: p.confirmation_id, acknowledge_total: 2001 }, NOON);
    expect(o.total_inr).toBe(2001);
    expect(await ordersOf(u.id)).toHaveLength(1);
  });

  it("above the profile budget needs a second approval", async () => {
    const u = await readyCart("D0001", 1, { budget: 300 }); // total 390
    const p = await previewOrder(u, {}, NOON);
    expect(p.needs_second_approval).toBe(true);
    expect(p.second_approval_reasons[0]).toMatch(/budget of ₹300/);
    await expectCode(placeOrder(u, { confirmation_id: p.confirmation_id }, NOON), "RECONFIRMATION_REQUIRED");
    await placeOrder(u, { confirmation_id: p.confirmation_id, acknowledge_total: 390 }, NOON);
  });

  it("a budget stated for this order applies, but can only lower the profile budget", async () => {
    const u = await readyCart("D0001", 1, { budget: 1000 }); // total 390
    expect((await previewOrder(u, { budget_inr: 350 }, NOON)).needs_second_approval).toBe(true);
    const v = await readyCart("D0001", 1, { budget: 300 });
    expect((await previewOrder(v, { budget_inr: 5000 }, NOON)).applied_constraints.budget_inr).toBe(300);
  });
});

describe("chat limits and previews", () => {
  it("any change to the chat limits makes an old preview stale; setting the same limits again doesn't", async () => {
    const u = await readyCart(FX.cheap);
    await setChatLimits(u.id, { budget_inr: 900 });
    const p = await previewOrder(u, {}, NOON);
    await setChatLimits(u.id, {}); // withdrawn (looser chat limits): still a change, so the old preview is stale
    await expectCode(placeOrder(u, { confirmation_id: p.confirmation_id }, NOON), "CONFIRMATION_STALE");

    const v = await readyCart(FX.cheap);
    await setChatLimits(v.id, { budget_inr: 900 });
    const q = await previewOrder(v, {}, NOON);
    await setChatLimits(v.id, { budget_inr: 900 }); // the same limits again (every Genie turn does this): still valid
    expect((await placeOrder(v, { confirmation_id: q.confirmation_id }, NOON)).status).toBe("PLACED");
  });

  it("chat limits are separate from cart limits: replacing them never drops a limit an MCP client set", async () => {
    const u = await makeUser({ diet: "nonveg" });
    await addToCart(u, { dish_id: FX.cheap, limits: { allergens: ["peanuts"], budget_inr: 400 } }, NOON);
    await setChatLimits(u.id, { diet: "veg", allergens: ["dairy"], budget_inr: 300 });
    await setChatLimits(u.id, {});
    const c = await viewCart(u, NOON);
    expect(c.active_constraints).toMatchObject({ diet: "nonveg", allergens: ["peanut"], budget_inr: 400 });
    await expectCode(addToCart(u, { dish_id: FX.peanutDish }, NOON), "ALLERGEN_CONFLICT");
  });

  it("emptying the cart drops MCP-client limits but keeps the chat's (they belong to the chat)", async () => {
    const u = await makeUser({ diet: "nonveg" });
    await addToCart(u, { dish_id: FX.cheap, limits: { budget_inr: 400 } }, NOON);
    await setChatLimits(u.id, { allergens: ["peanuts"] });
    await clearCart(u, NOON);
    const c = await viewCart(u, NOON);
    expect(c.active_constraints).toMatchObject({ allergens: ["peanut"], budget_inr: null });
  });
});
