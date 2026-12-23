// Diet rules. Ordered from least to most strict; a request can only move right on this list.
import type { Diet, VegType } from "../db/schema.js";

const RANK: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };

/** The stricter of two diets. Used to merge profile diet with per-order limits: never loosens. */
export function stricterDiet(a: Diet, b: Diet | null | undefined): Diet {
  if (!b) return a;
  return RANK[b] > RANK[a] ? b : a;
}

/** null when allowed, otherwise a plain reason. */
export function dietViolation(diet: Diet, dish: { vegType: VegType; jainFriendly: boolean }): string | null {
  switch (diet) {
    case "nonveg":
      return null;
    case "eggetarian":
      return dish.vegType === "nonveg" ? "contains meat or fish, which an eggetarian diet excludes" : null;
    case "veg":
      if (dish.vegType === "nonveg") return "contains meat or fish, which a vegetarian diet excludes";
      if (dish.vegType === "egg") return "contains egg, which a vegetarian diet excludes";
      return null;
    case "jain":
      if (dish.vegType !== "veg") return "is not vegetarian, so it is not Jain";
      if (!dish.jainFriendly) return "is not marked Jain-friendly";
      return null;
  }
}
