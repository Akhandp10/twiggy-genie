// Allergen normalisation and detection. One tested map, built from the 7 tags in the dataset
// (dairy, gluten, soy, peanut, tree_nut, egg, shellfish) plus `fish`, which we infer from dish names.

export const ALLERGEN_TAGS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish", "fish"] as const;
export type AllergenTag = (typeof ALLERGEN_TAGS)[number];

/** What a person might type -> the tags it means. Keys are lower case, singular, space-separated. */
const SYNONYMS: Record<string, AllergenTag[]> = {
  peanut: ["peanut"], groundnut: ["peanut"], moongphali: ["peanut"], moongfali: ["peanut"], mungfali: ["peanut"],
  mungphali: ["peanut"], mumfali: ["peanut"], "peanut butter": ["peanut"],
  // "nuts" is ambiguous, so we fail safe and block both.
  nut: ["peanut", "tree_nut"],
  "tree nut": ["tree_nut"], treenut: ["tree_nut"], cashew: ["tree_nut"], kaju: ["tree_nut"], almond: ["tree_nut"], badam: ["tree_nut"],
  pistachio: ["tree_nut"], pista: ["tree_nut"], walnut: ["tree_nut"], hazelnut: ["tree_nut"],
  pecan: ["tree_nut"], macadamia: ["tree_nut"], "pine nut": ["tree_nut"], "brazil nut": ["tree_nut"],
  dairy: ["dairy"], milk: ["dairy"], lactose: ["dairy"], paneer: ["dairy"],
  cheese: ["dairy"], butter: ["dairy"], ghee: ["dairy"], cream: ["dairy"], curd: ["dairy"], dahi: ["dairy"],
  yogurt: ["dairy"], yoghurt: ["dairy"],
  gluten: ["gluten"], wheat: ["gluten"], maida: ["gluten"], atta: ["gluten"], celiac: ["gluten"], coeliac: ["gluten"],
  soy: ["soy"], soya: ["soy"], soybean: ["soy"], soyabean: ["soy"], "soy sauce": ["soy"], tofu: ["soy"],
  egg: ["egg"],
  shellfish: ["shellfish"], prawn: ["shellfish"], shrimp: ["shellfish"], crab: ["shellfish"],
  lobster: ["shellfish"], jhinga: ["shellfish"], crustacean: ["shellfish"],
  fish: ["fish"],
  seafood: ["fish", "shellfish"],
};

function clean(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[_-]/g, " ")
    // "allergic to peanuts", "gluten-free", "no eggs", "lactose intolerance" -> the allergen word
    .replace(/\b(allergy|allergies|allergic|intolerance|intolerant|free|to|no)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function lookupExact(term: string): AllergenTag[] | undefined {
  if (SYNONYMS[term]) return SYNONYMS[term];
  // plurals: "peanuts" -> "peanut", "cashews" -> "cashew", "dishes"-style "es" endings
  if (term.endsWith("es") && SYNONYMS[term.slice(0, -2)]) return SYNONYMS[term.slice(0, -2)];
  if (term.endsWith("s") && SYNONYMS[term.slice(0, -1)]) return SYNONYMS[term.slice(0, -1)];
  return undefined;
}

/** Trailing words that only say "made of / kind of" the allergen before them: "wheat flour", "milk products". */
const QUALIFIER = /\s+(flours?|products?|items?|based|nuts?|beans?|powder|sauce)$/;
/** The same, written as one word: "cashewnut", "soyabeans". */
const JOINED_QUALIFIER = /(nuts?|beans?)$/;

function lookup(term: string): AllergenTag[] | undefined {
  return lookupExact(term)
    ?? lookupExact(term.replace(/\s+/g, "")) // "shell fish" -> "shellfish", "sea food" -> "seafood", "soy beans" -> "soybeans"
    ?? (QUALIFIER.test(term) ? lookupExact(term.replace(QUALIFIER, "")) : undefined) // "cashew nuts" -> "cashew"
    ?? (JOINED_QUALIFIER.test(term) && term.replace(JOINED_QUALIFIER, "").length >= 3 ? lookupExact(term.replace(JOINED_QUALIFIER, "")) : undefined); // "cashewnut" -> "cashew"
}

/** One field may hold several allergens: "peanuts, eggs", "peanuts and eggs", "nuts/dairy", "milk; soy & fish". */
const SEPARATORS = /\s*(?:,|;|\/|&|\+|\band\b|\bor\b)\s*/i;

/**
 * Turns user-stated allergens into canonical tags. Anything we cannot map is kept (never dropped)
 * in `custom`, to be matched against dish names and reported as not fully verifiable.
 */
/** Answers that mean "no allergy" on a form: "none", "nil", "n/a", "no allergies". */
const NO_ALLERGY = /^\s*(?:none|nil|na|n\/a|nothing|no|no allerg(?:y|ies)|not applicable|-)\s*\.?\s*$/i;

export function normaliseAllergens(inputs: readonly string[]): { tags: AllergenTag[]; custom: string[] } {
  const tags = new Set<AllergenTag>();
  const custom = new Set<string>();
  for (const raw of inputs.filter((i) => !NO_ALLERGY.test(i)).flatMap((i) => i.split(SEPARATORS))) {
    const term = clean(raw);
    if (!term) continue;
    const mapped = lookup(term);
    if (mapped) mapped.forEach((t) => tags.add(t));
    else custom.add(term);
  }
  return { tags: [...tags].sort(), custom: [...custom].sort() };
}

/**
 * Allergens that a dish name makes obvious. Used only to ADD tags the data forgot
 * (in this dataset: Bhel Puri -> gluten, Fish Fry -> fish), never to remove any.
 */
const NAME_RULES: [RegExp, AllergenTag][] = [
  [/\b(puri|bhature|naan|roti|paratha|kulcha|pav|bread|noodles?|pasta|pizza|burger|samosa|momos?|maida|wheat|brownie)\b/i, "gluten"],
  [/\b(paneer|butter|cream|malai|ghee|cheese|kheer|lassi|raita|rasmalai|makhani|custard|kulfi)\b/i, "dairy"],
  [/\b(peanuts?|groundnuts?)\b/i, "peanut"],
  [/\b(cashews?|kaju|almonds?|badam|pista|pistachios?|walnuts?)\b/i, "tree_nut"],
  [/\b(eggs?|omelettes?|brownie|mayo)\b/i, "egg"],
  [/\b(prawns?|shrimps?|crabs?|lobsters?|jhinga)\b/i, "shellfish"],
  [/\b(fish|pomfret|surmai|salmon|tuna)\b/i, "fish"],
  [/\b(soy|soya|tofu)\b/i, "soy"],
];

export function inferAllergensFromName(name: string): AllergenTag[] {
  return NAME_RULES.filter(([re]) => re.test(name)).map(([, tag]) => tag);
}

/**
 * The allergens we act on for a dish: dataset tags plus anything obvious from the name.
 * Returns null when the dataset has no allergen data: callers must treat that as unsafe.
 */
export function effectiveAllergens(dish: { name: string; allergens: string[] | null }): string[] | null {
  if (dish.allergens === null) return null;
  return [...new Set([...dish.allergens, ...inferAllergensFromName(dish.name)])].sort();
}

/** Does free-text allergen `term` appear in the dish text? Word match, plural tolerant. */
export function textMentions(text: string, term: string): boolean {
  const t = term.toLowerCase().trim().replace(/e?s$/, "");
  if (!t) return false;
  const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}(e?s)?\\b`, "i").test(text);
}
