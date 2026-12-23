// Totals and fees, always computed on the server from database prices.
import { config } from "../config.js";

export interface PriceLine { unitPriceInr: number; quantity: number }
export interface Totals { subtotalInr: number; gstInr: number; deliveryFeeInr: number; totalInr: number }

export function priceLines(lines: readonly PriceLine[]): Totals {
  const subtotalInr = lines.reduce((s, l) => s + l.unitPriceInr * l.quantity, 0);
  if (subtotalInr === 0) return { subtotalInr: 0, gstInr: 0, deliveryFeeInr: 0, totalInr: 0 };
  const gstInr = Math.round((subtotalInr * config.gstPercent) / 100);
  const deliveryFeeInr = config.deliveryFeeInr;
  return { subtotalInr, gstInr, deliveryFeeInr, totalInr: subtotalInr + gstInr + deliveryFeeInr };
}

/** What one unit of a dish costs delivered: lets search answer "under ₹300" including fees. */
export function deliveredPriceForOne(priceInr: number): number {
  return priceLines([{ unitPriceInr: priceInr, quantity: 1 }]).totalInr;
}

/** Why an order total needs a second approval; empty when it doesn't. */
export function reconfirmReasons(totalInr: number, budgetInr: number | null): string[] {
  const reasons: string[] = [];
  if (budgetInr !== null && totalInr > budgetInr) reasons.push(`Total ₹${totalInr} is above the budget of ₹${budgetInr}.`);
  if (totalInr > config.highValueLimitInr) reasons.push(`Total ₹${totalInr} is above ₹${config.highValueLimitInr}, so it needs a second approval.`);
  return reasons;
}
