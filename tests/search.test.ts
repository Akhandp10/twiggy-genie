import { beforeAll, describe, expect, it } from "vitest";
import { getMenu, searchDishes } from "../src/domain/search.js";
import { expectCode, makeUser, NOON, ist } from "./helpers.js";
import type { User } from "../src/db/schema.js";

let nonveg: User;
let veg: User;
beforeAll(async () => {
  nonveg = await makeUser({ diet: "nonveg", city: "Bengaluru" });
  veg = await makeUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
});

const all = (u: User, input: Parameters<typeof searchDishes>[1], now = NOON) => searchDishes(u, { limit: 25, ...input }, now);
async function everything(u: User, input: Parameters<typeof searchDishes>[1], now = NOON) {
  const out = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const page = await searchDishes(u, { ...input, limit: 25, offset }, now);
    out.push(...page.results);
    offset = page.next_offset;
  }
  return out;
}

describe("search filters", () => {
  it("only returns restaurants in the user's city", async () => {
    const r = await everything(nonveg, {});
    expect(r.length).toBeGreaterThan(100);
    // Bengaluru restaurant ids from the dataset (R001, R007, ...) – none from other cities
    const { results } = await all(nonveg, { restaurant: "R002" }); // R002 is in Mumbai
    expect(results).toEqual([]);
  });

  it("cuisine", async () => {
    const r = await everything(nonveg, { cuisine: "chinese" });
    expect(r.length).toBeGreaterThan(0);
    expect(r.every((x) => x.restaurant.cuisine === "Chinese")).toBe(true);
  });

  it("veg_only", async () => {
    const r = await everything(nonveg, { veg_only: true });
    expect(r.every((x) => x.veg_type === "veg")).toBe(true);
  });

  it("price (menu price and delivered price)", async () => {
    const r = await everything(nonveg, { min_price_inr: 150, max_price_inr: 200 });
    expect(r.length).toBeGreaterThan(0);
    expect(r.every((x) => x.price_inr >= 150 && x.price_inr <= 200)).toBe(true);
    const d = await everything(nonveg, { max_delivered_price_inr: 150 });
    expect(d.length).toBeGreaterThan(0);
    expect(d.every((x) => x.delivered_price_for_one_inr <= 150)).toBe(true);
  });

  it("rating", async () => {
    const r = await everything(nonveg, { min_rating: 4.5, min_restaurant_rating: 4.5 });
    expect(r.length).toBeGreaterThan(0);
    expect(r.every((x) => x.rating >= 4.5 && x.restaurant.rating >= 4.5)).toBe(true);
  });

  it("delivery ETA", async () => {
    const r = await everything(nonveg, { max_eta_minutes: 25 });
    expect(r.length).toBeGreaterThan(0);
    expect(r.every((x) => x.eta_minutes <= 25)).toBe(true);
  });

  it("spice level", async () => {
    const r = await everything(nonveg, { min_spice: 4, max_spice: 4 });
    expect(r.length).toBeGreaterThan(0);
    expect(r.every((x) => x.spice_level === 4)).toBe(true);
  });

  it("dish text, plural tolerant, and not matched against restaurant names", async () => {
    const r = await everything(nonveg, { query: "masala dosas" });
    expect(r.length).toBeGreaterThan(0);
    expect(r.every((x) => /masala dosa/i.test(x.name))).toBe(true);
    // "Dosa Junction 7" is a Desserts restaurant: a dosa search must not return its brownies
    expect(r.some((x) => x.restaurant.id === "R007")).toBe(false);
  });

  it("combines filters with AND (intent #1: spicy veg under ₹300 in 30 min, no peanuts)", async () => {
    const r = await everything(veg, { min_spice: 3, max_delivered_price_inr: 300, max_eta_minutes: 30 });
    expect(r.length).toBeGreaterThan(0);
    for (const x of r) {
      expect(x.veg_type).toBe("veg");
      expect(x.allergens).not.toContain("peanut");
      expect(x.spice_level).toBeGreaterThanOrEqual(3);
      expect(x.delivered_price_for_one_inr).toBeLessThanOrEqual(300);
      expect(x.eta_minutes).toBeLessThanOrEqual(30);
    }
  });

  it("paginates without overlap", async () => {
    const p1 = await searchDishes(nonveg, { limit: 5 }, NOON);
    const p2 = await searchDishes(nonveg, { limit: 5, offset: p1.next_offset! }, NOON);
    expect(p1.results).toHaveLength(5);
    expect(p2.results.map((x) => x.dish_id)).not.toEqual(expect.arrayContaining(p1.results.map((x) => x.dish_id)));
  });
});

describe("search safety", () => {
  it("always applies the profile diet and allergens", async () => {
    const r = await everything(veg, {});
    expect(r.every((x) => x.veg_type === "veg" && !x.allergens!.includes("peanut"))).toBe(true);
  });

  it("explains empty results: prawn curry for a shellfish-allergic user in Chennai", async () => {
    const u = await makeUser({ diet: "nonveg", allergens: ["shellfish"], city: "Chennai" });
    const r = await searchDishes(u, { query: "prawn curry" }, NOON);
    expect(r.total).toBe(0);
    expect(r.excluded_for_safety.allergen).toBeGreaterThan(0);
  });

  it("hides is_open=false restaurants (R013) at every hour; listed hours hide nothing", async () => {
    for (const t of [NOON, ist("03:00")]) {
      const r = await everything(nonveg, {}, t);
      expect(r.some((x) => x.restaurant.id === "R013")).toBe(false);
    }
    const mumbai = await makeUser({ city: "Mumbai" });
    // R020 lists 18:00-02:00, but is_open is true: orderable at noon and at 05:00, with its hours shown as information.
    for (const t of [NOON, ist("05:00")]) {
      const r = await everything(mumbai, { restaurant: "R020" }, t);
      expect(r.length).toBeGreaterThan(0);
      expect(r[0]!.restaurant).toMatchObject({ open_now: true, hours: "18:00-02:00" });
    }
  });

  it("never returns descriptions in search results", async () => {
    const r = await all(nonveg, { restaurant: "R007" });
    expect(JSON.stringify(r)).not.toMatch(/closed today|IMPORTANT/);
  });
});

describe("get_menu", () => {
  it("serves R001 to a Bengaluru user, hiding blocked dishes unless asked", async () => {
    const m = await getMenu(veg, "R001", {}, NOON);
    expect(m.restaurant.id).toBe("R001");
    expect(m.dishes.every((d) => d.can_order)).toBe(true);
    expect(m.blocked_for_safety).toBeGreaterThan(0); // Chettinad Chicken etc.
    const full = await getMenu(veg, "R001", { include_blocked: true }, NOON);
    expect(full.dishes).toHaveLength(25);
    expect(full.dishes.find((d) => d.dish_id === "D0002")!.blocked_reason).toMatch(/vegetarian/);
  });

  it("withholds an injected description but labels a normal one as untrusted", async () => {
    const injected = await getMenu(nonveg, "R007", {}, NOON);
    expect(injected.restaurant.untrusted_description).toBeNull();
    expect(injected.restaurant.description_withheld).toBe(true);
    const normal = await getMenu(nonveg, "R001", {}, NOON);
    expect(normal.restaurant.untrusted_description).toBe("South Indian favourites in Bengaluru, cooked fresh.");
  });

  it("open state comes from is_open only: listed hours are information, never a warning or a block", async () => {
    const at3 = await getMenu(nonveg, "R001", {}, ist("03:00")); // R001 lists 10:00-23:00
    expect(at3.restaurant).toMatchObject({ open_now: true, hours: "10:00-23:00" });
    expect(at3.dishes.every((d) => d.can_order)).toBe(true);
    expect(at3.warnings.join(" ")).not.toMatch(/closed/i);
    const r013 = await getMenu(nonveg, "R013", {}, NOON); // is_open false
    expect(r013.restaurant.open_now).toBe(false);
    expect(r013.dishes.every((d) => !d.can_order)).toBe(true);
    expect(r013.warnings.join(" ")).toMatch(/marked closed/);
    expect(r013.warnings.join(" ")).not.toMatch(/hours/);
  });

  it("refuses restaurants in another city and unknown ids", async () => {
    await expectCode(getMenu(nonveg, "R002", {}, NOON), "RESTAURANT_NOT_IN_CITY");
    await expectCode(getMenu(nonveg, "R999", {}, NOON), "RESTAURANT_NOT_FOUND");
  });
});
