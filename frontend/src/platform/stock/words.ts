import type { Reply } from "../api";
import { measured, toNumber } from "../readableAmount";
import { LEVELS } from "../stockLevels";

export type StockedFood = Reply<"StockedFood">;
export type Balance = Reply<"StockBalance">;
export type Place = Pick<Balance, "unit" | "state" | "basis">;
type Named = { name: string; form: string };

/** How a food can be tracked. */
export const MODES: Record<StockedFood["mode"], string> = {
  quantity: "By amount",
  presence: "By level",
  always: "Always on hand",
  untracked: "Not tracked",
};
/** At most this part of its bar reads as low. */
export const LOW = 0.25;

/** How full a food tracked by level is. Unknown has none. */
export const PARTS: Record<string, number> = {
  out: 0,
  low: LOW,
  half: 0.5,
  available: 0.75,
  full: 1,
};
/** The levels that one press sets. */
export const SET_LEVELS = ["out", "low", "half", "available", "full"] as const;

export const unitName = (unit: string) => (unit === "unit" ? "pieces" : unit);

/** What tells one balance of a food from its others. */
export const placeOf = ({ unit, state, basis }: Place) =>
  JSON.stringify([unit, state, basis]);

export const isTracked = ({ mode }: Pick<StockedFood, "mode">) =>
  mode === "quantity" || mode === "presence";
/** “Everything” lists these. */
export const isListed = (food: StockedFood) => food.recorded && isTracked(food);

/** Nobody counted it since it is tracked another way. */
const counts = (balance: Balance) => !balance.stale;
const fullestFirst = (a: Balance, b: Balance) =>
  (b.level ?? -1) - (a.level ?? -1) ||
  (placeOf(a) < placeOf(b) ? -1 : placeOf(a) > placeOf(b) ? 1 : 0);

/** A balance as a cook says it, such as “About 500 g cooked”. */
export function balanceWords({
  value,
  unit,
  state,
  basis,
  estimated,
}: Pick<Balance, "value" | "unit" | "state" | "basis"> & {
  estimated: number | boolean;
}) {
  if (unit === "presence") return LEVELS[value] ?? value;
  const words = [measured(value, unit), state, basis && `(${basis})`]
    .filter(Boolean)
    .join(" ");
  return estimated ? "About " + words : words;
}

export type Look = {
  words: string;
  /** How much of its bar is filled, or null when nobody knows. */
  part: number | null;
};

export const NEEDS_COUNT = "Needs a count";

/** What a row says of a food that is tracked, and how full its bar is. */
export function lookOf({
  mode,
  balances,
}: Pick<StockedFood, "mode" | "balances">): Look {
  if (mode === "presence") {
    const value = balances.find(counts)?.value ?? "unknown";
    return {
      words: LEVELS[value] ?? LEVELS.unknown,
      part: PARTS[value] ?? null,
    };
  }
  const known = balances.filter(counts).sort(fullestFirst);
  if (!known.length) return { words: NEEDS_COUNT, part: null };
  const held = known.filter(({ value }) => toNumber(value) > 0);
  if (!held.length)
    return known.length < balances.length
      ? { words: NEEDS_COUNT, part: null }
      : { words: LEVELS.out, part: 0 };
  const others = balances.length - (known.length - held.length) - 1;
  return {
    words: balanceWords(held[0]) + (others ? ` +${others} more` : ""),
    part: held[0].level,
  };
}

/**
 * What a message says once a balance is confirmed. A food is only out if none of its `others` can
 * have something. `first` is for an undo after which nothing is recorded.
 */
export function changedWords(
  name: string,
  now: Pick<
    Reply<"StockChanged">,
    "value" | "unit" | "state" | "basis" | "estimated" | "needs_count"
  >,
  others: Balance[],
  { undo = false, first = false } = {},
) {
  if (undo && first) return `The change to ${name} was taken back.`;
  const onlyThis = others.every(({ value, stale }) => value === "0" && !stale);
  const which =
    [now.state, now.basis && `(${now.basis})`].filter(Boolean).join(" ") ||
    "in " + unitName(now.unit);
  if (undo && now.needs_count)
    return `${name} needs a count again${onlyThis ? "" : ", " + which}.`;
  const says = (words: string) =>
    undo ? `${name} is back to ${words}.` : `${name} is ${words} now.`;
  if (now.value !== "0") return says(balanceWords(now));
  if (onlyThis) return says(LEVELS.out);
  return undo ? says("none left " + which) : `${name}: none left ${which}.`;
}

/** What is left out until someone asks for it. Half by level still shows. */
export const hasPlenty = (food: StockedFood) =>
  (lookOf(food).part ?? 0) >= (food.mode === "quantity" ? 0.5 : 0.75);

/** What a food that is not in stock yet says of itself. */
export const modeWords = (mode: StockedFood["mode"]) =>
  mode === "always" || mode === "untracked" ? MODES[mode] : "Not in stock yet";

const NAMES = new Intl.Collator(undefined, { sensitivity: "base" });
export const byName = <T extends Named & { id: string }>(a: T, b: T) =>
  NAMES.compare(a.name, b.name) ||
  NAMES.compare(a.form, b.form) ||
  (a.id < b.id ? -1 : 1);

/** Lowest first, then by name. What nobody knows comes last. */
export function byNeed(foods: StockedFood[]) {
  const part = new Map(foods.map((food) => [food.id, lookOf(food).part]));
  return [...foods].sort((a, b) => {
    const [one, two] = [part.get(a.id) ?? 2, part.get(b.id) ?? 2];
    return one - two || byName(a, b);
  });
}
