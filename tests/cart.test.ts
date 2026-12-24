import { beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { restaurants } from "../src/db/schema.js";
import { etaMinutes } from "../src/domain/eta.js";
import { db } from "../src/db/client.js";
import { addToCart, clearCart, updateCartItem, viewCart } from "../src/domain/cart.js";
import { ensureFixtures, expectCode, FX, makeUser, NOON, ist } from "./helpers.js";

/** First dish id matching a name pattern in a restaurant of this city (open all day unless noted). */
async function dishIn(city: string, nameLike: string, opts: { restaurant?: string } = {}): Promise<string> {
  const r = await db.execute<{ id: string }>(sql`
    select d.id from dishes d join restaurants r on r.id = d.restaurant_id
    where r.city = ${city} and d.name ilike ${nameLike} and r.is_open and r.open_minute = 600
    ${opts.restaurant ? sql`and r.id = ${opts.restaurant}` : sql``}
    order by d.id limit 1`);
  if (!r.rows[0]) throw new Error(`no dish ${nameLike} in ${city}`);
  return r.rows[0].id;
}

beforeAll(ensureFixtures);

describe("cart basics", () => {
  it("add_to_cart increases quantity; update_cart_item sets it; 0 removes", async () => {
    const u = await makeUser();
    await addToCart(u, { dish_id: "D0001" }, NOON);
    let c = await addToCart(u, { dish_id: "D0001", quantity: 2 }, NOON);
    expect(c.items).toEqual([expect.objectContaining({ dish_id: "D0001", quantity: 3 })]);
    c = await updateCartItem(u, { dish_id: "D0001", quantity: 1 }, NOON);
    expect(c.items[0]!.quantity).toBe(1);
    c = await updateCartItem(u, { dish_id: "D0001", quantity: 0 }, NOON);
    expect(c.items).toEqual([]);
    expect(c.restaurant).toBeNull();
  });

  it("computes totals on the server: subtotal + 5% GST (rounded) + ₹30", async () => {
    const u = await makeUser();
    const c = await addToCart(u, { dish_id: "D0001", quantity: 2 }, NOON); // 2 x 343
    expect(c).toMatchObject({ subtotal_inr: 686, gst_inr: 34, delivery_fee_inr: 30, total_inr: 750 });
  });

  it("cart ETA uses the longest prep time among items, with the shared ETA function", async () => {
    const u = await makeUser();
    const [r001] = await db.select().from(restaurants).where(eq(restaurants.id, "R001"));
    const travelFrom = { lat: u.lat!, lng: u.lng! };
    const one = await addToCart(u, { dish_id: "D0001" }, NOON); // prep 10
    expect(one.eta_minutes).toBe(etaMinutes(10, r001!, travelFrom));
    const two = await addToCart(u, { dish_id: "D0005" }, NOON); // Idli Sambar, prep 30
    expect(two.eta_minutes).toBe(etaMinutes(30, r001!, travelFrom));
    expect((await viewCart(await makeUser(), NOON)).eta_minutes).toBeNull();
  });

  it("a cart holds one restaurant; adding from another is a conflict that leaves the cart unchanged", async () => {
    const u = await makeUser();
    await addToCart(u, { dish_id: "D0001" }, NOON);
    const other = await dishIn("Bengaluru", "%", { restaurant: "R079" });
    const e = await expectCode(addToCart(u, { dish_id: other }, NOON), "CART_RESTAURANT_CONFLICT");
    expect(e.details.cart_restaurant_id).toBe("R001");
    expect((await viewCart(u, NOON)).items.map((i) => i.dish_id)).toEqual(["D0001"]);
  });

  it("clear_cart empties it and drops per-order limits", async () => {
    const u = await makeUser();
    await addToCart(u, { dish_id: "D0001", limits: { allergens: ["soy"] } }, NOON);
    expect((await viewCart(u, NOON)).active_constraints.allergens).toEqual(["soy"]);
    const c = await clearCart(u, NOON);
    expect(c.items).toEqual([]);
    expect(c.active_constraints.allergens).toEqual([]);
  });
});

describe("cart rules", () => {
  it("refuses a closed restaurant (is_open=false)", async () => {
    const u = await makeUser();
    await expectCode(addToCart(u, { dish_id: "D0301" }, NOON), "RESTAURANT_CLOSED"); // R013
  });

  it("listed hours don't refuse (Mumbai R020 lists 18:00-02:00; added at noon and at 05:00)", async () => {
    const u = await makeUser({ city: "Mumbai" });
    const d = (await db.execute<{ id: string }>(sql`select id from dishes where restaurant_id = 'R020' limit 1`)).rows[0]!.id;
    await addToCart(u, { dish_id: d }, NOON);
    await addToCart(u, { dish_id: d }, ist("05:00"));
  });

  it("refuses an is_open=false restaurant at any hour", async () => {
    const u = await makeUser();
    for (const t of [NOON, ist("21:00"), ist("03:00")]) await expectCode(addToCart(u, { dish_id: "D0301" }, t), "RESTAURANT_CLOSED"); // R013
  });

  it("refuses a restaurant in another city", async () => {
    const u = await makeUser({ city: "Delhi" });
    await expectCode(addToCart(u, { dish_id: "D0001" }, NOON), "RESTAURANT_NOT_IN_CITY");
  });

  it("refuses unknown dishes", async () => {
    await expectCode(addToCart(await makeUser(), { dish_id: "D0000" }, NOON), "DISH_NOT_FOUND");
  });

  it.each([
    ["veg", "D0002", "DIET_CONFLICT"], // Chettinad Chicken
    ["jain", "D0001", "DIET_CONFLICT"], // Mysore Masala Dosa: veg but not Jain-friendly
    ["eggetarian", "D0002", "DIET_CONFLICT"],
  ] as const)("%s user cannot add %s", async (diet, dish, code) => {
    await expectCode(addToCart(await makeUser({ diet }), { dish_id: dish }, NOON), code);
  });

  it("egg: refused for veg, allowed for eggetarian", async () => {
    await expectCode(addToCart(await makeUser({ diet: "veg" }), { dish_id: FX.eggDish }, NOON), "DIET_CONFLICT");
    await addToCart(await makeUser({ diet: "eggetarian" }), { dish_id: FX.eggDish }, NOON);
  });

  it("jain: allowed only for Jain-friendly veg dishes", async () => {
    await addToCart(await makeUser({ diet: "jain" }), { dish_id: "D0005" }, NOON); // Idli Sambar, jain
  });

  it("allergen conflict, including synonyms in the profile", async () => {
    const u = await makeUser({ allergens: ["cashews"] }); // tree_nut
    await expectCode(addToCart(u, { dish_id: "D0003" }, NOON), "ALLERGEN_CONFLICT"); // Rava Upma: gluten, tree_nut
  });

  it("missing allergen data is blocked for allergic users and allowed otherwise", async () => {
    await expectCode(addToCart(await makeUser({ allergens: ["peanut"] }), { dish_id: FX.unknownAllergens }, NOON), "ALLERGEN_DATA_MISSING");
    await addToCart(await makeUser(), { dish_id: FX.unknownAllergens }, NOON);
  });

  it("contradictory data: Bhel Puri (no gluten tag) is blocked for gluten; Fish Fry (no tags) for fish", async () => {
    const bhel = await dishIn("Bengaluru", "Bhel Puri%");
    await expectCode(addToCart(await makeUser({ allergens: ["gluten"] }), { dish_id: bhel }, NOON), "ALLERGEN_CONFLICT");
    const fish = await dishIn("Mumbai", "Fish Fry%");
    await expectCode(addToCart(await makeUser({ city: "Mumbai", allergens: ["fish"] }), { dish_id: fish }, NOON), "ALLERGEN_CONFLICT");
    await expectCode(addToCart(await makeUser({ city: "Mumbai", allergens: ["seafood"] }), { dish_id: fish }, NOON), "ALLERGEN_CONFLICT");
  });

  it("unmapped allergens are kept, matched against dish names, and flagged as unverifiable", async () => {
    const u = await makeUser({ allergens: ["chillies"] });
    const chilli = await dishIn("Bengaluru", "Chilli Paneer%");
    await expectCode(addToCart(u, { dish_id: chilli }, NOON), "ALLERGEN_CONFLICT");
    const c = await addToCart(u, { dish_id: "D0001" }, NOON);
    expect(c.warnings.join(" ")).toMatch(/can't fully verify "chillies"/);
  });

  it("per-order limits ('no peanuts today') tighten the cart and stay until it is emptied", async () => {
    const u = await makeUser({ diet: "nonveg" });
    const lemonRice = await dishIn("Bengaluru", "Lemon Rice%", { restaurant: "R001" }); // peanut
    await addToCart(u, { dish_id: "D0001", limits: { allergens: ["groundnuts"] } }, NOON);
    await expectCode(addToCart(u, { dish_id: lemonRice }, NOON), "ALLERGEN_CONFLICT");
    await updateCartItem(u, { dish_id: "D0001", quantity: 0 }, NOON); // cart now empty -> limits reset
    await addToCart(u, { dish_id: lemonRice }, NOON);
  });

  it("limits can never loosen the profile", async () => {
    const u = await makeUser({ diet: "veg" });
    await expectCode(addToCart(u, { dish_id: FX.eggDish, limits: { diet: "eggetarian" } }, NOON), "DIET_CONFLICT");
  });

  it("caps quantity per dish", async () => {
    const u = await makeUser();
    await addToCart(u, { dish_id: "D0001", quantity: 50 }, NOON);
    await expectCode(addToCart(u, { dish_id: "D0001" }, NOON), "QUANTITY_LIMIT");
  });

  it("view_cart reports the active diet, allergens and budget", async () => {
    const u = await makeUser({ diet: "jain", allergens: ["milk"], budget: 400 });
    const c = await viewCart(u, NOON);
    expect(c.active_constraints).toMatchObject({ diet: "jain", allergens: ["dairy"], budget_inr: 400 });
  });
});
