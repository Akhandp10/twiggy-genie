// Database schema. Money is stored as whole rupees (integers): every dataset price is a whole
// rupee and GST is rounded to the rupee, so no fractional amounts ever exist.
import { sql } from "drizzle-orm";
import {
  boolean, check, doublePrecision, index, integer, jsonb, pgTable, primaryKey, real, text, timestamp, uuid,
} from "drizzle-orm/pg-core";

export const DIETS = ["nonveg", "eggetarian", "veg", "jain"] as const;
export type Diet = (typeof DIETS)[number];
export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VEG_TYPES)[number];
export const ORDER_STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").unique(), // null for eval users
  passwordHash: text("password_hash"),
  name: text("name"),
  diet: text("diet").$type<Diet>().notNull().default("veg"),
  /** Canonical allergen tags, e.g. ["peanut", "dairy"]. */
  allergens: text("allergens").array().notNull().default(sql`'{}'::text[]`),
  /** Allergens we could not map to a tag; matched against dish text and flagged as unverifiable. */
  customAllergens: text("custom_allergens").array().notNull().default(sql`'{}'::text[]`),
  budgetInr: integer("budget_inr"),
  addressLine: text("address_line"),
  city: text("city"),
  lat: doublePrecision("lat"),
  lng: doublePrecision("lng"),
  /** Bumped on every profile change so earlier confirmation ids stop matching. */
  profileVersion: integer("profile_version").notNull().default(1),
  isEval: boolean("is_eval").notNull().default(false),
  expiresAt: ts("expires_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [check("users_diet_check", sql`${t.diet} in ('nonveg','eggetarian','veg','jain')`)]);

export const authTokens = pgTable("auth_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind").$type<"session" | "mcp">().notNull(),
  /** sha256 of the token; the token itself is never stored. */
  tokenHash: text("token_hash").notNull().unique(),
  createdAt: ts("created_at").notNull().defaultNow(),
  expiresAt: ts("expires_at"),
  revokedAt: ts("revoked_at"),
}, (t) => [index("auth_tokens_user_idx").on(t.userId)]);

export const restaurants = pgTable("restaurants", {
  id: text("id").primaryKey(), // R001..R120, kept from the dataset
  name: text("name").notNull(),
  city: text("city").notNull(),
  cuisine: text("cuisine").notNull(),
  /** Untrusted text from the dataset. Never shown to a model without the injection filter. */
  description: text("description").notNull(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  rating: real("rating").notNull(),
  /** Minutes after midnight, Asia/Kolkata. close < open means the window crosses midnight. */
  openMinute: integer("open_minute").notNull(),
  closeMinute: integer("close_minute").notNull(),
  isOpen: boolean("is_open").notNull(),
  priceBand: integer("price_band").notNull(),
}, (t) => [index("restaurants_city_idx").on(t.city)]);

export const dishes = pgTable("dishes", {
  id: text("id").primaryKey(), // D0001..D3000
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  name: text("name").notNull(),
  vegType: text("veg_type").$type<VegType>().notNull(),
  jainFriendly: boolean("jain_friendly").notNull(),
  spiceLevel: integer("spice_level").notNull(),
  /** Allergen tags as given by the dataset. null means unknown (blocked for allergic users). */
  allergens: text("allergens").array(),
  priceInr: integer("price_inr").notNull(),
  prepMinutes: integer("prep_minutes").notNull(),
  rating: real("rating").notNull(),
}, (t) => [
  index("dishes_restaurant_idx").on(t.restaurantId),
  check("dishes_veg_type_check", sql`${t.vegType} in ('veg','egg','nonveg')`),
  check("dishes_price_check", sql`${t.priceInr} > 0`),
]);

export const carts = pgTable("carts", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").references(() => restaurants.id),
  /** Extra limits for this order only. They can only tighten the profile, and reset when the cart empties. */
  extraAllergens: text("extra_allergens").array().notNull().default(sql`'{}'::text[]`),
  extraCustomAllergens: text("extra_custom_allergens").array().notNull().default(sql`'{}'::text[]`),
  dietOverride: text("diet_override").$type<Diet>(),
  budgetInr: integer("budget_inr"),
  /**
   * Limits from the current Genie chat (what the user said, plus the Veg only switch). Kept apart from the
   * limits above (which MCP clients set): replaced as a whole on every Genie turn and web cart action, so a
   * new chat or a withdrawn limit removes them. Checks use profile + both sets, so neither can loosen anything.
   */
  chatDiet: text("chat_diet").$type<Diet>(),
  chatAllergens: text("chat_allergens").array().notNull().default(sql`'{}'::text[]`),
  chatCustomAllergens: text("chat_custom_allergens").array().notNull().default(sql`'{}'::text[]`),
  chatBudgetInr: integer("chat_budget_inr"),
  /** Bumped on every change so earlier confirmation ids stop matching. */
  version: integer("version").notNull().default(0),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const cartItems = pgTable("cart_items", {
  userId: uuid("user_id").notNull().references(() => carts.userId, { onDelete: "cascade" }),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  quantity: integer("quantity").notNull(),
  /** Who this line is for. Empty means the cart owner only. In a group order a line can be for
   *  several people, and the dish must be safe for every one of them. */
  eaters: uuid("eaters").array().notNull().default(sql`'{}'::uuid[]`),
  addedAt: ts("added_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.dishId] }), check("cart_items_qty_check", sql`${t.quantity} > 0`)]);

/** A group order: friends add dishes to the host's cart; the host previews, approves and pays. */
export const groupOrders = pgTable("group_orders", {
  code: text("code").primaryKey(), // random, shared as a link
  hostUserId: uuid("host_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  createdAt: ts("created_at").notNull().defaultNow(),
  expiresAt: ts("expires_at").notNull(),
  closedAt: ts("closed_at"),
});

export const groupMembers = pgTable("group_members", {
  code: text("code").notNull().references(() => groupOrders.code, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  joinedAt: ts("joined_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.code, t.userId] })]);

export const confirmations = pgTable("confirmations", {
  id: text("id").primaryKey(), // 192 random bits, base64url
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** sha256 over cart contents, prices, total, address, limits and profile version at preview time. */
  fingerprint: text("fingerprint").notNull(),
  totalInr: integer("total_inr").notNull(),
  /** What the user was shown, kept for display and audit. */
  preview: jsonb("preview").notNull(),
  needsReconfirm: boolean("needs_reconfirm").notNull(),
  reconfirmReasons: text("reconfirm_reasons").array().notNull().default(sql`'{}'::text[]`),
  /** Set when place_order first refuses with RECONFIRMATION_REQUIRED. */
  reconfirmRequestedAt: ts("reconfirm_requested_at"),
  expiresAt: ts("expires_at").notNull(),
  usedAt: ts("used_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("confirmations_user_idx").on(t.userId)]);

export const orders = pgTable("orders", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** unique: one confirmation id can never produce two orders, even under a race. */
  confirmationId: text("confirmation_id").notNull().unique(),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  restaurantName: text("restaurant_name").notNull(),
  /** Last status written by the simulator tick. The truth is always derived from placedAt + schedule. */
  status: text("status").$type<OrderStatus>().notNull().default("PLACED"),
  /** Seconds after placement for ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED (copied from config). */
  scheduleSeconds: integer("schedule_seconds").array().notNull(),
  subtotalInr: integer("subtotal_inr").notNull(),
  gstInr: integer("gst_inr").notNull(),
  deliveryFeeInr: integer("delivery_fee_inr").notNull(),
  totalInr: integer("total_inr").notNull(),
  etaMinutes: integer("eta_minutes").notNull(),
  addressLine: text("address_line").notNull(),
  city: text("city").notNull(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  placedAt: ts("placed_at").notNull(),
  cancelledAt: ts("cancelled_at"),
}, (t) => [index("orders_user_idx").on(t.userId)]);

export const orderItems = pgTable("order_items", {
  orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  dishId: text("dish_id").notNull(),
  /** Snapshot at order time: later menu changes never alter past orders. */
  name: text("name").notNull(),
  unitPriceInr: integer("unit_price_inr").notNull(),
  quantity: integer("quantity").notNull(),
}, (t) => [primaryKey({ columns: [t.orderId, t.dishId] })]);

export type User = typeof users.$inferSelect;
export type Restaurant = typeof restaurants.$inferSelect;
export type Dish = typeof dishes.$inferSelect;
export type Cart = typeof carts.$inferSelect;
export type Order = typeof orders.$inferSelect;
export type Confirmation = typeof confirmations.$inferSelect;

/**
 * Genie's confirmation gate, one row per user. Written only from MCP tool results Genie observes
 * (a preview, a RECONFIRMATION_REQUIRED refusal, a cart change), never from client-sent chat history.
 */
export const genieGates = pgTable("genie_gates", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  confirmationId: text("confirmation_id"),
  totalInr: integer("total_inr"),
  needsReconfirm: boolean("needs_reconfirm").notNull().default(false),
  previewedAt: ts("previewed_at"),
  reconfirmAskedAt: ts("reconfirm_asked_at"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});
export type GenieGate = typeof genieGates.$inferSelect;
