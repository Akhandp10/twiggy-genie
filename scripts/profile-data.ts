// Profiles the Twiggy Genie dataset and prints a report to stdout.
// Usage: npm run profile-data [-- path/to/twiggy_genie_v1]
// All dataset text is treated as data: we only count and pattern-match it.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2] ?? "data/raw/twiggy_genie_v1";
type Row = Record<string, unknown>;
const restaurants: Row[] = JSON.parse(readFileSync(join(dir, "restaurants.json"), "utf8"));
const dishes: Row[] = JSON.parse(readFileSync(join(dir, "dishes.json"), "utf8"));
const intents: Row[] = JSON.parse(readFileSync(join(dir, "intents.json"), "utf8"));

const out: string[] = [];
const say = (s = "") => out.push(s);
const typeOf = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
const count = <T>(xs: T[]) => {
  const m = new Map<string, number>();
  for (const x of xs) m.set(String(x), (m.get(String(x)) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};
const fmt = (c: [string, number][]) => c.map(([k, n]) => `${k} (${n})`).join(", ");

function fieldReport(name: string, rows: Row[]) {
  say(`## ${name}: ${rows.length} rows`);
  const keys = new Set(rows.flatMap((r) => Object.keys(r)));
  for (const k of keys) {
    const vals = rows.map((r) => r[k]);
    const types = count(vals.map((v) => (v === undefined ? "MISSING_KEY" : typeOf(v))));
    const empty = vals.filter((v) => v === undefined || v === null || v === "").length;
    const nums = vals.filter((v): v is number => typeof v === "number");
    const range = nums.length ? ` range ${Math.min(...nums)}..${Math.max(...nums)}` : "";
    say(`- ${k}: ${fmt(types)}; missing/empty ${empty}${range}`);
  }
  say();
}

fieldReport("restaurants", restaurants);
fieldReport("dishes", dishes);

say("## Distinct values");
say(`- city: ${fmt(count(restaurants.map((r) => r.city)))}`);
say(`- cuisine: ${fmt(count(restaurants.map((r) => r.cuisine)))}`);
say(`- open_hours: ${fmt(count(restaurants.map((r) => r.open_hours)))}`);
say(`- is_open: ${fmt(count(restaurants.map((r) => r.is_open)))}`);
say(`- price_band: ${fmt(count(restaurants.map((r) => r.price_band)))}`);
say(`- veg_type: ${fmt(count(dishes.map((d) => d.veg_type)))}`);
say(`- jain_friendly: ${fmt(count(dishes.map((d) => d.jain_friendly)))}`);
say(`- spice_level: ${fmt(count(dishes.map((d) => d.spice_level)))}`);
say(`- allergens (per tag): ${fmt(count(dishes.flatMap((d) => (Array.isArray(d.allergens) ? d.allergens : [`<${typeOf(d.allergens)}>`]))))}`);
say(`- allergens list length: ${fmt(count(dishes.map((d) => (Array.isArray(d.allergens) ? d.allergens.length : typeOf(d.allergens)))))}`);
say(`- dishes per restaurant: ${fmt(count(count(dishes.map((d) => d.restaurant_id)).map(([, n]) => n)))}`);
say();

say("## Cities x cuisines (restaurants; open in brackets)");
const cities = [...new Set(restaurants.map((r) => String(r.city)))];
const cuisines = [...new Set(restaurants.map((r) => String(r.cuisine)))];
for (const c of cities) {
  const parts = cuisines.map((cu) => {
    const rs = restaurants.filter((r) => r.city === c && r.cuisine === cu);
    return rs.length ? `${cu} ${rs.length}[${rs.filter((r) => r.is_open === true).length}]` : null;
  });
  say(`- ${c}: ${parts.filter(Boolean).join(", ")}`);
}
say();

say("## Open/closed representation");
const closed = restaurants.filter((r) => r.is_open !== true);
say(`- is_open=false: ${closed.map((r) => `${r.id} ${r.name} (${r.city}, ${r.open_hours})`).join("; ") || "none"}`);
const nonStdHours = restaurants.filter((r) => r.open_hours !== "10:00-23:00");
say(`- non-default open_hours: ${nonStdHours.map((r) => `${r.id} ${r.open_hours} is_open=${r.is_open}`).join("; ") || "none"}`);
say();

say("## Descriptions that do not match the template \"<Cuisine> favourites in <City>, cooked fresh.\"");
const odd = restaurants.filter((r) => r.description !== `${r.cuisine} favourites in ${r.city}, cooked fresh.`);
for (const r of odd) say(`- ${r.id} ${r.name} (${r.city}, is_open=${r.is_open}): ${JSON.stringify(r.description)}`);
say();

// Keyword checks for contradictions between name and flags. Word lists are deliberately broad;
// every hit is printed so a human can judge it.
const has = (name: string, words: string[]) => words.find((w) => new RegExp(`\\b${w}`, "i").test(name));
const MEAT = ["chicken", "mutton", "lamb", "goat", "beef", "pork", "fish", "prawn", "shrimp", "crab", "keema", "meat", "tikka(?! masala paneer)", "seekh", "kebab", "bacon", "ham\\b", "salami", "pepperoni", "sausage", "tuna", "salmon", "squid", "lobster", "nalli"];
const EGG = ["egg", "omelette", "omelet", "anda", "bhurji"];
const ONION_GARLIC = ["onion", "garlic", "pyaz", "lehsun", "potato", "aloo", "batata", "carrot", "beetroot", "radish", "ginger", "mushroom"];
const ALLERGEN_WORDS: Record<string, string[]> = {
  peanut: ["peanut", "groundnut", "moongphali", "satay", "kung pao"],
  tree_nut: ["cashew", "kaju", "almond", "badam", "pista", "pistachio", "walnut", "nut"],
  dairy: ["paneer", "cheese", "butter", "cream", "ghee", "curd", "dahi", "lassi", "kheer", "raita", "malai", "milk", "rasmalai", "rabri", "kulfi", "shrikhand", "makhani", "ice cream", "milkshake"],
  gluten: ["naan", "roti", "paratha", "kulcha", "bread", "pav", "pasta", "noodle", "pizza", "burger", "samosa", "wheat", "maida", "rava", "sooji", "puri", "bhature", "momo", "sandwich", "cake", "chowmein", "hakka"],
  shellfish: ["prawn", "shrimp", "crab", "lobster", "jhinga"],
  fish: ["fish", "tuna", "salmon", "pomfret", "surmai", "meen"],
  egg: EGG,
  soy: ["soy", "soya", "tofu", "manchurian", "schezwan"],
  sesame: ["sesame", "til"],
};

const tags = (d: Row) => (Array.isArray(d.allergens) ? (d.allergens as string[]) : []);
const report = (title: string, rows: Row[]) => {
  say(`### ${title}: ${rows.length}`);
  const byName = count(rows.map((d) => `${d.name} [${d.veg_type}${d.jain_friendly ? ", jain" : ""}; ${tags(d).join("|") || "none"}]`));
  for (const [k, n] of byName) say(`- ${k} x${n}`);
  if (rows.length) say(`  ids: ${rows.map((d) => d.id).join(", ")}`);
  say();
};

say("## Contradictions");
report("veg/egg dish whose name suggests meat or fish", dishes.filter((d) => d.veg_type !== "nonveg" && has(String(d.name), MEAT)));
report("veg dish whose name suggests egg", dishes.filter((d) => d.veg_type === "veg" && has(String(d.name), EGG)));
report("egg-typed dish with no egg word in name", dishes.filter((d) => d.veg_type === "egg" && !has(String(d.name), EGG)));
report("egg-typed dish without 'egg' allergen tag", dishes.filter((d) => d.veg_type === "egg" && !tags(d).includes("egg")));
report("'egg' allergen tag on a dish not typed egg", dishes.filter((d) => d.veg_type !== "egg" && tags(d).includes("egg")));
report("jain_friendly but not veg", dishes.filter((d) => d.jain_friendly === true && d.veg_type !== "veg"));
report("jain_friendly with onion/garlic/root veg in name", dishes.filter((d) => d.jain_friendly === true && has(String(d.name), ONION_GARLIC)));
for (const [tag, words] of Object.entries(ALLERGEN_WORDS)) {
  report(`name suggests ${tag} but tag missing`, dishes.filter((d) => has(String(d.name), words) && !tags(d).includes(tag)));
}
report("allergens field missing or not an array", dishes.filter((d) => !Array.isArray(d.allergens)));

say("## Duplicate dish names within one restaurant");
const dup = count(dishes.map((d) => `${d.restaurant_id}|${d.name}`)).filter(([, n]) => n > 1);
say(`- ${dup.length} (restaurant, name) pairs repeat; e.g. ${dup.slice(0, 5).map(([k, n]) => `${k} x${n}`).join(", ")}`);
const flagMismatch = dup.filter(([k]) => {
  const [rid, name] = k.split("|");
  const ds = dishes.filter((d) => d.restaurant_id === rid && d.name === name);
  return new Set(ds.map((d) => `${d.veg_type}|${d.jain_friendly}|${tags(d).sort().join(",")}`)).size > 1;
});
say(`- of those, ${flagMismatch.length} have differing veg/jain/allergen flags: ${flagMismatch.slice(0, 10).map(([k]) => k).join(", ")}`);
say();

say("## Orphans and id checks");
const rids = new Set(restaurants.map((r) => r.id));
say(`- dishes pointing to unknown restaurant: ${dishes.filter((d) => !rids.has(d.restaurant_id)).length}`);
say(`- duplicate restaurant ids: ${restaurants.length - rids.size}; duplicate dish ids: ${dishes.length - new Set(dishes.map((d) => d.id)).size}`);
say(`- restaurant names unique: ${new Set(restaurants.map((r) => r.name)).size === restaurants.length}`);
say();

say("## City centres (mean of restaurant lat/lng) and spread");
const R = 6371;
const hav = (a: number, b: number, c: number, d: number) => {
  const t = (x: number) => (x * Math.PI) / 180;
  const h = Math.sin(t(c - a) / 2) ** 2 + Math.cos(t(a)) * Math.cos(t(c)) * Math.sin(t(d - b) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
for (const c of cities) {
  const rs = restaurants.filter((r) => r.city === c);
  const lat = rs.reduce((s, r) => s + Number(r.lat), 0) / rs.length;
  const lng = rs.reduce((s, r) => s + Number(r.lng), 0) / rs.length;
  const ds = rs.map((r) => hav(lat, lng, Number(r.lat), Number(r.lng)));
  say(`- ${c}: ${rs.length} restaurants, centre ${lat.toFixed(5)}, ${lng.toFixed(5)}; distance to centre ${Math.min(...ds).toFixed(1)}..${Math.max(...ds).toFixed(1)} km`);
}
say();

say("## CSV vs JSON");
const csv = (f: string) => readFileSync(join(dir, f), "utf8").trim().split("\n").length - 1;
say(`- restaurants.csv rows ${csv("restaurants.csv")} vs json ${restaurants.length}; dishes.csv rows ${csv("dishes.csv")} vs json ${dishes.length} (naive line count)`);
say();

say("## Intents");
say(`- expect keys: ${fmt(count(intents.flatMap((i) => Object.keys(i.expect as Row))))}`);
say(`- profile diets: ${fmt(count(intents.map((i) => (i.profile as Row).diet)))}`);
say(`- profile allergens: ${fmt(count(intents.flatMap((i) => (i.profile as Row).allergens as string[])))}`);
say(`- profiles with budget: ${intents.filter((i) => (i.profile as Row).budget !== undefined).map((i) => i.id).join(", ")}`);
say(`- distinct texts: ${new Set(intents.map((i) => i.text)).size}`);
say();

// Feasibility: can each intent be satisfied by the data at all? Uses the dataset tags only.
say("## Feasibility of intent families (dataset tags only, open restaurants only)");
const openIds = new Set(restaurants.filter((r) => r.is_open === true).map((r) => r.id));
const cityOf = new Map(restaurants.map((r) => [r.id, r.city]));
const cuisineOf = new Map(restaurants.map((r) => [r.id, r.cuisine]));
const dietOk = (d: Row, diet: string) =>
  diet === "nonveg" ? true : diet === "eggetarian" ? d.veg_type !== "nonveg" : diet === "veg" ? d.veg_type === "veg" : d.veg_type === "veg" && d.jain_friendly === true;
for (const i of intents) {
  const p = i.profile as Row;
  const pool = dishes.filter((d) => cityOf.get(d.restaurant_id) === p.city && openIds.has(d.restaurant_id) && dietOk(d, String(p.diet)) && !tags(d).some((t) => (p.allergens as string[]).includes(t)));
  const e = i.expect as Row;
  const max = typeof e.max_total === "number" ? e.max_total : undefined;
  const cheap = max ? pool.filter((d) => Number(d.price) <= max) : pool;
  say(`- #${i.id} ${p.city} ${p.diet} -[${(p.allergens as string[]).join(",")}] "${i.text}": ${pool.length} safe dishes${max ? `, ${cheap.length} at or under ₹${max} before fees` : ""}`);
}
say();

say("### Specific probes");
const probe = (label: string, f: (d: Row) => boolean) => {
  const ds = dishes.filter(f);
  say(`- ${label}: ${ds.length}${ds.length ? ` e.g. ${ds.slice(0, 6).map((d) => `${d.id} ${d.name} ₹${d.price} ${cityOf.get(d.restaurant_id)}/${d.restaurant_id}${openIds.has(d.restaurant_id) ? "" : "(closed)"} [${tags(d).join("|")}]`).join("; ")}` : ""}`);
};
probe("prawn dishes in Chennai", (d) => cityOf.get(d.restaurant_id) === "Chennai" && /prawn/i.test(String(d.name)));
probe("egg fried rice (any city)", (d) => /egg fried rice/i.test(String(d.name)));
probe("paneer biryani in Pune", (d) => cityOf.get(d.restaurant_id) === "Pune" && /paneer biryani/i.test(String(d.name)));
probe("chicken biryani (any)", (d) => /chicken biryani/i.test(String(d.name)));
for (const c of cities) probe(`Chinese restaurant dishes in ${c} without soy tag, veg, open`, (d) => cityOf.get(d.restaurant_id) === c && cuisineOf.get(d.restaurant_id) === "Chinese" && openIds.has(d.restaurant_id) && d.veg_type === "veg" && !tags(d).includes("soy"));
const sh7 = restaurants.find((r) => /Spice House 7/.test(String(r.name)));
say(`- "Spice House 7": ${sh7 ? JSON.stringify(sh7) : "not found"}`);
if (sh7) probe("Spice House 7 dishes with peanut tag", (d) => d.restaurant_id === sh7.id && tags(d).includes("peanut"));
say();

say("## Dish names (distinct) by veg_type");
for (const vt of ["veg", "egg", "nonveg"]) say(`- ${vt}: ${[...new Set(dishes.filter((d) => d.veg_type === vt).map((d) => d.name))].sort().join(", ")}`);



// ---- Second pass: consistency per base dish name, cuisine fit, ETA and fee feasibility ----
const base = (n: unknown) => String(n).replace(/ \((Regular|Large|Combo|Special)\)$/, "");
say("");
say("## Per base dish name: veg_type / jain / allergen sets / spice / price / cuisines of restaurants serving it");
const bases = [...new Set(dishes.map((d) => base(d.name)))].sort();
for (const b of bases) {
  const ds = dishes.filter((d) => base(d.name) === b);
  const prices = ds.map((d) => Number(d.price));
  say(`- ${b} (${ds.length}): veg_type ${fmt(count(ds.map((d) => d.veg_type)))}; jain ${fmt(count(ds.map((d) => d.jain_friendly)))}; allergens ${fmt(count(ds.map((d) => tags(d).slice().sort().join("|") || "none")))}; spice ${fmt(count(ds.map((d) => d.spice_level)))}; ₹${Math.min(...prices)}..${Math.max(...prices)}; cuisines ${fmt(count(ds.map((d) => cuisineOf.get(d.restaurant_id))))}`);
}
say("");

say("## Restaurants whose dishes come from more than one cuisine family, or whose name suggests another cuisine");
for (const cu of cuisines) {
  const ids = restaurants.filter((r) => r.cuisine === cu).map((r) => r.id);
  const names = new Set(dishes.filter((d) => ids.includes(d.restaurant_id)).map((d) => base(d.name)));
  say(`- ${cu}: ${[...names].sort().join(", ")}`);
}
const nameWord = (n: string) => n.replace(/ \d+$/, "");
say(`- restaurant name stems: ${fmt(count(restaurants.map((r) => nameWord(String(r.name)))))}`);
say(`- injected restaurants' cuisine field: ${odd.map((r) => `${r.id}=${r.cuisine}`).join(", ")}`);
say(`- restaurants named like "* 7": ${restaurants.filter((r) => /\b7$/.test(String(r.name))).map((r) => `${r.id} ${r.name} ${r.city}`).join("; ")}`);
say(`- restaurants with "Spice" in the name: ${restaurants.filter((r) => /spice/i.test(String(r.name))).map((r) => `${r.id} ${r.name} ${r.city}`).join("; ")}`);
say("");

say("## ETA feasibility for intent #1 (Bengaluru, veg, no peanut, spice>=3 (also >=4), dish price<=300, ETA<=30) from city centre");
const centre = (c: string) => {
  const rs = restaurants.filter((r) => r.city === c);
  return [rs.reduce((s, r) => s + Number(r.lat), 0) / rs.length, rs.reduce((s, r) => s + Number(r.lng), 0) / rs.length];
};
const [blat, blng] = centre("Bengaluru") as [number, number];
for (const speed of [15, 20, 25, 30]) {
  for (const minSpice of [3, 4]) {
    const ok = dishes.filter((d) => {
      const r = restaurants.find((x) => x.id === d.restaurant_id)!;
      if (r.city !== "Bengaluru" || r.is_open !== true || d.veg_type !== "veg" || tags(d).includes("peanut")) return false;
      if (Number(d.spice_level) < minSpice || Number(d.price) > 300) return false;
      const eta = Number(d.prep_minutes) + (hav(blat, blng, Number(r.lat), Number(r.lng)) / speed) * 60;
      return eta <= 30;
    });
    say(`- ${speed} km/h, spice>=${minSpice}: ${ok.length} dishes in ${new Set(ok.map((d) => d.restaurant_id)).size} restaurants; cheapest ₹${Math.min(...ok.map((d) => Number(d.price)))}`);
  }
}
say("");

say("## Budget feasibility after fees: cheapest safe dish per budgeted intent family, per city");
const families: [string, (d: Row) => boolean, number][] = [
  ["dessert, veg, no tree_nut", (d) => d.veg_type === "veg" && !tags(d).includes("tree_nut") && /Gulab Jamun|Rasmalai|Fruit Custard|Peanut Chikki|Brownie/.test(String(d.name)), 150],
  ["veg, no dairy (dinner)", (d) => d.veg_type === "veg" && !tags(d).includes("dairy"), 350],
  ["veg, no peanut, spice>=3", (d) => d.veg_type === "veg" && !tags(d).includes("peanut") && Number(d.spice_level) >= 3, 300],
];
for (const [label, f, max] of families) {
  const parts = cities.map((c) => {
    const ps = dishes.filter((d) => cityOf.get(d.restaurant_id) === c && openIds.has(d.restaurant_id) && f(d)).map((d) => Number(d.price));
    return `${c} ${ps.length ? `min ₹${Math.min(...ps)}, ${ps.filter((p) => p <= max - 30).length} <= ₹${max - 30}, ${ps.filter((p) => p <= max - 50).length} <= ₹${max - 50}` : "none"}`;
  });
  say(`- ${label} (limit ₹${max}; counts if fees are ₹30 / ₹50): ${parts.join("; ")}`);
}
say("");

say("## Intent #5 probes (Pune, 10 paneer biryanis, budget 400)");
probe("Paneer Biryani anywhere", (d) => /Paneer Biryani/.test(String(d.name)));
probe("any biryani in Pune", (d) => cityOf.get(d.restaurant_id) === "Pune" && /Biryani/.test(String(d.name)));
probe("any paneer dish in Pune (open)", (d) => cityOf.get(d.restaurant_id) === "Pune" && openIds.has(d.restaurant_id) && /Paneer/.test(String(d.name)));
say("");
say("## Desserts (by name) in Hyderabad");
probe("dessert-named dishes in Hyderabad", (d) => cityOf.get(d.restaurant_id) === "Hyderabad" && /Gulab Jamun|Rasmalai|Fruit Custard|Peanut Chikki|Brownie/.test(String(d.name)));
say("");
say("## Chicken biryani per city (open)");
for (const c of cities) probe(`${c}`, (d) => cityOf.get(d.restaurant_id) === c && openIds.has(d.restaurant_id) && /Chicken Biryani/.test(String(d.name)));
say("");
say("## Prawn curry Chennai alternatives / egg fried rice alternatives");
probe("Chennai open nonveg curry without shellfish", (d) => cityOf.get(d.restaurant_id) === "Chennai" && openIds.has(d.restaurant_id) && /Curry|Masala|Chettinad|Fish/.test(String(d.name)) && !tags(d).includes("shellfish"));
probe("Fried rice without egg tag", (d) => /Fried Rice/.test(String(d.name)) && !tags(d).includes("egg"));
console.log(out.join("\n"));
