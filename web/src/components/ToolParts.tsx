// How Genie's tool calls appear in the chat: a collapsible trace for every call, plus rich cards
// for the preview (with Confirm), a second-approval request, and a placed order.
import { useEffect, useState } from "react";
import { api, rupees, type Order, type Preview } from "../api";

export interface McpResult {
  isError?: boolean;
  content?: { type: string; text?: string }[];
  structuredContent?: Record<string, any>;
}
export interface ToolPart {
  type: "dynamic-tool";
  toolName: string;
  toolCallId: string;
  state: "input-streaming" | "input-available" | "output-available" | "output-error" | string;
  input?: unknown;
  output?: McpResult;
  errorText?: string;
}

const LABEL: Record<string, string> = {
  search_restaurants: "Searched dishes", get_menu: "Opened a menu", add_to_cart: "Added to cart",
  update_cart_item: "Changed the cart", view_cart: "Checked the cart", clear_cart: "Emptied the cart",
  preview_order: "Prepared a preview", place_order: "Placed the order", track_order: "Checked the order",
  list_orders: "Listed orders", cancel_order: "Cancelled the order",
};

export function ToolTrace({ part }: { part: ToolPart }) {
  const running = part.state === "input-streaming" || part.state === "input-available";
  const failed = part.state === "output-error" || part.output?.isError;
  const text = part.output?.content?.map((c) => c.text).join("\n") ?? part.errorText ?? "";
  const code = part.output?.structuredContent?.error?.code as string | undefined;
  return (
    <details className={`trace ${failed ? "failed" : ""}`}>
      <summary>
        <span className="trace-icon" aria-hidden>{running ? "⏳" : failed ? "⚠️" : "✓"}</span>
        {LABEL[part.toolName] ?? part.toolName}
        {code && <code className="code">{code}</code>}
        <span className="muted small"> · {part.toolName}</span>
      </summary>
      <div className="trace-body">
        <div className="small muted">Input</div>
        <pre>{JSON.stringify(part.input ?? {}, null, 2)}</pre>
        {!running && <><div className="small muted">Result</div><pre>{text}</pre></>}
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
      <div className="preview-head"><b>Order preview</b><span className="muted small">{p.restaurant.name}</span></div>
      <ul className="lines">
        {p.items.map((i) => <li key={i.dish_id}><span>{i.quantity} × {i.name}</span><span>{rupees(i.line_total_inr)}</span></li>)}
      </ul>
      <dl className="totals">
        <dt>GST</dt><dd>{rupees(p.gst_inr)}</dd>
        <dt>Delivery</dt><dd>{rupees(p.delivery_fee_inr)}</dd>
        <dt className="strong">Total</dt><dd className="strong">{rupees(p.total_inr)}</dd>
      </dl>
      <p className="small">Arrives in about <b>{p.eta_minutes} min</b> at {p.delivery_address.line}, {p.delivery_address.city}.</p>
      {p.needs_second_approval && <p className="warn small">This order needs a second approval: {p.second_approval_reasons.join(" ")}</p>}
      {p.warnings.map((w, k) => <p key={k} className="warn small">{w}</p>)}
      {actionable && (expired ? (
        <div className="actions"><span className="error small">This preview expired.</span><button onClick={onRefresh}>Preview again</button></div>
      ) : (
        <div className="actions">
          <button className="primary" onClick={onConfirm}>Confirm order</button>
          <span className="muted small">or tell Genie what to change</span>
        </div>
      ))}
    </div>
  );
}

export function ReconfirmCard({ total, reasons, actionable, onApprove }: { total: number; reasons: string[]; actionable: boolean; onApprove: () => void }) {
  return (
    <div className="card reconfirm">
      <b>Second approval needed: {rupees(total)}</b>
      <ul className="small">{reasons.map((r, k) => <li key={k}>{r}</li>)}</ul>
      {actionable && <div className="actions"><button className="primary" onClick={onApprove}>Yes, place it for {rupees(total)}</button></div>}
    </div>
  );
}

const STEPS = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

/** Live status of one order. Uses server-sent events, with polling as a fallback. */
export function useLiveOrder(orderId: string, initial?: Order) {
  const [order, setOrder] = useState<Order | undefined>(initial);
  useEffect(() => {
    let live = true;
    const refresh = () => api<Order>(`/orders/${orderId}`).then((o) => live && setOrder(o)).catch(() => {});
    void refresh();
    const poll = setInterval(refresh, 15_000);
    return () => { live = false; clearInterval(poll); };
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
      <div className="preview-head"><b>Order placed 🎉</b><span className="muted small">{order.restaurant.name}</span></div>
      <OrderStatus order={order} />
      <p className="small">{rupees(order.total_inr)} · arriving around {new Date(order.estimated_delivery_at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}</p>
      <a className="small" href={`#/orders/${order.order_id}`}>Track this order →</a>
    </div>
  );
}
