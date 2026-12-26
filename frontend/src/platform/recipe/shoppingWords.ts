import type { Reply } from "../api";
import type { CookPlanView } from "./planView";
import { amountWords } from "./amountWords";
import type { Summary } from "./useAmounts";

export type Added = Reply<"AddedToList">["items"][number];

/** “a, b and c”. */
export const listed = (names: string[]) =>
  names.length < 2
    ? names.join("")
    : names.slice(0, -1).join(", ") + " and " + names[names.length - 1];

const amountOf = (value: string | null, unit: string | null | undefined) =>
  value === null
    ? ""
    : amountWords({
        ...{ kind: "measured", value, unit: unit ?? "unit" },
        ...{ min: null, max: null, approximate: false },
      });

/** What is new on an item that was on the list before. */
export function changed(item: Added) {
  const now = amountOf(item.amount, item.unit);
  const was = amountOf(item.earlier_amount, item.earlier_unit);
  if (!now) return `${item.name}: any amount${was ? `, was ${was}` : ""}`;
  return now === was
    ? `Updated ${item.name}`
    : `${item.name}: now ${now}${was ? `, was ${was}` : ""}`;
}

/** The words of lines that nobody could read. Adding leaves them off the list. */
export const leftOut = (summary: Pick<Summary, "unsure">) => [
  ...new Set(summary.unsure.flatMap((each) => each.remarks)),
];
export const notOnList = (words: string[]) =>
  "Not on the list: " + words.join("; ");

/** What one press did, naming everything. `left` is what it left out. */
export function addedWords(items: Added[], left: string[]) {
  const fresh = items.filter((item) => item.result === "added");
  const names = (which: (item: Added) => boolean) =>
    listed(fresh.filter(which).map((item) => item.name));
  const low = names((item) => item.status === "low");
  const optional = names((item) => item.optional && item.status !== "low");
  const needed = (item: Added) => !item.optional && item.status !== "low";
  const missing = names((item) => needed(item) && item.status === "missing");
  const unsure = names((item) => needed(item) && item.status === "unsure");
  const kept = listed(
    items.filter((item) => item.result === "kept").map((item) => item.name),
  );
  return [
    !items.length && "Nothing was added",
    missing && "Added " + missing,
    unsure && "Not sure about " + unsure,
    low && "Running low: " + low,
    optional && "Optional: " + optional,
    ...items.filter((item) => item.result === "changed").map(changed),
    kept && "Already on the list: " + kept,
    left.length > 0 && notOnList(left),
  ]
    .filter(Boolean)
    .join(". ");
}

/**
 * The linked food that stock knows but nobody can count for this use, such as a sauce marked
 * “Full”. The server then lists what making it takes as missing, though it may be there (U05A-D5).
 */
export function uncounted({
  supply,
}: NonNullable<CookPlanView["uses"]>[number]): string | null {
  if (!supply?.food || supply.coverage !== "unknown") return null;
  const { review, recorded } = supply;
  return review.includes("untracked") || recorded.length > 0
    ? supply.food.name
    : null;
}
export const mayHave = (names: string[]) =>
  `You may have ${listed(names)}, but ${names.length > 1 ? "they are" : "it is"} not counted`;
