// Delivery ETA = prep time + travel time. One function, used by search, cart, preview and orders.
import { config } from "../config.js";

const EARTH_RADIUS_KM = 6371;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in kilometres. */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

export interface Point { lat: number; lng: number }

/**
 * Whole minutes from order to door. For a cart pass the longest prep time among its items:
 * the kitchen cooks in parallel, so the slowest dish decides when the rider can leave.
 */
export function etaMinutes(prepMinutes: number, from: Point, to: Point, speedKmph = config.speedKmph): number {
  const km = haversineKm(from.lat, from.lng, to.lat, to.lng);
  return Math.ceil(prepMinutes + (km / speedKmph) * 60);
}

export function distanceKm(from: Point, to: Point): number {
  return Math.round(haversineKm(from.lat, from.lng, to.lat, to.lng) * 10) / 10;
}
