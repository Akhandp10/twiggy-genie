// Group orders: the host shares a link; friends add dishes filtered by their own diet and allergens.
import { useCallback, useEffect, useState } from "react";
import { api, ApiError, rupees } from "../api";

interface GroupView {
  code: string; is_host: boolean; host_name: string; expires_at: string;
  restaurant: { id: string; name: string; cuisine: string; eta_minutes?: number };
  dishes: { dish_id: string; name: string; price_inr: number; veg_type: string; spice_level: number; can_order: boolean }[];
  blocked_for_you: number; members: string[];
  cart: { items: { dish_id: string; name: string; quantity: number; line_total_inr: number; for: string[]; mine: boolean }[]; total_inr: number; issues: { message: string }[] };
}

function StartGroup() {
  const [err, setErr] = useState<string | null>(null);
  const start = async () => {
    try { location.hash = `#/group/${(await api<GroupView>("/groups", { method: "POST", body: {} })).code}`; }
    catch (e) { setErr(e instanceof ApiError ? `${e.body.message} ${e.body.next_step ?? ""}` : "Could not start a group."); }
  };
  return (
    <section className="card">
      <h2>Group order</h2>
      <p>Order together from one restaurant. Friends open your link, sign in, and add dishes. Each dish is checked against the diet and allergies of the person it's for. You review the total and confirm, as usual.</p>
      <p className="small muted">Start by asking Genie for a restaurant and adding one dish, so the group knows where you're ordering from.</p>
      <button className="primary" onClick={start}>Start a group from my cart's restaurant</button>
      {err && <p className="error small">{err}</p>}
    </section>
  );
}

export function GroupPage({ code }: { code?: string }) {
  const [g, setG] = useState<GroupView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = useCallback(async (p: Promise<GroupView>) => {
    try { setG(await p); setErr(null); }
    catch (e) { setErr(e instanceof ApiError ? e.body.message : "Something went wrong."); }
  }, []);
  useEffect(() => {
    if (!code) return;
    void run(api<GroupView>(`/groups/${code}/join`, { method: "POST" })); // joining is idempotent
    const t = setInterval(() => void run(api<GroupView>(`/groups/${code}`)), 5000);
    return () => clearInterval(t);
  }, [code, run]);

  if (!code) return <StartGroup />;
  if (!g) return <div className="card">{err ? <p className="error">{err}</p> : <p className="muted">Joining…</p>}</div>;
  const link = `${location.origin}/#/group/${g.code}`;
  return (
    <div className="two-col">
      <section className="card">
        <h2>{g.restaurant.name}</h2>
        <p className="small muted">{g.is_host ? "Your group order" : `${g.host_name}'s group order`} · {g.members.join(", ")}</p>
        {g.blocked_for_you > 0 && <p className="small muted">{g.blocked_for_you} dishes are hidden because they don't fit your diet or allergies.</p>}
        <ul className="lines">
          {g.dishes.map((d) => (
            <li key={d.dish_id}>
              <span><span className={`dot ${d.veg_type === "nonveg" ? "nonveg" : d.veg_type === "egg" ? "egg" : ""}`} /> {d.name} <span className="muted small">{rupees(d.price_inr)}</span></span>
              <button disabled={!d.can_order} onClick={() => run(api(`/groups/${g.code}/items`, { method: "POST", body: { dish_id: d.dish_id } }))}>Add</button>
            </li>
          ))}
        </ul>
      </section>
      <section className="card">
        <h2>Group cart</h2>
        {g.is_host && (
          <div className="token"><code>{link}</code><button onClick={() => navigator.clipboard.writeText(link)}>Copy link</button></div>
        )}
        {g.cart.items.length === 0 ? <p className="muted">Nothing yet.</p> : (
          <ul className="lines">
            {g.cart.items.map((i) => (
              <li key={i.dish_id}>
                <span>{i.quantity} × {i.name}{i.for.length > 0 && <span className="muted small"> · for {i.for.join(", ")}</span>}</span>
                <span>{rupees(i.line_total_inr)} {i.mine && <button className="link" onClick={() => run(api(`/groups/${g.code}/items/${i.dish_id}`, { method: "DELETE" }))}>Remove</button>}</span>
              </li>
            ))}
          </ul>
        )}
        <p><b>Total {rupees(g.cart.total_inr)}</b> <span className="small muted">incl. GST and delivery</span></p>
        {g.cart.issues.map((x, k) => <p key={k} className="warn small">{x.message}</p>)}
        {g.is_host
          ? <p className="small">When everyone's done, <a href="#/chat">ask Genie</a> to preview and place the order. Totals over ₹2,000 or your budget need a second approval.</p>
          : <p className="small muted">{g.host_name} will review and confirm the order.</p>}
        {err && <p className="error small">{err}</p>}
      </section>
    </div>
  );
}
