import type { Reply } from "../api";
import type { CookPlanView } from "./planView";
import { plainName } from "../recipes/words";
import { amountWords } from "./amountWords";
import type { Summary } from "./useAmounts";

export type Added = Reply<"AddedToList">["items"][number];

/** “a, b and c”. */
export const listed = (names: string[]) =>
  names.length < 2
    ? names.join("")
    : names.slice(0, -1).join(", ") + " and " + names[names.length - 1];

const amountOf = (
  value: string | null,
  unit: string | null | undefined,
  approximate = false,
) =>
  value === null
    ? ""
    : amountWords({
        ...{ kind: "measured", value, unit: unit ?? "unit" },
        ...{ min: null, max: null, approximate },
      });

/** What is new on an item that was on the list before. */
export function changed(item: Added) {
  const now = amountOf(item.amount, item.unit, item.estimated);
  const was = amountOf(
    item.earlier_amount,
    item.earlier_unit,
    item.earlier_estimated,
  );
  if (!now) return `${item.name}: any amount${was ? `, was ${was}` : ""}`;
  return now === was
    ? `Updated ${item.name}`
    : `${item.name}: now ${now}${was ? `, was ${was}` : ""}`;
}

type Unsure = {
  /** Only the reply about one recipe says why as well. */
  unsure: Array<Omit<Summary["unsure"][number], "causes">>;
};
type Judged = Unsure &
  Pick<Summary, "status" | "missing" | "food_count" | "missing_count">;
/** What there is and what is not: what is known in bold, and what else matters below it. */
export function answerWords(summary: Judged): [string, ...string[]] {
  const { status, missing, unsure, food_count, missing_count } = summary;
  if (status === "ready") return ["You have everything"];
  if (!missing.length && !unsure.length) return ["No ingredients to check"];
  const others = food_count - missing_count;
  // “The other 8” is all that is left, so it stands only when nothing is unsure.
  const have = !others
    ? []
    : unsure.length
      ? [`You have ${others} ${others > 1 ? "others" : "other"}`]
      : [`You have the other ${others > 1 ? others : "one"}`];
  const doubts = unsure.length
    ? [`Not sure about ${listed(unsure.map((each) => `“${each.text}”`))}`]
    : [];
  return missing.length
    ? [
        "Missing " + listed(missing.map((each) => plainName(each.name))),
        ...have,
        ...doubts,
      ]
    : ["Not sure you have everything", ...doubts];
}

/** The words of lines that nobody could read. Adding leaves them off the list. */
export const leftOut = (summary: Unsure) => [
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
 * “Full”. What making it takes is unsure then, because it may be there.
 */
export function uncounted({
  supply,
}: NonNullable<CookPlanView["uses"]>[number]): string | null {
  if (!supply?.food || supply.coverage !== "unknown") return null;
  const { review, recorded } = supply;
  return review.length > 0 || recorded.length > 0 ? supply.food.name : null;
}
export const mayHave = (names: string[]) =>
  `You may have ${listed(names)}, but ${names.length > 1 ? "they are" : "it is"} not counted`;
