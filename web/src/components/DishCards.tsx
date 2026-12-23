// Dishes Genie found (search results or an opened menu), as cards inside the conversation.
// "+ Add" turns into a quantity stepper that changes the same cart as the cart panel.
// The dataset has no photos, so each card gets a styled placeholder picked from the dish name.
import type { CartApi } from "../hooks/useCart";
import { rupees } from "../api";

export interface DishCardData {
  dish_id: string; name: string; price_inr: number; veg_type: "veg" | "egg" | "nonveg";
  spice_level: number; rating: number; eta_minutes: number | null;
  restaurant: { name: string; cuisine: string };
}

/** Dish cards from one tool result, or [] when the tool returned none. */
export function dishesFrom(toolName: string, sc: Record<string, any> | undefined): DishCardData[] {
  if (!sc) return [];
  if (toolName === "search_restaurants" && Array.isArray(sc.results)) {
    return sc.results.map((r: any) => ({ ...r, restaurant: { name: r.restaurant.name, cuisine: r.restaurant.cuisine } }));
  }
  if (toolName === "get_menu" && Array.isArray(sc.dishes) && sc.restaurant) {
    return sc.dishes.filter((d: any) => d.can_order).map((d: any) => ({
      ...d, eta_minutes: sc.restaurant.eta_minutes ?? null, restaurant: { name: sc.restaurant.name, cuisine: sc.restaurant.cuisine },
    }));
  }
  return [];
}

const ART: [RegExp, string][] = [
  [/biryani|pulao/i, "🍛"], [/dosa|uttapam|appam/i, "🫓"], [/idli|vada/i, "🍘"], [/pizza/i, "🍕"], [/burger/i, "🍔"],
  [/noodle|chowmein|hakka|ramen|pho/i, "🍜"], [/momo|dumpling|gyoza/i, "🥟"], [/roll|wrap|kathi|frankie|shawarma/i, "🌯"],
  [/fried rice|rice|khichdi/i, "🍚"], [/soup|rasam|sambar/i, "🍲"], [/salad|bowl/i, "🥗"], [/prawn|shrimp/i, "🦐"],
  [/fish|pomfret|surmai|crab/i, "🐟"], [/chicken|tikka|tandoori|kebab|kabab/i, "🍗"], [/mutton|lamb|keema/i, "🍖"],
  [/egg|omelette|anda/i, "🍳"], [/paneer|cheese/i, "🧀"], [/sandwich|toast/i, "🥪"], [/pav|bhaji|vada pav/i, "🥙"],
  [/chaat|puri|pani|bhel|samosa|pakora|tikki/i, "🧆"], [/cake|brownie|pastry/i, "🍰"], [/ice cream|kulfi|sundae/i, "🍨"],
  [/gulab|jamun|halwa|kheer|rasgulla|jalebi|payasam|ladoo/i, "🍮"], [/coffee|chai|tea/i, "☕"],
  [/lassi|shake|juice|soda|cooler|mojito|lemonade/i, "🥤"], [/naan|roti|paratha|kulcha/i, "🫓"], [/curry|masala|dal|korma/i, "🍛"],
];
const BY_CUISINE: Record<string, string> = {
  "South Indian": "🫓", Chinese: "🥡", "Street Food": "🧆", Healthy: "🥗", "North Indian": "🍛", Seafood: "🦐", Biryani: "🍛", Desserts: "🍨",
};
const TINTS = ["#FDF1E4", "#EAF4EE", "#FBEDEA", "#EEF1FA", "#FFF6DA", "#F2EDF8"];

function art(d: DishCardData) {
  const emoji = ART.find(([re]) => re.test(d.name))?.[1] ?? BY_CUISINE[d.restaurant.cuisine] ?? "🍽️";
  let h = 0;
  for (const ch of d.dish_id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return { emoji, tint: TINTS[h % TINTS.length] };
}

export function VegMark({ type }: { type: string }) {
  const label = type === "nonveg" ? "Non-veg" : type === "egg" ? "Contains egg" : "Veg";
  return <span className={`vegmark ${type}`} role="img" aria-label={label} title={label}><i /></span>;
}

export function Spice({ level }: { level: number }) {
  if (level <= 0) return null;
  return (
    <span className="spice" aria-label={`Spice level ${level} of 5`} title={`Spice ${level}/5`}>
      {Array.from({ length: 5 }, (_, i) => <i key={i} className={i < level ? "on" : ""} />)}
    </span>
  );
}

export function Stepper({ qty, busy, onChange, label }: { qty: number; busy: boolean; onChange: (q: number) => void; label: string }) {
  return (
    <span className={`stepper ${busy ? "busy" : ""}`}>
      <button type="button" aria-label={`One less ${label}`} disabled={busy} onClick={() => onChange(qty - 1)}>−</button>
      <span className="num" aria-live="polite">{qty}</span>
      <button type="button" aria-label={`One more ${label}`} disabled={busy} onClick={() => onChange(qty + 1)}>+</button>
    </span>
  );
}

export function DishCards({ dishes, cart }: { dishes: DishCardData[]; cart: CartApi }) {
  if (dishes.length === 0) return null;
  const qty = new Map(cart.cart?.items.map((i) => [i.dish_id, i.quantity]) ?? []);
  return (
    <div className="dish-strip" role="list" aria-label="Dishes Genie found">
      {dishes.slice(0, 8).map((d) => {
        const { emoji, tint } = art(d);
        const q = qty.get(d.dish_id) ?? 0;
        const busy = cart.pending.has(d.dish_id);
        return (
          <article key={d.dish_id} className="dish-card" role="listitem">
            <div className="dish-art" style={{ background: tint }} aria-hidden>
              <span>{emoji}</span>
              {d.eta_minutes !== null && <span className="eta-pill num">⚡ {d.eta_minutes} min</span>}
            </div>
            <div className="dish-body">
              <div className="dish-title"><VegMark type={d.veg_type} /><b title={d.name}>{d.name}</b></div>
              <div className="dish-meta"><span className="truncate">{d.restaurant.name}</span></div>
              <div className="dish-meta">
                <span className="rating num">★ {d.rating.toFixed(1)}</span>
                <Spice level={d.spice_level} />
              </div>
              <div className="dish-foot">
                <span className="price num">{rupees(d.price_inr)}</span>
                {q > 0
                  ? <Stepper qty={q} busy={busy} label={d.name} onChange={(n) => void cart.setQty(d.dish_id, n)} />
                  : <button type="button" className="add-btn" disabled={busy} onClick={() => void cart.add(d.dish_id)} aria-label={`Add ${d.name}`}>{busy ? "…" : "+ Add"}</button>}
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );
}
