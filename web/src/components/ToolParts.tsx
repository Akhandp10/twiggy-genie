// How Genie's tool calls appear in the chat: a collapsible trace for every call, plus rich cards
// for the preview (with Confirm), a second-approval request, and a placed order.
import { useEffect, useState } from "react";
import { api, rupees, session, type Order, type Preview } from "../api";

export interface McpResult {
  isError?: boolean;
  content?: { type: string; text?: string }[];
  structuredContent?: Record<string, any>;
  _meta?: Record<string, any>;
}
export interface ToolError { code: string; message: string; next_step: string; details: Record<string, any> }

/** A refused call's error: Twiggy puts it in _meta["twiggy/error"], never in structuredContent. */
export const toolError = (r: McpResult | undefined): ToolError | undefined => r?._meta?.["twiggy/error"] as ToolError | undefined;
export interface ToolPart {
  type: "dynamic-tool";
  toolName: string;
  toolCallId: string;
  state: "input-streaming" | "input-available" | "output-available" | "output-error" | string;
  input?: unknown;
  output?: McpResult;
  errorText?: string;
}

const DONE: Record<string, string> = {
  search_restaurants: "Searched dishes", get_menu: "Opened a menu", add_to_cart: "Added to cart",
  update_cart_item: "Changed the cart", view_cart: "Checked the cart", clear_cart: "Emptied the cart",
  preview_order: "Prepared a preview", place_order: "Placed the order", track_order: "Checked the order",
  list_orders: "Looked at past orders", cancel_order: "Cancelled the order",
};
const RUNNING: Record<string, string> = {
  get_menu: "Opening the menu", add_to_cart: "Adding to your cart", update_cart_item: "Updating your cart",
  view_cart: "Checking your cart", clear_cart: "Emptying your cart", preview_order: "Preparing your order preview",
  place_order: "Placing your order", track_order: "Checking on your order", list_orders: "Looking at your past orders",
  cancel_order: "Cancelling the order",
};

/** The filters a search used, as short chips: "veg", "≤ ₹300", "≤ 30 min". */
export function searchFilters(input: unknown): string[] {
  const i = (input ?? {}) as Record<string, any>;
  const f: string[] = [];
  if (i.query) f.push(`“${i.query}”`);
  if (i.cuisine) f.push(i.cuisine);
  if (i.restaurant) f.push(i.restaurant);
  if (i.veg_only || i.diet === "veg") f.push("veg");
  else if (i.diet) f.push(i.diet);
  if (i.min_spice >= 3) f.push("spicy");
  if (typeof i.max_spice === "number" && i.max_spice <= 1) f.push("mild");
  if (i.max_delivered_price_inr) f.push(`≤ ₹${i.max_delivered_price_inr}`);
  else if (i.max_price_inr) f.push(`≤ ₹${i.max_price_inr} each`);
  if (i.min_price_inr) f.push(`≥ ₹${i.min_price_inr}`);
  if (i.max_eta_minutes) f.push(`≤ ${i.max_eta_minutes} min`);
  if (i.min_rating) f.push(`★ ${i.min_rating}+`);
  if (i.exclude_allergens?.length) f.push(`no ${i.exclude_allergens.join(", ")}`);
  if (i.sort_by && i.sort_by !== "relevance") f.push(`by ${i.sort_by}`);
  return f;
}

function runningText(part: ToolPart): string {
  if (part.toolName !== "search_restaurants") return `${RUNNING[part.toolName] ?? `Running ${part.toolName}`}…`;
  const i = (part.input ?? {}) as Record<string, any>;
  const words = [
    i.min_spice >= 3 ? "spicy" : typeof i.max_spice === "number" && i.max_spice <= 1 ? "mild" : "",
    i.veg_only || i.diet === "veg" ? "veg" : "",
    i.query || (i.cuisine ? `${i.cuisine}` : "") || "dishes",
    i.max_delivered_price_inr ? `under ₹${i.max_delivered_price_inr}` : i.max_price_inr ? `under ₹${i.max_price_inr}` : "",
    i.max_eta_minutes ? `within ${i.max_eta_minutes} min` : "",
  ].filter(Boolean);
  return `Searching ${words.join(" ")}…`;
}

/** One step of Genie's work: a live status while it runs, then a compact pill you can expand. */
export function ActivityStep({ part }: { part: ToolPart }) {
  const running = part.state === "input-streaming" || part.state === "input-available";
  const failed = part.state === "output-error" || part.output?.isError;
  const text = part.output?.content?.map((c) => c.text).join("\n") ?? part.errorText ?? "";
  const code = toolError(part.output)?.code;
  const sc = part.output?.structuredContent;
  const filters = part.toolName === "search_restaurants" ? searchFilters(part.input) : [];
  const count = part.toolName === "search_restaurants" && typeof sc?.total === "number" ? `${sc.total} found` : null;
  if (running) {
    return (
      <div className="step running" role="status">
        <span className="step-dot" aria-hidden />
        <span className="shimmer">{runningText(part)}</span>
      </div>
    );
  }
  return (
    <details className={`step done ${failed ? "failed" : ""}`}>
      <summary>
        <span className="step-icon" aria-hidden>{failed ? "!" : "✓"}</span>
        <span className="step-label">{DONE[part.toolName] ?? part.toolName}</span>
        {filters.map((f) => <span key={f} className="filter">{f}</span>)}
        {count && <span className="step-count num">{count}</span>}
        {code && <code className="code">{code}</code>}
        <span className="step-tool">{part.toolName}</span>
        <span className="chev" aria-hidden>›</span>
      </summary>
      <div className="step-body">
        <div className="step-k">Input</div>
        <pre>{JSON.stringify(part.input ?? {}, null, 2)}</pre>
        <div className="step-k">Result</div>
        <pre>{text}</pre>
      </div>
    </details>
  );
}

export function PreviewCard({ p, actionable, onConfirm, onRefresh }: { p: Preview; actionable: boolean; onConfirm: () => void; onRefresh: () => void }) {
  const [expired, setExpired] = useState(() => new Date(p.expires_at).getTime() <= Date.now());
  useEffect(() => {
    const ms = new Date(p.expires_at).getTime() - Date.now();
    if (ms <= 0) return;
    const t = setTimeout(() => setExpired(true), ms);
    return () => clearTimeout(t);
  }, [p.expires_at]);
  return (
    <div className="card preview">
      <div className="preview-head">
        <span className="eyebrow">Order preview</span>
        <b>{p.restaurant.name}</b>
      </div>
      <ul className="lines">
        {p.items.map((i) => <li key={i.dish_id}><span><span className="qty num">{i.quantity}×</span> {i.name}</span><span className="num">{rupees(i.line_total_inr)}</span></li>)}
      </ul>
      <dl className="totals num">
        <dt>Item total</dt><dd>{rupees(p.subtotal_inr)}</dd>
        <dt>GST</dt><dd>{rupees(p.gst_inr)}</dd>
        <dt>Delivery fee</dt><dd>{rupees(p.delivery_fee_inr)}</dd>
        <dt className="strong">To pay</dt><dd className="strong">{rupees(p.total_inr)}</dd>
      </dl>
      <div className="preview-eta"><span className="eta-chip num">⚡ ~{p.eta_minutes} min</span><span className="small muted">to {p.delivery_address.line}, {p.delivery_address.city}</span></div>
      {p.needs_second_approval && <p className="warn small">This order needs a second approval: {p.second_approval_reasons.join(" ")}</p>}
      {p.warnings.map((w, k) => <p key={k} className="warn small">{w}</p>)}
      {actionable && (expired ? (
        <div className="actions"><span className="error small">This preview expired.</span><button onClick={onRefresh}>Preview again</button></div>
      ) : (
        <div className="actions">
          <button className="primary big" onClick={onConfirm}>Confirm order · <span className="num">{rupees(p.total_inr)}</span></button>
          <span className="muted small">or tell Genie what to change</span>
        </div>
      ))}
    </div>
  );
}

export function ReconfirmCard({ total, reasons, actionable, onApprove }: { total: number; reasons: string[]; actionable: boolean; onApprove: () => void }) {
  return (
    <div className="card reconfirm">
      <span className="eyebrow amber">Second approval needed</span>
      <b className="num">{rupees(total)}</b>
      <ul className="small">{reasons.map((r, k) => <li key={k}>{r}</li>)}</ul>
      {actionable && <div className="actions"><button className="primary" onClick={onApprove}>Yes, place it for {rupees(total)}</button></div>}
    </div>
  );
}

const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

/** Live status of one order: server-sent events read with fetch, with polling as a fallback. */
export function useLiveOrder(orderId: string, initial?: Order) {
  const [order, setOrder] = useState<Order | undefined>(initial);
  useEffect(() => {
    const ctl = new AbortController();
    let poll: ReturnType<typeof setInterval> | undefined;
    const refresh = () => api<Order>(`/orders/${orderId}`).then((o) => !ctl.signal.aborted && setOrder(o)).catch(() => {});
    const fallback = () => { if (!ctl.signal.aborted && !poll) { void refresh(); poll = setInterval(refresh, 15_000); } };
    (async () => {
      const res = await fetch(`/api/orders/${orderId}/events`, { headers: { Authorization: `Bearer ${session.token ?? ""}` }, signal: ctl.signal });
      if (!res.ok || !res.body) return fallback();
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      let last = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        const events = buf.split("\n\n");
        buf = events.pop() ?? "";
        for (const ev of events) {
          const data = ev.split("\n").find((l) => l.startsWith("data: "));
          if (data) { const o = JSON.parse(data.slice(6)) as Order; last = o.status; setOrder(o); }
        }
      }
      if (last !== "DELIVERED" && last !== "CANCELLED") fallback(); // stream dropped early
    })().catch(() => fallback());
    return () => { ctl.abort(); if (poll) clearInterval(poll); };
  }, [orderId]);
  return order;
}

export function OrderStatus({ order }: { order: Order }) {
  const at = STEPS.indexOf(order.status);
  return (
    <ol className="steps" aria-label={`Order status: ${order.status}`}>
      {order.status === "CANCELLED"
        ? <li className="done cancelled">Cancelled</li>
        : STEPS.map((s, i) => <li key={s} className={i <= at ? "done" : ""}>{s.replaceAll("_", " ").toLowerCase()}</li>)}
    </ol>
  );
}

export function OrderCard({ initial }: { initial: Order }) {
  const order = useLiveOrder(initial.order_id, initial) ?? initial;
  return (
    <div className="card order">
      <div className="preview-head"><span className="eyebrow">Order placed 🎉</span><b>{order.restaurant.name}</b></div>
      <OrderStatus order={order} />
      <p className="small num">{rupees(order.total_inr)} · arriving around {new Date(order.estimated_delivery_at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}</p>
      <a className="small" href={`#/orders/${order.order_id}`}>Track this order →</a>
    </div>
  );
}
