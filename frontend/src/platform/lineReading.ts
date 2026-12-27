import type { Document, Line } from "./api";
import { stateWords } from "./foodState";
import { sameValue } from "./draftMerge";
import type { Amount, Choice, Interpretation } from "./IngredientReview";
import { clearFoodEvidence, multiplyAmount } from "./lineFood";

const KINDS = {
  measured: "",
  to_taste: "to taste",
  as_needed: "as needed",
  unspecified: "no amount",
};
/** An amount in words, as the author wrote its unit. */
export function amountLabel(amount: Amount): string {
  if (amount.sum) return amount.sum.map(amountLabel).join(" + ");
  const value =
    amount.value ??
    (amount.min && amount.max
      ? amount.min + "–" + amount.max
      : KINDS[amount.kind]);
  return [
    amount.approximate ? "about" : "",
    value,
    amount.source_unit ?? amount.unit ?? "",
  ]
    .filter(Boolean)
    .join(" ");
}

type Requirement = Interpretation["requirements"][number];

/** A part of a reading without what means nothing: names, empty values and what the server fills in. */
function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([name, each]) =>
          name !== "id" &&
          name !== "selection_evidence" &&
          each !== null &&
          each !== undefined &&
          each !== "" &&
          each !== false &&
          !(Array.isArray(each) && !each.length) &&
          !(name === "basis" && each === "consumption") &&
          !(name === "certainty" && each === "exact") &&
          !(name === "source" && each === "author"),
      )
      .map(([name, each]) => [name, plain(each)]),
  );
}
/** Whether two values of a field mean the same. */
const same = (a: unknown, b: unknown, field = "value") =>
  sameValue(plain({ [field]: a }), plain({ [field]: b }));
const sameName = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

const FOOD = [
  "food",
  "food_id",
  "form_constraint",
  "substitution",
  "satisfaction",
] as const;
/** The other fields of a food, by the words they come from. */
const GROUPS = [
  [
    "amount",
    "package",
    "per_item",
    "unit_kind",
    "basis",
    "additional",
    "equivalents",
    "yield",
  ],
  ["preparation", "state"],
  ["size"],
  ["purpose"],
  ["notes"],
] as const;
type Field = (typeof FOOD)[number] | (typeof GROUPS)[number][number];
/** What another food clears. */
const CLEARED = Object.entries(clearFoodEvidence({} as Choice)).map(
  ([field]) => field as Field,
);

const list = (choice: Choice, field: Field): unknown[] => {
  const value = choice[field];
  return Array.isArray(value) ? value : value ? [value] : [];
};
/** The parts of one field that a cook set, in words. */
function inWords(field: Field, choice: Choice, old: Choice): string[] {
  const added = list(choice, field).filter(
    (each) => !list(old, field).some((before) => same(each, before)),
  );
  if (field === "food" || field === "food_id") return [choice.food];
  if (field === "substitution" || field === "satisfaction") return [];
  if (field === "basis") return ["what the amount is measured of"];
  if (field === "unit_kind") return ["what the unit counts"];
  return added.map((each) => {
    if (typeof each === "string")
      return field === "state" ? stateWords(each) : each;
    const { amount, purpose } = each as { amount?: Amount; purpose?: string };
    return [
      amountLabel(amount ?? (each as Amount)),
      purpose && "for " + purpose,
    ]
      .filter(Boolean)
      .join(" ");
  });
}
const NONE: Partial<Record<Field, string>> = {
  food_id: "that it has no food",
  package: "that it has no package",
  equivalents: "that it has no other measure",
  preparation: "that it has no preparation",
  size: "that it has no size",
  form_constraint: "that it has no form",
};

/** What the recipe asks for, also where a substitute took its place. */
const asked = (choice: Choice): Choice =>
  choice.substitution
    ? { ...choice, amount: choice.substitution.requested_amount }
    : choice;

/** Whether two readings found the same food, in the same form. */
const sameFood = (a: Choice, b: Choice) =>
  same(a.form_constraint, b.form_constraint) &&
  (a.food_id || b.food_id ? a.food_id === b.food_id : sameName(a.food, b.food));

/** One food of the line, or null where nobody can tell how much of a substitute it takes now. */
function mergeChoice(old: Choice, hand: Choice, now: Choice, lost: string[]) {
  const mine = asked(hand);
  const byHand = (field: Field) =>
    field === "food"
      ? // One food has several names.
        !(mine.food_id && mine.food_id === old.food_id) &&
        !sameName(mine.food, old.food)
      : !same(mine[field], old[field], field);
  const stays = sameFood(old, now);
  const otherFood = FOOD.some(byHand);
  const next: Record<string, unknown> = {
    ...now,
    id: hand.id,
    selection_evidence: null,
  };
  const take = (field: Field) => {
    next[field] = mine[field];
  };
  if (stays && otherFood) {
    FOOD.forEach(take);
    next.selection_evidence = hand.selection_evidence;
  }
  for (const group of GROUPS) {
    const kept = group.every((field) => same(old[field], now[field], field));
    for (const field of group)
      // The old food's own measures say nothing about another one.
      if (kept && byHand(field) && (stays || !CLEARED.includes(field)))
        take(field);
  }
  const merged = next as Choice;
  for (const field of [...FOOD, ...GROUPS.flat()]) {
    if (!byHand(field) || same(merged[field], mine[field], field)) continue;
    const words = inWords(field, mine, old);
    if (field === "food_id" && !mine.food_id) {
      if (!byHand("food")) lost.push(NONE.food_id!);
    } else if (words.length) lost.push(...words);
    // Another food empties these by itself, so nobody set them.
    else if (!otherFood && NONE[field]) lost.push(NONE[field]);
  }
  const { substitution } = merged;
  if (!substitution) return merged;
  const { amount } = merged;
  if (same(amount, mine.amount)) return { ...merged, amount: hand.amount };
  const unit = (each: Amount) => each.unit?.toLowerCase();
  if (
    amount.kind !== "measured" ||
    amount.sum ||
    unit(amount) !== unit(substitution.requested_amount)
  )
    return null;
  try {
    return {
      ...merged,
      amount: {
        ...multiplyAmount(amount, substitution.quantity_factor),
        unit: hand.amount.unit,
        source_unit: null,
      },
      substitution: { ...substitution, requested_amount: amount },
    };
  } catch {
    return null;
  }
}

/** What becomes of a reading that a cook set, once its line has other words. */
export type Reread = {
  /** The reading to save. Null when nothing set by hand is left, so the server reads the line. */
  reading: Interpretation | null;
  /** What to show: `reading`, or what the server will find. */
  shown: Interpretation;
  /** The values set by hand that went, in words. */
  lost: string[];
  /** The parts could not be matched, so the reading stayed and the line does not count. */
  unmatched: boolean;
};

/**
 * Puts together what a cook set by hand and the new words of its line, one group of fields at a
 * time. `old` is what the app reads in the words of `hand`, and `now` in the new `text`. Where the
 * words of a group stayed, the value set by hand stays. Otherwise the new words win.
 */
export function reread(
  hand: Interpretation,
  old: Interpretation,
  now: Interpretation,
  text: string,
): Reread {
  const read = { reading: null, shown: now, lost: [], unmatched: false };
  const nothingByHand = (mine: Interpretation, other: Interpretation) =>
    same(mine.requirements, other.requirements) &&
    same(mine.unresolved, other.unresolved);
  if (nothingByHand(hand, old)) return read;
  const stuck = { ...read, reading: hand, shown: hand, unmatched: true };
  const shape = ({ requirements }: Interpretation) =>
    requirements.map(({ choices }) => choices.length).join();
  if (shape(hand) !== shape(old) || shape(now) !== shape(old)) return stuck;
  // The app may have read this amount itself, by rules that it no longer has. Nobody can tell, so a cook looks.
  const rules = (each: Interpretation) => each.parser_version?.split("+")[0];
  const otherAmount = hand.requirements.some((need, r) =>
    need.choices.some(
      (each, c) =>
        !same(asked(each).amount, old.requirements[r].choices[c].amount),
    ),
  );
  if (rules(hand) && rules(hand) !== rules(old) && otherAmount) return stuck;
  const lost: string[] = [];
  /** One value that is a group by itself. */
  function pick<T>(mine: T, before: T, after: T, words: () => string[]) {
    if (same(mine, before) || same(mine, after)) return after;
    if (same(before, after)) return mine;
    lost.push(...words());
    return after;
  }
  const requirements: Requirement[] = [];
  for (const [r, need] of hand.requirements.entries()) {
    const before = old.requirements[r];
    const after = now.requirements[r];
    const choices: Choice[] = [];
    for (const [c, choice] of need.choices.entries()) {
      const merged = mergeChoice(
        before.choices[c],
        choice,
        after.choices[c],
        lost,
      );
      if (!merged) return stuck;
      choices.push(merged);
    }
    requirements.push({
      id: need.id,
      choices,
      optional: pick(need.optional, before.optional, after.optional, () => [
        need.optional ? "optional" : "that it is not optional",
      ]),
      divided: pick(need.divided, before.divided, after.divided, () => [
        need.divided
          ? "divided between steps"
          : "that it is not divided between steps",
      ]),
    });
  }
  const reading: Interpretation = {
    parser_version: now.parser_version,
    needs_review: false,
    source_text: text,
    requirements,
    unresolved: pick(hand.unresolved, old.unresolved, now.unresolved, () =>
      hand.unresolved.length
        ? hand.unresolved
        : ["that every word of it was read"],
    ),
  };
  const told = { lost: [...new Set(lost)], unmatched: false };
  return nothingByHand(reading, now)
    ? { ...told, reading: null, shown: now }
    : { ...told, reading, shown: reading };
}

/** Reads one line. With `match` it also finds the foods, as a save would. */
export type LineReader = (
  text: string,
  match: boolean,
) => Promise<Interpretation>;
/** Asks once for the same words. What failed is asked again. */
export function cached(read: LineReader): LineReader {
  const asked = new Map<string, Promise<Interpretation>>();
  return (text, match) => {
    const key = JSON.stringify([text, match]);
    const before = asked.get(key);
    if (before) return before;
    const answer = read(text, match);
    asked.set(key, answer);
    answer.catch(() => asked.delete(key));
    return answer;
  };
}

/** The words of saved lines whose foods the app never touches: someone chose or removed them. */
export const decidedWords = (saved: Document | null) =>
  new Set(
    (saved?.ingredients ?? [])
      .filter((line) => !line.interpretation?.automatic)
      .map((line) => line.text),
  );

/** Whether a reading belongs to other words. The server finds the same out at each save. */
export const isOutdated = (
  { source_text, needs_review }: Interpretation,
  text: string,
) => (source_text ? source_text !== text : !!needs_review);

/**
 * Whether a cook changed a reading that does not fit the words of its line. Their values are newer
 * than those words, so they stay as they are, and the line counts for nothing until someone says
 * that it is right.
 */
export function awaitsCheck(
  { interpretation: own }: Line,
  text: string,
  saved?: Line,
) {
  return (
    !!own?.needs_review &&
    own.source_text !== text &&
    !sameValue(own, saved?.interpretation ?? null)
  );
}

/**
 * What a save has to do about the reading of a line with this `text`.
 *
 * - `keep` · Nothing. Nobody changed the words, or it was read from them. Or a cook corrected a
 *   reading that does not fit them, and has not said that it is right: see `awaitsCheck`.
 * - `server` · The server reads the line, because no cook set anything in it.
 * - `merge` · A cook set something and the words are others since: see `reread`.
 */
export function readingOf(line: Line, text: string, saved?: Line) {
  const own = line.interpretation ?? null;
  const before = saved?.interpretation ?? null;
  if (saved && saved.text === text && sameValue(own, before))
    return { does: "keep" } as const;
  if (!own) return { does: "server" } as const;
  const words = own.source_text ?? saved?.text ?? text;
  if (words === text) return { does: "keep" } as const;
  if (own.automatic) return { does: "server" } as const;
  if (awaitsCheck(line, text, saved)) return { does: "keep" } as const;
  return { does: "merge", own, words } as const;
}

/** Reads what `readingOf` says to merge. */
export async function mergeReading(
  read: LineReader,
  own: Interpretation,
  words: string,
  text: string,
): Promise<Reread> {
  const [old, now] = await Promise.all([read(words, true), read(text, true)]);
  // Without the words it came from, the server would take the reading for one of the new words.
  return reread({ ...own, source_text: words }, old, now, text);
}
