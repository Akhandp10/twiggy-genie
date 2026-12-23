import { useEffect, useState } from "react";
import { api, ApiError, rupees, type Order, type OrderList } from "../api";
import { OrderStatus, useLiveOrder } from "../components/ToolParts";

function OrderDetail({ id }: { id: string }) {
  const order = useLiveOrder(id);
  const [msg, setMsg] = useState<string | null>(null);
  if (!order) return <div className="card"><p className="muted">Loading order…</p></div>;
  const cancel = async () => {
    try { await api<Order>(`/orders/${id}/cancel`, { method: "POST" }); setMsg("Order cancelled."); }
    catch (e) { setMsg(e instanceof ApiError ? e.body.message : "Could not cancel."); }
  };
  return (
    <div className="card">
      <h2>{order.restaurant.name}</h2>
      <OrderStatus order={order} />
      <ul className="lines">{order.items.map((i) => <li key={i.dish_id}><span>{i.quantity} × {i.name}</span><span>{rupees(i.unit_price_inr * i.quantity)}</span></li>)}</ul>
      <dl className="totals">
        <dt>GST</dt><dd>{rupees(order.gst_inr)}</dd><dt>Delivery</dt><dd>{rupees(order.delivery_fee_inr)}</dd>
        <dt className="strong">Total</dt><dd className="strong">{rupees(order.total_inr)}</dd>
      </dl>
      <p className="small">To {order.delivery_address.line}, {order.delivery_address.city}. Estimated delivery {new Date(order.estimated_delivery_at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}.</p>
      <ol className="timeline small">
        {order.timeline.map((t) => <li key={t.status} className={t.reached ? "done" : ""}>{t.status.replaceAll("_", " ")} · {new Date(t.at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</li>)}
      </ol>
      {order.can_cancel && <button onClick={cancel}>Cancel order</button>}
      {msg && <p className="small">{msg}</p>}
    </div>
  );
}

export function OrdersPage({ selected }: { selected?: string }) {
  const [list, setList] = useState<OrderList["orders"] | null>(null);
  useEffect(() => {
    const load = () => api<OrderList>("/orders").then((r) => setList(r.orders)).catch(() => setList([]));
    void load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="two-col">
      <section className="card">
        <h2>Your orders</h2>
        {list === null ? <p className="muted">Loading…</p> : list.length === 0 ? <p className="muted">No orders yet. <a href="#/chat">Ask Genie</a>.</p> : (
          <ul className="order-list">
            {list.map((o) => (
              <li key={o.order_id}>
                <a href={`#/orders/${o.order_id}`} className={selected === o.order_id ? "active" : ""}>
                  <b>{o.restaurant_name}</b><span className="small muted">{new Date(o.placed_at).toLocaleString("en-IN")}</span>
                  <span className="small">{o.status.replaceAll("_", " ")} · {rupees(o.total_inr)}</span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
      {selected ? <OrderDetail key={selected} id={selected} /> : <section className="card muted desktop-only">Select an order to track it.</section>}
    </div>
  );
}
