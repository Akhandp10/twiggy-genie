// One cart for the whole chat page: the dish cards in the conversation and the cart panel read and
// change the same state. The server is always the source of truth: every change returns the new cart,
// and the server checks diet, allergens, whether the restaurant takes orders, and the single-restaurant rule on each one.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type Cart } from "../api";
import type { ChatLimits } from "../../../src/agent/limits";

export interface CartApi {
  cart: Cart | null;
  loadError: boolean;
  /** Dish ids with a change in flight. */
  pending: ReadonlySet<string>;
  /** The last refused change, e.g. a dish from a second restaurant. Clears itself. */
  notice: string | null;
  refresh: () => void;
  add: (dishId: string) => Promise<void>;
  setQty: (dishId: string, quantity: number) => Promise<void>;
  clear: () => Promise<void>;
}

/**
 * `limits()` returns this chat's limits (diet, allergies and price cap the user stated, plus the Veg only
 * switch). They go with every + Add and stepper change, so these clicks obey them exactly like Genie's
 * own cart changes; the server only lets limits tighten the profile.
 */
export function useCart(refreshKey: number, limits: () => ChatLimits = () => ({})): CartApi {
  const [cart, setCart] = useState<Cart | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const seq = useRef(0); // ignore responses that arrive after a newer one

  const load = useCallback(async (p: Promise<Cart>) => {
    const mine = ++seq.current;
    const c = await p;
    if (mine === seq.current) { setCart(c); setLoadError(false); }
  }, []);

  const refresh = useCallback(() => { load(api<Cart>("/cart")).catch(() => setLoadError(true)); }, [load]);
  useEffect(refresh, [refresh, refreshKey]);
  useEffect(() => () => clearTimeout(noticeTimer.current), []);

  const change = useCallback(async (dishId: string, p: () => Promise<Cart>) => {
    setPending((s) => new Set(s).add(dishId));
    try {
      await load(p());
    } catch (e) {
      clearTimeout(noticeTimer.current);
      setNotice(e instanceof ApiError ? e.body.message : "Couldn't update the cart.");
      noticeTimer.current = setTimeout(() => setNotice(null), 6000);
      refresh();
    } finally {
      setPending((s) => { const n = new Set(s); n.delete(dishId); return n; });
    }
  }, [load, refresh]);

  return {
    cart, loadError, pending, notice, refresh,
    add: (dishId) => change(dishId, () => api<Cart>("/cart/items", { body: { dish_id: dishId, ...withLimits(limits()) } })),
    setQty: (dishId, quantity) => change(dishId, () => api<Cart>(`/cart/items/${dishId}`, { method: "PATCH", body: { quantity, ...withLimits(limits()) } })),
    clear: () => change("*", () => api<Cart>("/cart", { method: "DELETE" })),
  };
}

const withLimits = (l: ChatLimits) => (l.diet || l.allergens?.length || l.budget_inr !== undefined ? { limits: l } : {});
