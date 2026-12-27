import type { Food } from "./Catalog";
import type { Amount, Choice, Interpretation } from "./IngredientReview";

/** A food that was picked for a choice. A substitute brings how much of it stands for one unit. */
export type Picked = { food: Food; factor?: string; unit?: string };

/** Exactly this many times the amount. It throws where that is no amount. */
export function multiplyAmount(amount: Amount, factor: string): Amount {
  if (amount.sum)
    return {
      ...amount,
      sum: amount.sum.map((term) => multiplyAmount(term, factor)),
    };
  const fraction = (s: string): [bigint, bigint] => {
    if (s.length > 40 || !/^\d+(?:\.\d+|\/\d+)?$/.test(s))
      throw new Error("Invalid amount");
    const [whole, denominator] = s.split("/");
    const [a, b = ""] = whole.split(".");
    const n = BigInt(a + b),
      d = denominator ? BigInt(denominator) : 10n ** BigInt(b.length);
    if (n <= 0n || d <= 0n) throw new Error("Invalid amount");
    return [n, d];
  };
  if (amount.value === null) {
    if (amount.min === null || amount.max === null)
      throw new Error("Missing range");
    const [min, minDen] = fraction(amount.min),
      [max, maxDen] = fraction(amount.max);
    if (min * maxDen > max * minDen) throw new Error("Reversed range");
  }
  function multiply(value: string | null): string | null {
    if (value === null) return null;
    const [a, b] = fraction(value),
      [c, d] = fraction(factor);
    const gcd = (x: bigint, y: bigint): bigint => (y ? gcd(y, x % y) : x);
    const n = a * c,
      den = b * d,
      divisor = gcd(n, den);
    const result =
      den / divisor === 1n
        ? String(n / divisor)
        : String(n / divisor) + "/" + String(den / divisor);
    if (result.length > 40)
      throw new Error("Amount exceeds supported precision");
    return result;
  }
  return {
    ...amount,
    value: multiply(amount.value),
    min: multiply(amount.min),
    max: multiply(amount.max),
  };
}

/** The choice without what is true of its old food only. */
export function clearFoodEvidence(choice: Choice): Choice {
  return {
    ...choice,
    package: null,
    per_item: null,
    equivalents: [],
    yield: null,
    additional: [],
    state: "",
    size: null,
    preparation: [],
    form_constraint: null,
    unit_kind: null,
  };
}

/** The draft lists hold what is typed, so spaces and blank entries go only when applied. */
export function withoutBlanks(draft: Interpretation): Interpretation {
  const clean = (list: string[]) =>
    list.map((entry) => entry.trim()).filter(Boolean);
  return {
    ...draft,
    unresolved: clean(draft.unresolved),
    requirements: draft.requirements.map((r) => ({
      ...r,
      choices: r.choices.map((choice) => ({
        ...choice,
        preparation: clean(choice.preparation),
      })),
    })),
  };
}

/** A reading that a person went through. From here on it is theirs, also when they changed nothing. */
export function reviewed(draft: Interpretation, text: string): Interpretation {
  const { automatic: _mark, ...reading } = withoutBlanks(draft);
  return { ...reading, source_text: text, needs_review: false };
}

/** What the recipe asks for, also when a substitute has taken its place. */
export const requestedOf = (choice: Choice) => ({
  food:
    choice.substitution?.requested_food ??
    choice.satisfaction?.requested_food ??
    choice.food,
  amount: choice.substitution?.requested_amount ?? choice.amount,
});

/** The choice with this food, and whether that takes the place of another one. */
export function withFood(choice: Choice, { food, factor, unit }: Picked) {
  const requested = requestedOf(choice);
  const relationship = food.relationship;
  const target = relationship?.target_name ?? requested.food;
  const lower = (words: string) => words.trim().toLocaleLowerCase();
  const compatibleForm =
    !food.form ||
    !choice.form_constraint ||
    food.form.toLocaleLowerCase() ===
      choice.form_constraint.toLocaleLowerCase();
  // The line has no food of the household yet, so all that it says is about this one. The server
  // tells a first food in the same way. A substitute is never the food that the line is about.
  const first =
    !choice.food_id && !choice.substitution && !choice.satisfaction && !factor;
  const changed = choice.food_id
    ? choice.food_id !== food.id
    : !first && !(lower(choice.food) === lower(food.name) && compatibleForm);
  const asked = {
    relation_id: relationship?.id ?? null,
    requested_food: target,
    requested_form: relationship?.target_form || null,
  };
  const next: Choice = {
    ...(changed ? clearFoodEvidence(choice) : choice),
    food: food.name,
    food_id: food.id,
    form_constraint:
      changed || (first && !compatibleForm)
        ? food.form || null
        : choice.form_constraint || food.form || null,
    selection_evidence: food.selection_evidence ?? null,
    amount: factor
      ? {
          ...multiplyAmount(requested.amount, factor),
          unit: unit ?? requested.amount.unit,
          source_unit: null,
        }
      : requested.amount,
    substitution:
      factor && relationship
        ? {
            ...asked,
            requested_amount: requested.amount,
            quantity_factor: factor,
          }
        : null,
    satisfaction: relationship?.kind === "satisfies" ? asked : null,
  };
  return { choice: next, changed };
}
