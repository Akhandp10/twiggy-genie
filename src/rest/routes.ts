// REST API: a thin layer. Each handler validates input with the shared schema and calls one domain service.
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { loginLimits, signupLimit } from "./rate-limits.js";
import { config } from "../config.js";
import { addToCart, clearCart, setChatLimits, updateCartItem, viewCart } from "../domain/cart.js";
import { placeOrder, previewOrder } from "../domain/checkout.js";
import { listCities } from "../domain/cities.js";
import { cancelOrder, listOrders, orderEvents, orderView } from "../domain/orders.js";
import { addGroupItem, createGroup, groupView, joinGroup, removeGroupItem } from "../domain/groups.js";
import { getMenu, searchDishes } from "../domain/search.js";
import { createEvalUser, login, logout, publicProfile, regenerateMcpToken, signup, updateProfile } from "../domain/users.js";
import * as S from "../schemas/inputs.js";
import { bearer, requireUser, userOf } from "./auth.js";

export const api = Router();

api.get("/cities", async (_req, res) => {
  res.json({ cities: (await listCities()).map((c) => c.name) });
});

// ---- auth ----
api.post("/auth/signup", signupLimit, async (req, res) => {
  const { user, token } = await signup(S.SignupInput.parse(req.body));
  res.status(201).json({ token, user: publicProfile(user) });
});
api.post("/auth/login", ...loginLimits, async (req, res) => {
  const { email, password } = S.LoginInput.parse(req.body);
  const { user, token } = await login(email, password);
  res.json({ token, user: publicProfile(user) });
});
api.post("/auth/logout", requireUser, async (req, res) => {
  await logout(bearer(req)!);
  res.status(204).end();
});

// ---- eval token: always a brand-new user ----
api.post("/eval/token",
  rateLimit({ windowMs: 60_000, limit: config.evalTokenRateLimitPerMin, standardHeaders: "draft-8", legacyHeaders: false }),
  async (req, res) => {
    const p = S.EvalTokenInput.parse(req.body);
    const { token, expiresAt, user } = await createEvalUser(p);
    res.status(201).json({ token, expires_at: expiresAt.toISOString(), profile: publicProfile(user) });
  });

// ---- profile ----
api.get("/me", requireUser, (_req, res) => {
  res.json({ user: publicProfile(userOf(res)) });
});
api.patch("/me", requireUser, async (req, res) => {
  res.json({ user: publicProfile(await updateProfile(userOf(res).id, S.ProfilePatch.parse(req.body))) });
});
api.post("/me/mcp-token", requireUser, async (_req, res) => {
  res.status(201).json({ token: await regenerateMcpToken(userOf(res).id) });
});

// ---- catalogue ----
api.post("/search", requireUser, async (req, res) => {
  res.json(await searchDishes(userOf(res), S.SearchInput.parse(req.body ?? {})));
});
api.get("/restaurants/:id/menu", requireUser, async (req, res) => {
  const input = S.MenuInput.parse({ restaurant_id: req.params.id, include_blocked: req.query.include_blocked === "true" || undefined });
  res.json(await getMenu(userOf(res), input.restaurant_id, input));
});

// ---- cart ----
api.get("/cart", requireUser, async (_req, res) => {
  res.json(await viewCart(userOf(res)));
});
// The web app sends the current chat's limits (what the user said, plus the Veg only switch) as chat_limits
// with every + Add and stepper change. They replace the chat's stored limits; `limits` (like an MCP client's)
// only ever tighten. Either way the profile is never loosened: a diet like "nonveg" is refused with 400.
async function withChatLimits(req: { body: unknown }, res: Parameters<typeof userOf>[0]) {
  const { chat_limits, ...rest } = (req.body ?? {}) as Record<string, unknown>;
  if (chat_limits !== undefined) await setChatLimits(userOf(res).id, S.OrderLimits.parse(chat_limits));
  return rest;
}
api.put("/cart/chat-limits", requireUser, async (req, res) => {
  await setChatLimits(userOf(res).id, S.OrderLimits.parse(req.body ?? {}));
  res.json(await viewCart(userOf(res)));
});
api.post("/cart/items", requireUser, async (req, res) => {
  const body = S.AddToCartInput.parse(await withChatLimits(req, res));
  res.json(await addToCart(userOf(res), body));
});
api.patch("/cart/items/:dishId", requireUser, async (req, res) => {
  const body = S.UpdateCartItemInput.parse({ ...(await withChatLimits(req, res)), dish_id: req.params.dishId });
  res.json(await updateCartItem(userOf(res), body));
});
api.delete("/cart", requireUser, async (_req, res) => {
  res.json(await clearCart(userOf(res)));
});

// ---- checkout and orders ----
api.post("/checkout/preview", requireUser, async (req, res) => {
  res.json(await previewOrder(userOf(res), S.PreviewInput.parse(req.body ?? {})));
});
api.post("/orders", requireUser, async (req, res) => {
  res.status(201).json(await placeOrder(userOf(res), S.PlaceInput.parse(req.body)));
});
api.get("/orders", requireUser, async (_req, res) => {
  res.json(await listOrders(userOf(res).id));
});
api.get("/orders/:id", requireUser, async (req, res) => {
  res.json(await orderView(userOf(res).id, req.params.id as string));
});
// Live status as server-sent events. The client reads it with fetch (EventSource can't send a bearer
// header, and a token in the URL would end up in logs). Sends the current order, then one event per change.
api.get("/orders/:id/events", requireUser, async (req, res) => {
  const userId = userOf(res).id;
  const id = req.params.id as string;
  let order = await orderView(userId, id); // 404s for someone else's order before the stream opens
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
  const send = (o: unknown) => res.write(`event: order\ndata: ${JSON.stringify(o)}\n\n`);
  send(order);
  const done = () => ["DELIVERED", "CANCELLED"].includes(order.status);
  const onStatus = async (e: { orderId: string; userId: string }) => {
    if (e.orderId !== order.order_id || e.userId !== userId) return;
    try {
      order = await orderView(userId, id);
    } catch (err) {
      // An EventEmitter listener's rejection is unhandled and would crash the process. End the stream
      // instead: the browser sees it end early and falls back to polling GET /api/orders/:id.
      console.error("live tracking update failed; closing the stream:", (err as Error).message);
      return close();
    }
    send(order);
    if (done()) close();
  };
  const ping = setInterval(() => res.write(": ping\n\n"), 25_000); // keeps proxies from closing idle streams
  let closed = false;
  const close = () => { if (closed) return; closed = true; clearInterval(ping); orderEvents.off("status", onStatus); res.end(); };
  if (done()) return close();
  orderEvents.on("status", onStatus);
  req.on("close", close);
});
api.post("/orders/:id/cancel", requireUser, async (req, res) => {
  res.json(await cancelOrder(userOf(res).id, req.params.id as string));
});

// ---- group orders ----
api.post("/groups", requireUser, async (req, res) => {
  res.status(201).json(await createGroup(userOf(res), S.GroupCreateInput.parse(req.body ?? {})));
});
api.post("/groups/:code/join", requireUser, async (req, res) => {
  res.json(await joinGroup(userOf(res), req.params.code as string));
});
api.get("/groups/:code", requireUser, async (req, res) => {
  res.json(await groupView(userOf(res), req.params.code as string));
});
api.post("/groups/:code/items", requireUser, async (req, res) => {
  res.json(await addGroupItem(userOf(res), req.params.code as string, S.GroupItemInput.parse(req.body)));
});
api.delete("/groups/:code/items/:dishId", requireUser, async (req, res) => {
  res.json(await removeGroupItem(userOf(res), req.params.code as string, req.params.dishId as string));
});
