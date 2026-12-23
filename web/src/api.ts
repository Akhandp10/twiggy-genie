// Tiny REST client. The session token lives in localStorage and goes in the Authorization header.
import type { z } from "zod";
import type * as O from "../../src/schemas/outputs";

export type Cart = z.infer<typeof O.CartOutput>;
export type Preview = z.infer<typeof O.PreviewOutput>;
export type Order = z.infer<typeof O.OrderOutput>;
export type OrderList = z.infer<typeof O.OrderListOutput>;
export interface Profile {
  id: string; email: string | null; name: string | null; diet: "nonveg" | "eggetarian" | "veg" | "jain";
  allergens: string[]; custom_allergens: string[]; budget_inr: number | null;
  address: { line: string | null; city: string | null; lat: number | null; lng: number | null }; is_eval: boolean;
}
export interface ApiErrorBody { code: string; message: string; next_step: string; details: Record<string, unknown> }

const KEY = "twiggy_token";
export const session = {
  get token() { return localStorage.getItem(KEY); },
  set(token: string) { localStorage.setItem(KEY, token); },
  clear() { localStorage.removeItem(KEY); },
};

export class ApiError extends Error {
  constructor(readonly status: number, readonly body: ApiErrorBody) { super(body.message); }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: { "content-type": "application/json", ...(session.token ? { authorization: `Bearer ${session.token}` } : {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && session.token) { session.clear(); location.hash = "#/login"; }
    throw new ApiError(res.status, data.error ?? { code: "HTTP_" + res.status, message: "Request failed.", next_step: "", details: {} });
  }
  return data as T;
}

export const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
