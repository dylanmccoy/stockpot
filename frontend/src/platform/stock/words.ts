import type { Reply } from "../api";
import { measured, toNumber } from "../readableAmount";
import { LEVELS } from "../stockLevels";

export type StockedFood = Reply<"StockedFood">;
export type Balance = Reply<"Balance">;
export type Place = Pick<Balance, "unit" | "state" | "basis">;
type Named = { name: string; form: string };

/** How full a food tracked by level is. Unknown has none. */
export const PARTS: Record<string, number> = {
  out: 0,
  low: 0.25,
  half: 0.5,
  available: 0.75,
  full: 1,
};
/** The levels that one press sets. */
export const SET_LEVELS = Object.keys(PARTS);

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
  if (!known.length) return { words: "Needs a count", part: null };
  const held = known.filter(({ value }) => toNumber(value) > 0);
  if (!held.length) return { words: LEVELS.out, part: 0 };
  const others = balances.length - (known.length - held.length) - 1;
  return {
    words: balanceWords(held[0]) + (others ? ` +${others} more` : ""),
    part: held[0].level,
  };
}

/** What is left out until someone asks for it. Half by level still shows. */
export const hasPlenty = (food: StockedFood) =>
  (lookOf(food).part ?? 0) >= (food.mode === "quantity" ? 0.5 : 0.75);

/** What a food that is not in stock yet says of itself. */
export const modeWords = (mode: StockedFood["mode"]) =>
  mode === "always"
    ? "Always on hand"
    : mode === "untracked"
      ? "Not tracked"
      : "Not in stock yet";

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
