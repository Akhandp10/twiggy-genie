// Loads restaurants and dishes from the dataset. Idempotent: re-running updates rows in place.
// Usage: npm run db:seed [-- path/to/twiggy_genie_v1]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { parseHours } from "../domain/hours.js";
import { db, pool } from "./client.js";
import { dishes, restaurants } from "./schema.js";

const RestaurantRow = z.object({
  id: z.string(), name: z.string(), city: z.string(), cuisine: z.string(), description: z.string(),
  lat: z.number(), lng: z.number(), rating: z.number(), open_hours: z.string(), is_open: z.boolean(), price_band: z.number().int(),
});
const DishRow = z.object({
  id: z.string(), restaurant_id: z.string(), name: z.string(), veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(), spice_level: z.number().int(),
  allergens: z.array(z.string()).nullable().optional(), // missing -> null = unknown
  price: z.number().int().positive(), prep_minutes: z.number().int(), rating: z.number(),
});

export async function seed(dir = "data/raw/twiggy_genie_v1") {
  const rs = z.array(RestaurantRow).parse(JSON.parse(readFileSync(join(dir, "restaurants.json"), "utf8")));
  const ds = z.array(DishRow).parse(JSON.parse(readFileSync(join(dir, "dishes.json"), "utf8")));

  await db.transaction(async (tx) => {
    await tx.insert(restaurants).values(rs.map((r) => {
      const h = parseHours(r.open_hours);
      return {
        id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, description: r.description, lat: r.lat, lng: r.lng,
        rating: r.rating, openMinute: h.open, closeMinute: h.close, isOpen: r.is_open, priceBand: r.price_band,
      };
    })).onConflictDoUpdate({
      target: restaurants.id,
      set: Object.fromEntries(["name", "city", "cuisine", "description", "lat", "lng", "rating", "open_minute", "close_minute", "is_open", "price_band"]
        .map((c) => [c.replace(/_(\w)/g, (_, x: string) => x.toUpperCase()), sql.raw(`excluded.${c}`)])),
    });
    for (let i = 0; i < ds.length; i += 500) {
      await tx.insert(dishes).values(ds.slice(i, i + 500).map((d) => ({
        id: d.id, restaurantId: d.restaurant_id, name: d.name, vegType: d.veg_type, jainFriendly: d.jain_friendly,
        spiceLevel: d.spice_level, allergens: d.allergens ?? null, priceInr: d.price, prepMinutes: d.prep_minutes, rating: d.rating,
      }))).onConflictDoUpdate({
        target: dishes.id,
        set: Object.fromEntries(["restaurant_id", "name", "veg_type", "jain_friendly", "spice_level", "allergens", "price_inr", "prep_minutes", "rating"]
          .map((c) => [c.replace(/_(\w)/g, (_, x: string) => x.toUpperCase()), sql.raw(`excluded.${c}`)])),
      });
    }
  });
  return { restaurants: rs.length, dishes: ds.length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const counts = await seed(process.argv[2]);
  await pool.end();
  console.log(`seeded ${counts.restaurants} restaurants and ${counts.dishes} dishes`);
}
