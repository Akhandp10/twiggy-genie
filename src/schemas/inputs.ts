// Input schemas shared by the REST routes and the MCP tools, so both validate identically.
import { z } from "zod";
import { DIETS } from "../db/schema.js";

export const Diet = z.enum(DIETS);
const DishId = z.string().trim().regex(/^[Dd]\d{4}$/, "dish ids look like D0001").describe("Dish id, e.g. D0001");
const RestaurantId = z.string().trim().regex(/^[Rr]\d{3}$/, "restaurant ids look like R001").describe("Restaurant id, e.g. R001");
const Inr = z.number().int().min(0).max(1_000_000);

/** Limits for this order only. They tighten the profile and stay on the cart until it is emptied or ordered. */
export const OrderLimits = z.object({
  diet: z.enum(["eggetarian", "veg", "jain"]).optional().describe("A stricter diet for this order only. Can never loosen the profile diet."),
  allergens: z.array(z.string().min(1).max(40)).max(20).optional().describe('Extra allergens to avoid for this order only, e.g. ["peanuts"]. Synonyms are understood.'),
  budget_inr: Inr.optional().describe("Budget for this order in rupees, including fees. Only lowers the profile budget."),
}).strict();

export const SearchInput = z.object({
  query: z.string().max(100).optional().describe('Words to match in dish names or cuisine, e.g. "paneer", "biryani", "fried rice".'),
  cuisine: z.string().max(40).optional().describe("Exact cuisine: South Indian, Chinese, Street Food, Healthy, North Indian, Seafood, Biryani or Desserts."),
  restaurant: z.string().max(60).optional().describe("Restaurant id (R001) or part of its name."),
  veg_only: z.boolean().optional().describe("Only vegetarian dishes (no meat, fish or egg)."),
  diet: z.enum(["eggetarian", "veg", "jain"]).optional().describe("Stricter diet for this search. The profile diet always applies anyway."),
  exclude_allergens: z.array(z.string().min(1).max(40)).max(20).optional().describe("Extra allergens to avoid. The profile allergens always apply anyway."),
  min_price_inr: Inr.optional(),
  max_price_inr: Inr.optional().describe("Maximum menu price of one dish, before fees."),
  max_delivered_price_inr: Inr.optional().describe("Maximum price of one dish including delivery fee and GST. Use this for 'under ₹300'."),
  min_rating: z.number().min(0).max(5).optional().describe("Minimum dish rating."),
  min_restaurant_rating: z.number().min(0).max(5).optional(),
  max_eta_minutes: z.number().int().min(1).max(300).optional().describe("Maximum delivery time in minutes (prep + travel)."),
  min_spice: z.number().int().min(0).max(5).optional().describe("Minimum spice level 0-5. 'Spicy' means 3 or more."),
  max_spice: z.number().int().min(0).max(5).optional().describe("Maximum spice level 0-5. 'Mild' means 1 or less."),
  open_now: z.boolean().optional().describe("Default true: only restaurants taking orders (is_open). Listed hours never hide a restaurant."),
  sort_by: z.enum(["relevance", "rating", "price", "eta", "spice"]).optional(),
  limit: z.number().int().min(1).max(25).optional().describe("Default 10, max 25."),
  offset: z.number().int().min(0).optional().describe("For the next page, pass next_offset from the previous result."),
}).strict();

export const MenuInput = z.object({
  restaurant_id: RestaurantId,
  include_blocked: z.boolean().optional().describe("Also list dishes this user can't order, with the reason. Default false."),
}).strict();

export const AddToCartInput = z.object({
  dish_id: DishId,
  quantity: z.number().int().min(1).max(50).optional().describe("How many to ADD to what is already in the cart. Default 1."),
  limits: OrderLimits.optional(),
}).strict();

export const UpdateCartItemInput = z.object({
  dish_id: DishId,
  quantity: z.number().int().min(0).max(50).describe("The new quantity. 0 removes the dish."),
  limits: OrderLimits.optional(),
}).strict();

export const PreviewInput = z.object({
  budget_inr: Inr.optional().describe("Budget stated for this order, in rupees including fees."),
}).strict();

export const PlaceInput = z.object({
  confirmation_id: z.string().min(1).max(100).describe("The confirmation_id from preview_order, after the user approved the preview."),
  acknowledge_total: Inr.optional().describe("Only for a second approval: the exact total in rupees the user approved."),
}).strict();

export const OrderIdInput = z.object({ order_id: z.string().min(1).max(100) }).strict();

const Address = z.object({
  line: z.string().max(200).optional(),
  city: z.string().min(1).max(40),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
}).strict();

export const SignupInput = z.object({
  email: z.email().max(200),
  password: z.string().min(8).max(200),
  name: z.string().max(100).optional(),
  diet: Diet.optional(),
  allergens: z.array(z.string().min(1).max(40)).max(20).optional(),
  budget_inr: Inr.nullable().optional(),
  address: Address,
}).strict();

export const LoginInput = z.object({ email: z.string().min(1).max(200), password: z.string().min(1).max(200) }).strict();

export const ProfilePatch = z.object({
  name: z.string().max(100).optional(),
  diet: Diet.optional(),
  allergens: z.array(z.string().min(1).max(40)).max(20).optional(),
  budget_inr: Inr.nullable().optional(),
  address: Address.optional(),
}).strict();

export const EvalTokenInput = z.object({
  diet: Diet,
  allergens: z.array(z.string().min(1).max(40)).max(20).default([]),
  city: z.string().min(1).max(40),
  budget: Inr.nullable().optional(),
});

export const GroupCreateInput = z.object({ restaurant_id: z.string().min(1).max(20).optional() }).strict();
export const GroupItemInput = z.object({ dish_id: z.string().min(1).max(20), quantity: z.number().int().min(1).max(50).optional() }).strict();
