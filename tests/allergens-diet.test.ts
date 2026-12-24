import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { effectiveAllergens, inferAllergensFromName, normaliseAllergens, textMentions } from "../src/domain/allergens.js";
import { dietViolation, stricterDiet } from "../src/domain/diet.js";
import { constraintsFor, dishViolations, tightenCartLimits } from "../src/domain/guard.js";
import type { Diet, User } from "../src/db/schema.js";

describe("allergen synonyms", () => {
  it.each([
    [["peanut"], ["peanut"]], [["Peanuts"], ["peanut"]], [["groundnut"], ["peanut"]], [["no peanuts"], ["peanut"]],
    [["allergic to peanuts"], ["peanut"]], [["milk"], ["dairy"]], [["Dairy"], ["dairy"]], [["lactose intolerance"], ["dairy"]],
    [["prawns"], ["shellfish"]], [["shrimp"], ["shellfish"]], [["shellfish"], ["shellfish"]], [["gluten-free"], ["gluten"]],
    [["wheat"], ["gluten"]], [["soya"], ["soy"]], [["eggs"], ["egg"]], [["tree_nut"], ["tree_nut"]], [["tree nuts"], ["tree_nut"]],
    [["cashews"], ["tree_nut"]], [["nuts"], ["peanut", "tree_nut"]], [["seafood"], ["fish", "shellfish"]],
  ])("%j -> %j", (input, tags) => {
    expect(normaliseAllergens(input)).toEqual({ tags, custom: [] });
  });

  it.each([
    // several allergens typed into one field
    [["peanuts, eggs"], ["egg", "peanut"]], [["peanuts and eggs"], ["egg", "peanut"]], [["nuts/dairy"], ["dairy", "peanut", "tree_nut"]],
    [["milk; soy & fish"], ["dairy", "fish", "soy"]],
    // spellings people actually type
    [["cashew nuts"], ["tree_nut"]], [["wheat flour"], ["gluten"]], [["shell fish"], ["shellfish"]], [["sea food"], ["fish", "shellfish"]],
    [["milk products"], ["dairy"]], [["soy beans"], ["soy"]], [["treenut"], ["tree_nut"]], [["mungfali"], ["peanut"]],
    [["pine nuts"], ["tree_nut"]], [["Peanut butter"], ["peanut"]],
  ])("split and spelling: %j -> %j", (input, tags) => {
    expect(normaliseAllergens(input)).toEqual({ tags, custom: [] });
  });

  it("splitting keeps the parts it can't map", () => {
    expect(normaliseAllergens(["peanuts, mustard seeds"])).toEqual({ tags: ["peanut"], custom: ["mustard seeds"] });
  });

  it("keeps allergens it can't map instead of dropping them", () => {
    expect(normaliseAllergens(["Sesame", "peanut", "mustard seeds"])).toEqual({ tags: ["peanut"], custom: ["mustard seeds", "sesame"] });
  });

  it("covers every tag that occurs in the dataset", () => {
    const dishes = JSON.parse(readFileSync("data/raw/twiggy_genie_v1/dishes.json", "utf8")) as { allergens: string[] }[];
    for (const tag of new Set(dishes.flatMap((d) => d.allergens))) expect(normaliseAllergens([tag]).tags).toEqual([tag]);
  });

  it("matches free-text allergens against dish names, plural-tolerant", () => {
    expect(textMentions("Chilli Paneer", "chillies")).toBe(true);
    expect(textMentions("Masala Dosa", "sesame")).toBe(false);
  });
});

describe("contradictory and missing allergen data", () => {
  const dishes = JSON.parse(readFileSync("data/raw/twiggy_genie_v1/dishes.json", "utf8")) as { name: string; allergens: string[] }[];

  it("name inference adds exactly the two gaps found in DATA_NOTES, and nothing else", () => {
    const added = new Map<string, Set<string>>();
    for (const d of dishes) {
      const extra = effectiveAllergens(d)!.filter((t) => !d.allergens.includes(t));
      const base = d.name.replace(/ \(.*\)$/, "");
      if (extra.length) added.set(base, new Set([...(added.get(base) ?? []), ...extra]));
    }
    expect(Object.fromEntries([...added].map(([k, v]) => [k, [...v]]))).toEqual({ "Bhel Puri": ["gluten"], "Fish Fry": ["fish"] });
  });

  it("never removes a tag", () => {
    expect(effectiveAllergens({ name: "Plain Rice", allergens: ["soy"] })).toEqual(["soy"]);
    expect(inferAllergensFromName("Peanut Chikki")).toContain("peanut");
  });

  it("treats missing allergen data as unknown, which blocks allergic users only", () => {
    const dish = { name: "Mystery Curry", vegType: "veg" as const, jainFriendly: false, allergens: null };
    const c = (allergens: string[]) => ({ diet: "nonveg" as Diet, allergens, customAllergens: [], budgetInr: null });
    expect(dishViolations(dish, c(["peanut"])).map((v) => v.code)).toEqual(["ALLERGEN_DATA_MISSING"]);
    expect(dishViolations(dish, c([]))).toEqual([]);
  });
});

describe("diet rules", () => {
  const vegNonJain = { vegType: "veg" as const, jainFriendly: false };
  const vegJain = { vegType: "veg" as const, jainFriendly: true };
  const egg = { vegType: "egg" as const, jainFriendly: false };
  const meat = { vegType: "nonveg" as const, jainFriendly: false };
  // [diet, veg (not jain), veg jain, egg, meat] -> allowed?
  it.each([
    ["nonveg", true, true, true, true],
    ["eggetarian", true, true, true, false],
    ["veg", true, true, false, false],
    ["jain", false, true, false, false],
  ] as const)("%s", (diet, a, b, c, d) => {
    expect([vegNonJain, vegJain, egg, meat].map((x) => dietViolation(diet, x) === null)).toEqual([a, b, c, d]);
  });

  it("a jain-flagged dish must also pass the veg rule", () => {
    expect(dietViolation("jain", { vegType: "egg", jainFriendly: true })).not.toBeNull();
  });

  it("per-order limits can tighten the profile but never loosen it", () => {
    expect(stricterDiet("veg", "eggetarian")).toBe("veg");
    expect(stricterDiet("nonveg", "jain")).toBe("jain");
    const user = { diet: "veg", allergens: ["peanut"], customAllergens: [], budgetInr: 500 } as unknown as User;
    const c = constraintsFor(user, null, { diet: "eggetarian", allergens: [], budget_inr: 900 });
    expect(c).toEqual({ diet: "veg", allergens: ["peanut"], customAllergens: [], budgetInr: 500 });
    const t = tightenCartLimits({ dietOverride: null, extraAllergens: [], extraCustomAllergens: [], budgetInr: null }, { allergens: ["groundnuts"], budget_inr: 300 });
    expect(constraintsFor(user, t)).toEqual({ diet: "veg", allergens: ["peanut"], customAllergens: [], budgetInr: 300 });
  });
});
