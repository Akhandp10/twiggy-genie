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
  /** Replaces the chat's limits on the server now (New chat, the Veg only switch). */
  syncLimits: () => Promise<void>;
}

/**
 * `limits()` returns this chat's limits (diet, allergies and price cap the user stated, plus the Veg only
 * switch). They go with every + Add and stepper change as chat_limits, replacing the chat's stored limits,
 * so these clicks obey exactly what Genie obeys. The server combines them with the profile and any MCP
 * client's limits, so they can never loosen anything.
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
    add: (dishId) => change(dishId, () => api<Cart>("/cart/items", { body: { dish_id: dishId, chat_limits: limits() } })),
    setQty: (dishId, quantity) => change(dishId, () => api<Cart>(`/cart/items/${dishId}`, { method: "PATCH", body: { quantity, chat_limits: limits() } })),
    clear: () => change("*", () => api<Cart>("/cart", { method: "DELETE" })),
    syncLimits: () => load(api<Cart>("/cart/chat-limits", { method: "PUT", body: limits() })).catch(() => refresh()),
  };
}
