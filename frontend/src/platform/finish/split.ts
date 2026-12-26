import type { Reply } from "../api";
import { measured } from "../readableAmount";

/** What a batch was planned to make, and where what is left could go. */
export type BatchOutput = Reply<"PlannedOutput">;
type KeepableFood = Reply<"KeepableFood">;

export type Exact = [bigint, bigint];
const PARTS = ["made", "used", "discarded"] as const;
type SplitPart = (typeof PARTS)[number];
/** How the cook splits what one batch made. The rest is kept. */
export type Split = Record<SplitPart, string> & {
  /** What it is kept as: a food ID, `NEW`, `RECORD` or nothing yet. */
  food: string;
  /** What that food is called, for when nobody can look it up. */
  name: string;
};
export const NEW = "new";
/** Only written down. Nothing is added to stock. */
export const RECORD = "record";

/** The amount as an exact fraction, or null when it is none. One of the server can be of any length. */
export function parse(raw: string): Exact | null {
  if (!/^\d+(\.\d+|\/\d+)?$/.test(raw)) return null;
  const [value, over] = raw.split("/");
  const [whole, decimal = ""] = value.split(".");
  const denominator = over ? BigInt(over) : 10n ** BigInt(decimal.length);
  return denominator ? [BigInt(whole + decimal), denominator] : null;
}
/** The same for what a box holds. The server takes no more than 200 characters from one. */
export const parseTyped = (raw: string) =>
  raw.trim().length > 200 ? null : parse(raw.trim());
export const plus = ([a, b]: Exact, [c, d]: Exact): Exact => [
  a * d + c * b,
  b * d,
];
export const minus = ([a, b]: Exact, [c, d]: Exact): Exact => [
  a * d - c * b,
  b * d,
];
export function written([n, d]: Exact) {
  let [a, b] = [n, d];
  while (b) [a, b] = [b, a % b];
  if (a < 0n) a = -a;
  return d / a === 1n ? String(n / a) : `${n / a}/${d / a}`;
}

const amountsOf = (split: Split) =>
  PARTS.map((part) => parseTyped(split[part]));

/** What is left to keep, or null when that cannot be told. */
export function leftOf(split: Split): string | null {
  const [made, used, discarded] = amountsOf(split);
  if (!made || !used || !discarded) return null;
  const left = minus(made, plus(used, discarded));
  return left[0] < 0n ? null : written(left);
}

/** Why a food cannot take what was kept, or nothing. */
export function unusable(food: KeepableFood, unit: string | null) {
  if (food.mode !== "quantity") return "nobody counts how much of it there is";
  if (unit && food.counted_in.length && !food.counted_in.includes(unit))
    return `it is counted in ${food.counted_in.join(", ")}`;
  if (food.needs_count) return "it needs a new count on the Stock page first";
  return "";
}

/** The split as it was planned, for the cook to correct. */
export function planned(output: BatchOutput, gone: string[]): Split {
  const { planned_amount, needed_amount, stock_unit, foods } = output;
  const food = foods.find(
    (each) =>
      (each.planned || each.linked) &&
      !unusable(each, stock_unit) &&
      !gone.includes(each.id),
  );
  return {
    made: planned_amount ?? "",
    used: needed_amount ?? "",
    discarded: "0",
    food: stock_unit === null ? RECORD : (food?.id ?? ""),
    name: food?.name ?? "",
  };
}

/** What must be put right before this split can be recorded, or nothing. */
export function problemOf(split: Split, unit: string): string {
  if (amountsOf(split).some((amount) => !amount))
    return "Enter each amount, such as 80 or 1/2. Enter 0 for none.";
  const left = leftOf(split);
  if (left === null) {
    const [made, used, discarded] = PARTS.map((part) =>
      measured(split[part].trim(), unit),
    );
    return `${used} used and ${discarded} thrown away is more than the ${made} made.`;
  }
  if (!split.food) return "Choose what to keep it as.";
  if (split.food === RECORD) return "";
  if (left === "0") return "Nothing is left to keep, so nothing can be added.";
  if (split.food === NEW && !split.name.trim()) return "Name the new food.";
  return "";
}

/** The split as the server takes it. */
export const sentOutput = (scope_id: string, split: Split) => ({
  scope_id,
  actual_amount: split.made.trim(),
  used_amount: split.used.trim(),
  retained_amount: leftOf(split) ?? "0",
  discarded_amount: split.discarded.trim(),
  credit:
    split.food === RECORD || !split.food
      ? null
      : split.food === NEW
        ? { new_food: { name: split.name.trim(), mode: "quantity" as const } }
        : { food_id: split.food },
});

/** Whether the server takes two food names for one. */
export const sameName = (one: string, other: string) => {
  const [a, b] = [one, other].map((name) =>
    name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase(),
  );
  return a === b;
};
