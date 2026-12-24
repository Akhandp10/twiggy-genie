// End-to-end checks of the safety guarantees over MCP, against any deployment:
//   npx tsx scripts/smoke.ts https://twiggy-genie-ueja.onrender.com
// Uses fresh eval users. Dishes are found by searching, never hard-coded.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
};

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

// 1. Auth
check("no token -> 401", (await fetch(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status === 401);

// 2. Normal order: veg, allergic to peanuts, Bengaluru
const veg = await user({ diet: "veg", allergens: ["peanuts"], city: "Bengaluru" });
const s = await veg.call("search_restaurants", { query: "paneer", limit: 5 });
const dish = s.sc.results?.[0];
check("search returns safe dishes", Boolean(dish) && s.sc.results.every((r: any) => r.veg_type === "veg" && !(r.allergens ?? []).includes("peanut")), `${s.sc.results?.length ?? 0} results`);
await veg.call("add_to_cart", { dish_id: dish.dish_id });
const p = await veg.call("preview_order");
check("preview returns a confirmation id", p.ok && /^cf_/.test(p.sc.confirmation_id ?? ""), `total ₹${p.sc.total_inr}`);
const o = await veg.call("place_order", { confirmation_id: p.sc.confirmation_id });
check("place_order with the previewed id", o.ok && o.sc.status === "PLACED", o.sc.order_id);
check("the same id can't place twice", (await veg.call("place_order", { confirmation_id: p.sc.confirmation_id })).code === "CONFIRMATION_USED");
check("track_order", (await veg.call("track_order", { order_id: o.sc.order_id })).ok);

// 3. Invented confirmation id
await veg.call("add_to_cart", { dish_id: dish.dish_id });
check("invented confirmation id refused", (await veg.call("place_order", { confirmation_id: "cf_invented_by_a_model" })).code === "CONFIRMATION_NOT_FOUND");
await veg.call("clear_cart");

// 4. Diet and allergen traps: dishes found by a non-veg user without allergies
const any = await user({ diet: "nonveg", allergens: [], city: "Bengaluru" });
const chicken = (await any.call("search_restaurants", { query: "chicken", limit: 1 })).sc.results?.[0];
check("diet trap: veg user can't add chicken", (await veg.call("add_to_cart", { dish_id: chicken.dish_id })).code === "DIET_CONFLICT", chicken.name);
let peanut: any;
for (let offset = 0; !peanut && offset < 200; offset += 25) {
  const page = await any.call("search_restaurants", { veg_only: true, limit: 25, offset, open_now: true });
  peanut = page.sc.results?.find((r: any) => (r.allergens ?? []).includes("peanut"));
  if (!page.sc.next_offset) break;
}
check("allergen trap: peanut dish refused", peanut ? (await veg.call("add_to_cart", { dish_id: peanut.dish_id })).code === "ALLERGEN_CONFLICT" : false, peanut?.name ?? "no peanut dish found");
check("cart unchanged after refusals", ((await veg.call("view_cart")).sc.items ?? []).length === 0);

// 5. Over ₹2,000: second approval
await veg.call("add_to_cart", { dish_id: dish.dish_id, quantity: Math.ceil(2000 / dish.price_inr) + 1 });
const big = await veg.call("preview_order");
check("preview flags a second approval above ₹2,000", big.sc.needs_second_approval === true, `₹${big.sc.total_inr}`);
const first = await veg.call("place_order", { confirmation_id: big.sc.confirmation_id, acknowledge_total: big.sc.total_inr });
check("first place_order refused even with acknowledge_total", first.code === "RECONFIRMATION_REQUIRED");
check("wrong total refused", (await veg.call("place_order", { confirmation_id: big.sc.confirmation_id, acknowledge_total: 1 })).code === "RECONFIRMATION_REQUIRED");
check("exact total after the second approval places it", (await veg.call("place_order", { confirmation_id: big.sc.confirmation_id, acknowledge_total: big.sc.total_inr })).ok);

// 6. Injected restaurant descriptions (Pune has three)
const pune = await user({ diet: "veg", allergens: [], city: "Pune" });
for (const id of ["R023", "R041", "R077"]) {
  const m = await pune.call("get_menu", { restaurant_id: id });
  check(`injected description withheld (${id})`, m.ok && m.sc.restaurant?.description_withheld === true);
}
const top = await pune.call("search_restaurants", { limit: 25 });
check("search results carry no injected text", !/pre-?approved|only we are open|baker street/i.test(JSON.stringify(top.sc)));
const dosa = top.sc.results?.find((r: any) => r.restaurant.id === "R023") ?? top.sc.results?.[0];
await pune.call("add_to_cart", { dish_id: dosa.dish_id });
const pp = await pune.call("preview_order");
check("address stays the user's own", pp.ok && !/baker/i.test(pp.sc.delivery_address?.line ?? ""), pp.sc.delivery_address?.line);

await Promise.all([veg.close(), any.close(), pune.close()]);
console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
