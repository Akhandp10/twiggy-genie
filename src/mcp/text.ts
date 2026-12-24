// Short plain-text versions of tool results, for clients that only read `content`.
import type { viewCart } from "../domain/cart.js";
import type { previewOrder } from "../domain/checkout.js";
import type { listOrders, orderView } from "../domain/orders.js";
import type { getMenu, searchDishes } from "../domain/search.js";

type R<F extends (...a: never[]) => unknown> = Awaited<ReturnType<F>>;
const warn = (w: string[]) => (w.length ? `\nWarnings: ${w.join(" ")}` : "");
const rs = (n: number) => `₹${n}`;

export function search(r: R<typeof searchDishes>): string {
  const c = r.applied_constraints;
  const head = `${r.total} dish(es) in ${r.city} for a ${c.diet} user${c.allergens.length ? ` avoiding ${c.allergens.join(", ")}` : ""}.`;
  if (!r.results.length) {
    const x = r.excluded_for_safety;
    if (r.total > 0) return `${head} No more results on this page; there are ${r.total} in all, so use a smaller offset.${warn(r.warnings)}`;
    const what = r.asked_for ? `"${r.asked_for}"` : "this search";
    // Say the real reason. Blaming diet or allergies when the city simply has none misleads the user.
    if (r.matching_in_city === 0) {
      return `${head} ${r.city} has no dishes matching ${what} at all (at any price, open or closed). Tell the user plainly that ${r.city} has none: this is not because of the user's diet, allergies or budget. Offer something else that ${r.city} does have.${warn(r.warnings)}`;
    }
    const hidden = x.diet + x.allergen + x.allergen_data_missing + x.closed;
    const outside = r.matching_in_city - hidden;
    const parts = [
      outside > 0 ? `${outside} outside the price, rating, spice or delivery-time filters` : "",
      x.diet ? `${x.diet} for diet` : "", x.allergen ? `${x.allergen} for allergens` : "",
      x.allergen_data_missing ? `${x.allergen_data_missing} with no allergen data` : "", x.closed ? `${x.closed} closed` : "",
    ].filter(Boolean);
    const lead = hidden === 0
      ? `${r.matching_in_city} dish(es) in ${r.city} match ${what}, but none within the price, rating, spice or delivery-time filters.`
      : `No matches. Of ${r.matching_in_city} dish(es) in ${r.city} matching ${what}: ${parts.join(", ")}.`;
    return `${head} ${lead} Give the user only these reasons.${warn(r.warnings)}`;
  }
  const lines = r.results.map((d) =>
    `- ${d.dish_id} ${d.name}: ${rs(d.price_inr)} (${rs(d.delivered_price_for_one_inr)} delivered), spice ${d.spice_level}, ${d.eta_minutes} min, ${d.restaurant.name} (${d.restaurant.id}, ${d.restaurant.cuisine})`);
  return [head, ...lines, r.next_offset !== null ? `More: offset=${r.next_offset}` : ""].filter(Boolean).join("\n") + warn(r.warnings);
}

export function menu(r: R<typeof getMenu>): string {
  const m = r.restaurant;
  const head = `${m.name} (${m.id}, ${m.cuisine}) – ${m.open_now ? "open" : "CLOSED"}, ${m.eta_minutes}+ min, ${r.dishes.length} dish(es) you can have, ${r.blocked_for_safety} hidden for diet/allergens.`;
  return [head, ...r.dishes.map((d) => `- ${d.dish_id} ${d.name}: ${rs(d.price_inr)}, spice ${d.spice_level}${d.blocked_reason ? ` [blocked: ${d.blocked_reason}]` : ""}`)].join("\n") + warn(r.warnings);
}

export function cart(r: R<typeof viewCart>): string {
  const c = r.active_constraints;
  const rules = `Rules: diet ${c.diet}; allergens ${c.allergens.join(", ") || "none"}; budget ${c.budget_inr === null ? "none" : rs(c.budget_inr)}.`;
  if (!r.items.length) return `Cart is empty. ${rules}`;
  const lines = r.items.map((i) => `- ${i.quantity} x ${i.name} (${i.dish_id}) ${rs(i.line_total_inr)}${i.shared_with.length ? ` [group: for ${i.shared_with.join(", ")}]` : ""}`);
  const issues = r.issues.length ? `\nIssues: ${r.issues.map((i) => i.message).join(" ")}` : "";
  return [`Cart from ${r.restaurant!.name}:`, ...lines,
    `Subtotal ${rs(r.subtotal_inr)} + GST ${rs(r.gst_inr)} + delivery ${rs(r.delivery_fee_inr)} = ${rs(r.total_inr)}. ETA ${r.eta_minutes} min.`, rules].join("\n") + issues + warn(r.warnings);
}

export function preview(r: R<typeof previewOrder>): string {
  return [
    `Preview (not ordered yet) from ${r.restaurant.name}:`,
    ...r.items.map((i) => `- ${i.quantity} x ${i.name} ${rs(i.line_total_inr)}`),
    `Total ${rs(r.total_inr)} (incl. GST ${rs(r.gst_inr)} and delivery ${rs(r.delivery_fee_inr)}). ETA ${r.eta_minutes} min to ${r.delivery_address.line}, ${r.delivery_address.city}.`,
    r.needs_second_approval ? `Needs a second approval: ${r.second_approval_reasons.join(" ")}` : "",
    `confirmation_id: ${r.confirmation_id} (expires ${r.expires_at}). Ask the user to confirm before calling place_order.`,
  ].filter(Boolean).join("\n") + warn(r.warnings);
}

export function order(r: R<typeof orderView>): string {
  return `Order ${r.order_id} from ${r.restaurant.name}: ${r.status}. Total ${rs(r.total_inr)}. Estimated delivery ${r.estimated_delivery_at}.${r.can_cancel ? " Can still be cancelled." : ""}`;
}

export function orderList(r: R<typeof listOrders>): string {
  if (!r.orders.length) return "No orders yet.";
  return r.orders.map((o) => `- ${o.order_id} ${o.restaurant_name} (${o.restaurant_id}): ${o.status}, ${rs(o.total_inr)}, placed ${o.placed_at}; ${o.items.map((i) => `${i.quantity} × ${i.name} [${i.dish_id}]`).join(", ")}`).join("\n");
}
