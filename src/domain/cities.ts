// The served cities and their centres, derived from the restaurant data (never hard-coded).
import { sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { restaurants } from "../db/schema.js";
import { DomainError } from "./errors.js";

export interface City { name: string; lat: number; lng: number }
let cache: City[] | null = null;

/** City centre = mean of that city's restaurant coordinates. Eval users live here. */
export async function listCities(): Promise<City[]> {
  if (cache) return cache;
  const rows = await db
    .select({ name: restaurants.city, lat: sql<number>`avg(${restaurants.lat})::float8`, lng: sql<number>`avg(${restaurants.lng})::float8` })
    .from(restaurants)
    .groupBy(restaurants.city)
    .orderBy(restaurants.city);
  cache = rows.map((r) => ({ name: r.name, lat: Math.round(r.lat * 1e5) / 1e5, lng: Math.round(r.lng * 1e5) / 1e5 }));
  return cache;
}

/** Case-insensitive match; a clear 400 listing valid cities otherwise. */
export async function resolveCity(input: string): Promise<City> {
  const cities = await listCities();
  const found = cities.find((c) => c.name.toLowerCase() === input.trim().toLowerCase());
  if (!found) {
    const valid = cities.map((c) => c.name);
    throw new DomainError("UNKNOWN_CITY", `"${input}" is not a city we deliver to. Valid cities: ${valid.join(", ")}.`, "Use one of the valid cities.", { valid_cities: valid });
  }
  return found;
}
