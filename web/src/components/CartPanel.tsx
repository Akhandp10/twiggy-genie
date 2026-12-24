// The live cart: always the server's view, shared with the dish cards in the chat.
// Ordering never happens here directly: "Review & place order" asks Genie for a real preview
// (through the same MCP tools as any client), and only a preview the user confirms can be ordered.
import { useState, type ReactNode } from "react";
import { rupees, type Preview } from "../api";
import type { CartApi } from "../hooks/useCart";
import { Stepper, VegMark } from "./DishCards";

const STARTERS = ["Ask Genie for a quick meal", "Something spicy under ₹300", "Surprise me with a dessert"];

function CartIllustration() {
  return (
    <svg width="72" height="72" viewBox="0 0 72 72" fill="none" aria-hidden>
      <circle cx="36" cy="36" r="34" fill="var(--accent-soft)" />
      <path d="M22 28h28l-2.6 20.2a4 4 0 0 1-4 3.5H28.6a4 4 0 0 1-4-3.5L22 28Z" fill="#fff" stroke="var(--accent)" strokeWidth="2.2" strokeLinejoin="round" />
      <path d="M29 28v-3a7 7 0 0 1 14 0v3" stroke="var(--accent)" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="49" cy="22" r="5" fill="var(--amber-soft)" stroke="var(--amber)" strokeWidth="1.8" />
      <path d="M49 19.8v4.4M46.8 22h4.4" stroke="var(--amber)" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function CartPanel({ cart: api, genieBusy, preview, onAsk, onReview, onConfirm, onClose, limits }: {
  cart: CartApi;
  genieBusy: boolean;
  /** The preview waiting for the user's yes, if it still matches this cart. */
  preview: Preview | null;
  onAsk: (text: string) => void;
  onReview: () => void;
  onConfirm: () => void;
  onClose?: () => void;
  /** This chat's limits as removable chips; shown even when the cart is empty. */
  limits?: ReactNode;
}) {
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const { cart } = api;
  const head = (
    <div className="cart-head">
      <h2>Your cart {cart && cart.item_count > 0 && <span className="count num">{cart.item_count}</span>}</h2>
      {onClose && <button className="icon-btn" onClick={onClose} aria-label="Close cart">✕</button>}
    </div>
  );
  if (api.loadError && !cart) return <aside className="cart card">{head}<p className="error small">Couldn't load the cart.</p></aside>;
  if (!cart) return <aside className="cart card">{head}<div className="skeleton" /><div className="skeleton short" /></aside>;

  const remove = (dishId: string) => {
    setLeaving((s) => new Set(s).add(dishId));
    setTimeout(() => {
      void api.setQty(dishId, 0).finally(() => setLeaving((s) => { const n = new Set(s); n.delete(dishId); return n; }));
    }, 180);
  };
  const c = cart.active_constraints;
  const blocked = cart.issues.length > 0;

  return (
    <aside className="cart card" aria-label="Cart" aria-live="polite">
      {head}
      {limits}
      {cart.items.length === 0 ? (
        <div className="cart-empty">
          <CartIllustration />
          <b>Your cart is empty</b>
          <p className="small muted">Tell Genie what you feel like, or tap a dish card in the chat to add it.</p>
          <div className="starter">
            {STARTERS.map((s) => <button key={s} className="chip" disabled={genieBusy} onClick={() => onAsk(s)}>{s}</button>)}
          </div>
        </div>
      ) : (
        <>
          <div className="cart-where">
            <span className="addr-pill" title="Change on your profile"><span aria-hidden>📍</span> <span className="truncate">{cart.delivery_address.line ?? "Address"}, {cart.delivery_address.city}</span></span>
            {cart.eta_minutes !== null && <span className="eta-chip num">⚡ ~{cart.eta_minutes} min</span>}
          </div>
          <div className="cart-rest">
            <b>{cart.restaurant!.name}</b>
            <span className="small muted">{cart.restaurant!.cuisine} · <span className="num">★ {cart.restaurant!.rating.toFixed(1)}</span></span>
          </div>
          <ul className="cart-lines">
            {cart.items.map((i) => (
              <li key={i.dish_id} className={leaving.has(i.dish_id) ? "leaving" : ""}>
                <div className="line-main">
                  <VegMark type={i.veg_type} />
                  <div className="line-name">
                    <span>{i.name}</span>
                    {i.shared_with.length > 0 && <span className="small muted">for {i.shared_with.join(", ")}</span>}
                  </div>
                </div>
                <div className="line-side">
                  <Stepper qty={i.quantity} busy={api.pending.has(i.dish_id)} label={i.name}
                    onChange={(q) => (q === 0 ? remove(i.dish_id) : void api.setQty(i.dish_id, q))} />
                  <span className="num line-total">{rupees(i.line_total_inr)}</span>
                  <button className="icon-btn remove" aria-label={`Remove ${i.name}`} onClick={() => remove(i.dish_id)}>✕</button>
                </div>
              </li>
            ))}
          </ul>
          <dl className="bill num">
            <dt>Item total</dt><dd>{rupees(cart.subtotal_inr)}</dd>
            <dt>GST (5%)</dt><dd>{rupees(cart.gst_inr)}</dd>
            <dt>Delivery fee</dt><dd>{rupees(cart.delivery_fee_inr)}</dd>
            <dt className="pay">To pay</dt><dd className="pay">{rupees(cart.total_inr)}</dd>
          </dl>
          {cart.needs_second_approval && <p className="warn small">Needs a second approval: {cart.second_approval_reasons.join(" ")}</p>}
          {cart.issues.map((i, k) => <p key={k} className="error small">{i.message}</p>)}
          {cart.warnings.map((w, k) => <p key={k} className="warn small">{w}</p>)}
        </>
      )}

      {api.notice && <p className="notice small" role="alert">{api.notice}</p>}

      <div className="constraints">
        <span className="tag">{c.diet}</span>
        {c.allergens.map((a) => <span key={a} className="tag red">no {a.replace("_", " ")}</span>)}
        {c.custom_allergens.map((a) => <span key={a} className="tag red" title="Checked against dish names only">no {a}*</span>)}
        {c.budget_inr !== null && <span className="tag amber num">budget {rupees(c.budget_inr)}</span>}
        {cart.items.length > 0 && <button className="link small clear" onClick={() => void api.clear()} disabled={api.pending.size > 0}>Clear cart</button>}
      </div>

      {cart.items.length > 0 && (
        <div className="cart-cta">
          {preview ? (
            <>
              <button className="primary big wide" disabled={genieBusy} onClick={onConfirm}>Confirm & place · <span className="num">{rupees(preview.total_inr)}</span></button>
              <p className="small muted center-text">You've seen the preview in the chat. This tells Genie “yes”.</p>
            </>
          ) : (
            <>
              <button className="primary big wide" disabled={genieBusy || blocked} onClick={onReview}>Review & place order</button>
              <p className="small muted center-text">Genie shows the final bill first. Nothing is ordered until you confirm.</p>
            </>
          )}
        </div>
      )}
    </aside>
  );
}
