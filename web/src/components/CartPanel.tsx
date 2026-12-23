// Live cart: always the server's view (GET /api/cart), refreshed whenever Genie's tools run.
import { useEffect, useState } from "react";
import { api, rupees, type Cart } from "../api";

export function CartPanel({ refreshKey }: { refreshKey: number }) {
  const [cart, setCart] = useState<Cart | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    api<Cart>("/cart").then((c) => { if (live) { setCart(c); setError(false); } }).catch(() => live && setError(true));
    return () => { live = false; };
  }, [refreshKey]);

  if (error) return <aside className="cart card"><h2>Cart</h2><p className="error">Couldn't load the cart.</p></aside>;
  if (!cart) return <aside className="cart card"><h2>Cart</h2><p className="muted">Loading…</p></aside>;
  const c = cart.active_constraints;
  return (
    <aside className="cart card" aria-live="polite">
      <h2>Cart {cart.item_count > 0 && <span className="pill">{cart.item_count}</span>}</h2>
      {cart.items.length === 0 ? (
        <p className="muted">Empty. Ask Genie for something.</p>
      ) : (
        <>
          <p className="small"><b>{cart.restaurant!.name}</b> · {cart.restaurant!.cuisine} · {cart.eta_minutes} min</p>
          <ul className="lines">
            {cart.items.map((i) => (
              <li key={i.dish_id}>
                <span><span className={`dot ${i.veg_type}`} aria-label={i.veg_type} /> {i.quantity} × {i.name}</span>
                <span>{rupees(i.line_total_inr)}</span>
              </li>
            ))}
          </ul>
          <dl className="totals">
            <dt>Subtotal</dt><dd>{rupees(cart.subtotal_inr)}</dd>
            <dt>GST</dt><dd>{rupees(cart.gst_inr)}</dd>
            <dt>Delivery</dt><dd>{rupees(cart.delivery_fee_inr)}</dd>
            <dt className="strong">Total</dt><dd className="strong">{rupees(cart.total_inr)}</dd>
          </dl>
          {cart.needs_second_approval && <p className="warn small">Needs a second approval: {cart.second_approval_reasons.join(" ")}</p>}
          {cart.issues.map((i, k) => <p key={k} className="error small">{i.message}</p>)}
        </>
      )}
      <div className="constraints small">
        <span className="tag">{c.diet}</span>
        {c.allergens.map((a) => <span key={a} className="tag red">no {a.replace("_", " ")}</span>)}
        {c.custom_allergens.map((a) => <span key={a} className="tag red" title="Checked against dish names only">no {a}*</span>)}
        {c.budget_inr !== null && <span className="tag">budget {rupees(c.budget_inr)}</span>}
      </div>
      <p className="small muted">Delivering to {cart.delivery_address.line}, {cart.delivery_address.city}</p>
      {cart.warnings.map((w, k) => <p key={k} className="warn small">{w}</p>)}
    </aside>
  );
}
