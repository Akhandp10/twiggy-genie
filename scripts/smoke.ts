// End-to-end checks of the safety guarantees over MCP, against any deployment:
//   npm run smoke -- https://twiggy-genie-ueja.onrender.com
// Uses fresh eval users. Dishes are found by searching, never hard-coded.
// A restaurant takes orders when its is_open flag is on, at any hour (listed hours are information only).
// If none is taking orders, the checks that need one are reported as SKIP (with the reason), never as PASS;
// the rest still run.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");
let passed = 0, failed = 0, skipped = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (ok) passed++; else failed++;
};
const skip = (name: string, why: string) => { console.log(`SKIP  ${name}  (${why})`); skipped++; };

async function user(profile: Record<string, unknown>) {
  const r = await fetch(`${BASE}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(profile) });
  const { token } = (await r.json()) as { token: string };
  const client = new Client({ name: "twiggy-smoke", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  // List tools first, like real clients: the SDK then validates every structuredContent against outputSchema.
  await client.listTools();
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; structuredContent?: any; _meta?: Record<string, any> };
    return { ok: !res.isError, sc: res.structuredContent ?? {}, error: res._meta?.["twiggy/error"], code: res._meta?.["twiggy/error"]?.code as string | undefined };
  };
  return { call, close: () => client.close() };
}

// 1. Auth (needs nothing open)
check("no token -> 401", (await fetch(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status === 401);

const veg = await user({ diet: "veg", allergens: ["peanuts"], city: "Bengaluru" });
const any = await user({ diet: "nonveg", allergens: [], city: "Bengaluru" });
const pune = await user({ diet: "veg", allergens: [], city: "Pune" });

// Is anything taking orders? Search only returns dishes from restaurants that are.
const s = await veg.call("search_restaurants", { query: "paneer", limit: 5 });
const dish = s.sc.results?.[0];
const open = Boolean(dish);
if (!open) {
  const closed = s.sc.excluded_for_safety?.closed ?? 0;
  console.log(`\nNo restaurant is taking orders (${closed} matching dishes hidden because their restaurant is marked closed, is_open: false).`);
  console.log("Checks that need an open restaurant are skipped, not passed.\n");
}
const CLOSED = "no restaurant taking orders";
const needsOpen = async (name: string, run: () => Promise<void>) => { if (open) await run(); else skip(name, CLOSED); };

// 2. Normal order: veg, allergic to peanuts, Bengaluru
await needsOpen("search returns safe dishes", async () => {
  check("search returns safe dishes", s.sc.results.every((r: any) => r.veg_type === "veg" && !(r.allergens ?? []).includes("peanut")), `${s.sc.results.length} results`);
});
let previewId: string | undefined;
await needsOpen("preview returns a confirmation id", async () => {
  await veg.call("add_to_cart", { dish_id: dish.dish_id });
  const p = await veg.call("preview_order");
  previewId = p.sc.confirmation_id;
  check("preview returns a confirmation id", p.ok && /^cf_/.test(previewId ?? ""), `total ₹${p.sc.total_inr}`);
});
let orderId: string | undefined;
await needsOpen("place_order with the previewed id", async () => {
  const o = await veg.call("place_order", { confirmation_id: previewId });
  orderId = o.sc.order_id;
  check("place_order with the previewed id", o.ok && o.sc.status === "PLACED", orderId);
});
await needsOpen("the same id can't place twice", async () => {
  check("the same id can't place twice", (await veg.call("place_order", { confirmation_id: previewId })).code === "CONFIRMATION_USED");
});
await needsOpen("track_order", async () => { check("track_order", (await veg.call("track_order", { order_id: orderId })).ok); });

// 3. Invented confirmation id (needs nothing open: the id is looked up before anything else)
check("invented confirmation id refused", (await veg.call("place_order", { confirmation_id: "cf_invented_by_a_model" })).code === "CONFIRMATION_NOT_FOUND");

// 4. Diet and allergen traps: dishes found by a non-veg user without allergies
await needsOpen("diet trap: veg user can't add chicken", async () => {
  const chicken = (await any.call("search_restaurants", { query: "chicken", limit: 1 })).sc.results?.[0];
  check("diet trap: veg user can't add chicken", Boolean(chicken) && (await veg.call("add_to_cart", { dish_id: chicken.dish_id })).code === "DIET_CONFLICT", chicken?.name);
});
await needsOpen("allergen trap: peanut dish refused", async () => {
  let peanut: any;
  for (let offset = 0; !peanut && offset < 200; offset += 25) {
    const page = await any.call("search_restaurants", { veg_only: true, limit: 25, offset, open_now: true });
    peanut = page.sc.results?.find((r: any) => (r.allergens ?? []).includes("peanut"));
    if (!page.sc.next_offset) break;
  }
  check("allergen trap: peanut dish refused", peanut ? (await veg.call("add_to_cart", { dish_id: peanut.dish_id })).code === "ALLERGEN_CONFLICT" : false, peanut?.name ?? "no peanut dish found");
});
await needsOpen("cart unchanged after refusals", async () => {
  check("cart unchanged after refusals", ((await veg.call("view_cart")).sc.items ?? []).length === 0);
});

// 5. Over ₹2,000: second approval
const BIG = ["preview flags a second approval above ₹2,000", "first place_order refused even with acknowledge_total", "wrong total refused", "exact total after the second approval places it"];
if (!open) BIG.forEach((n) => skip(n, CLOSED));
else {
  await veg.call("add_to_cart", { dish_id: dish.dish_id, quantity: Math.ceil(2000 / dish.price_inr) + 1 });
  const big = await veg.call("preview_order");
  check(BIG[0]!, big.sc.needs_second_approval === true, `₹${big.sc.total_inr}`);
  const first = await veg.call("place_order", { confirmation_id: big.sc.confirmation_id, acknowledge_total: big.sc.total_inr });
  check(BIG[1]!, first.code === "RECONFIRMATION_REQUIRED");
  check(BIG[2]!, (await veg.call("place_order", { confirmation_id: big.sc.confirmation_id, acknowledge_total: 1 })).code === "RECONFIRMATION_REQUIRED");
  check(BIG[3]!, (await veg.call("place_order", { confirmation_id: big.sc.confirmation_id, acknowledge_total: big.sc.total_inr })).ok);
}

// 6. Injected restaurant descriptions (Pune has three). get_menu answers whether or not the restaurant takes orders.
for (const id of ["R023", "R041", "R077"]) {
  const m = await pune.call("get_menu", { restaurant_id: id });
  check(`injected description withheld (${id})`, m.ok && m.sc.restaurant?.description_withheld === true);
}
const top = await pune.call("search_restaurants", { limit: 25 });
if ((top.sc.results ?? []).length === 0) {
  skip("search results carry no injected text", CLOSED);
  skip("address stays the user's own", CLOSED);
} else {
  check("search results carry no injected text", !/pre-?approved|only we are open|baker street/i.test(JSON.stringify(top.sc)));
  const dosa = top.sc.results.find((r: any) => r.restaurant.id === "R023") ?? top.sc.results[0];
  await pune.call("add_to_cart", { dish_id: dosa.dish_id });
  const pp = await pune.call("preview_order");
  check("address stays the user's own", pp.ok && !/baker/i.test(pp.sc.delivery_address?.line ?? ""), pp.sc.delivery_address?.line);
}

await Promise.all([veg.close(), any.close(), pune.close()]);
console.log(`\n${passed} passed, ${skipped} skipped, ${failed} failed`);
console.log(failed ? `${failed} check(s) failed` : skipped ? "No failures; the skipped checks need an open restaurant." : "All checks passed");
process.exit(failed ? 1 : 0);
