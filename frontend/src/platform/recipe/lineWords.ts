import type { Line } from "../api";
import type { Amount, Choice } from "../IngredientReview";
import {
  amountWords,
  isMeasure,
  numberWords,
  unitFor,
  unitNamed,
} from "./amountWords";
import {
  exact,
  isNone,
  mixed,
  over,
  same,
  times,
  written,
  type Exact,
} from "./exact";
import { JOINS, numbersIn, type Found } from "./numbers";
import { sameScale } from "./servings";

/** A piece of a line or a step. An `unscaled` one keeps the recipe's own amount at another size. */
export type Part = { text: string; kind?: "amount" | "unscaled" };
/** What a cooking plan says about one food of a line. */
export type PlannedAmount = {
  id?: string;
  scale_factor: string;
  selection: { substitute: string | null; substitution_factor: string };
};
/** The amount that a diagram gives a line nobody read, as written and in the plan. */
export type LineTotal = { quantity: string; unit: string; scaled: string };

const ONE = exact("1");
const NUMBER_WORD =
  /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|several|few|(?<!\bin\s+)half)\b|\ban?\s+(\w+)/gi;
/** Whether the words hold an amount as in “a cup” and “two lemons”. */
const wordsSayAmount = (text: string) =>
  [...text.matchAll(NUMBER_WORD)].some(
    ([, thing]) => !thing || !!unitNamed(thing),
  );
/** The same, or in figures. */
const saysAmount = (text: string) =>
  numbersIn(text).length > 0 || wordsSayAmount(text);

/** What follows a number that is a length, as in “9-inch pie crust” and “9x13-inch”. */
const LENGTH =
  /^(?:\s*[-‐‑–]?\s*(?:[-‐‑–x×]|(?:to|by)\b)\s*[-‐‑–]?\s*\d[\d./]*[¼½¾⅓⅔⅛]?){0,2}[\s‐‑–-]*(?:["″”]|(?:inch(?:es)?|[cm]m|(?:centi|milli)met(?:er|re)s?)\b|in(?![\w-]))/i;
/** “3 x 12-inch” and “4 1/2-inch thick” may begin with how many there are. */
const MAY_COUNT =
  /^(?:about\s+)?(?!1(?![\d./]))\d+(?:\s*[x×]|\s+\d+\/\d|\s*[¼½¾⅓⅔⅛]|\s+[-‐‑–]\s*\d)/i;
/** An amount that the words should hold, and what it is now. */
type Expected = {
  amount: Amount;
  factor: Exact;
  must: boolean;
  /** Which food of the line it is for, and which choice of it. */
  food: number;
  choice: Choice | null;
};
type Change = { from: number; to: number; text: string };

const terms = (amount: Amount): Amount[] => amount.sum ?? [amount];
const measured = (amount: Amount) =>
  !isNone(amount.value) || (!isNone(amount.min) && !isNone(amount.max));

function expectedOf(choice: Choice, factor: Exact, food: number): Expected[] {
  const own = terms(choice.amount).map((amount) => ({ amount, must: true }));
  const beside = [
    ...(choice.equivalents ?? []).map((each) => each.amount),
    ...(choice.yield ? [choice.yield.amount] : []),
    ...(choice.additional ?? []),
  ].map((amount) => ({ amount, must: false }));
  return [...own, ...beside]
    .filter(({ amount }) => measured(amount))
    .map((each) => ({ ...each, factor, food, choice }));
}

/** What the plan multiplies the written amount of a food by. */
export function factorOf(plan: PlannedAmount | undefined): Exact {
  const { substitute, substitution_factor } = plan?.selection ?? {};
  const factor = exact(plan?.scale_factor ?? "1");
  return substitute ? over(factor, exact(substitution_factor!)) : factor;
}

/** Finds each amount in the words. Null when one that must be there is not. */
function changes(text: string, expected: Expected[]): Change[] | null {
  const numbers = numbersIn(text);
  const taken = new Set<Found>();
  const made: Array<
    Change & Pick<Expected, "food" | "choice"> & { was: string }
  > = [];
  // An amount without a number of its own, as in “plus a handful of parsley” or “1-inch piece”.
  // A number in the name of a food is none, as in “half and half” and “two percent milk”.
  const inWords = wordsSayAmount(
    expected.reduce(
      (words, { choice }) => (choice ? words.replace(choice.food, " ") : words),
      text,
    ),
  );
  const another =
    inWords || numbers.some((each) => LENGTH.test(text.slice(each.end)));
  for (const { amount, factor, must, food, choice } of expected) {
    const ends = [
      amount.value ?? amount.min!,
      amount.value ? null : amount.max,
    ].flatMap((end) => (isNone(end) ? [] : [exact(end)]));
    const spots = numbers.flatMap((first, i) => {
      const last = numbers[i + ends.length - 1];
      const fits =
        last &&
        ends.every((end, n) => same(numbers[i + n].value, end)) &&
        (first === last || JOINS.test(text.slice(first.end, last.start)));
      if (!fits || taken.has(first) || taken.has(last)) return [];
      // “1-inch piece ginger” is one piece, and the 1 in it is a length.
      if (LENGTH.test(text.slice(last.end))) return [];
      const unit = amount.unit && amount.unit !== "unit" ? amount.unit : null;
      const says =
        !!unit &&
        !!last.unit &&
        (unitNamed(last.unit) === (unitNamed(unit) ?? unit) ||
          last.unit === amount.source_unit);
      // Another weight or volume is another amount, such as the size of a can.
      if (!says && isMeasure(last.unit)) return [];
      return [{ first, last, says, sure: says || !unit }];
    });
    const spot = spots.find((each) => each.sure) ?? spots[0];
    const now = ends.map((end) => times(end, factor));
    const was = JSON.stringify([
      ends.map(written),
      now.map(written),
      unitNamed(amount.unit ?? "") ?? amount.unit ?? "unit",
    ]);
    if (!spot) {
      // One number can stand for several foods, as in “1/2 tsp each salt and pepper”.
      const shared = made.some(
        (each) =>
          each.was === was &&
          each.choice !== choice &&
          !(each.food === food ? inWords : another),
      );
      if (must && !shared) return null;
      continue;
    }
    const { first, last, says } = spot;
    taken.add(first).add(last);
    const kept = same(factor, ONE);
    const shown = (found: Found, value: Exact) =>
      kept
        ? found.text.includes("/")
          ? mixed(value)
          : found.text
        : numberWords(value, says ? last.unit : amount.unit);
    const join = first === last ? "" : text.slice(first.end, last.start);
    const top = now[now.length - 1];
    made.push({
      from: first.start,
      to: says ? last.unitEnd : last.end,
      text:
        shown(first, now[0]) +
        (first === last
          ? ""
          : (kept ? join : join.replace(/^\s*-\s*$/, "–")) + shown(last, top)) +
        (says
          ? text.slice(last.end, last.unitEnd - last.unit.length) +
            (kept ? last.unit : unitFor(last.unit, top))
          : ""),
      ...{ was, food, choice },
    });
  }
  return made.sort((a, b) => a.from - b.from);
}

/** The words around a number that say only that amount, such as “(about 240 ml)”. */
function around(text: string, { start, unitEnd }: Found): [number, number] {
  const open =
    /\(\s*(?:(?:about|around|approximately|approx\.?|or)\s+|~\s*)?$/i.exec(
      text.slice(0, start),
    );
  return open && text[unitEnd] === ")"
    ? [open.index, unitEnd + 1]
    : [start, unitEnd];
}

/** The server read the size of one piece as how many there are, as in “9-inch pie crust”. */
function readsSize(text: string, { amount }: Choice) {
  if (amount.unit && amount.unit !== "unit") return false;
  const end = amount.value ?? amount.max;
  if (isNone(end)) return false;
  const spots = numbersIn(text).filter((each) => same(each.value, exact(end)));
  return (
    spots.length > 0 && spots.every((each) => LENGTH.test(text.slice(each.end)))
  );
}

/** Whether the number of a line is the size of one piece, so that no other size of the recipe changes it. */
export const namesSize = ({ text, interpretation }: Line) =>
  !!interpretation?.requirements.some(({ choices }) =>
    choices.some((choice) => readsSize(text, choice)),
  );

/** Whether a number in the words is the size of a package or a piece, which stays at any scale. */
function sizesOf(text: string, choice: Choice) {
  const sizes: Exact[] = [];
  for (let each = choice.package; each; each = each.package ?? null)
    if (each.value) sizes.push(exact(each.value));
  if (choice.per_item?.value) sizes.push(exact(choice.per_item.value));
  return ({ value, end, unit, unitEnd }: Found) => {
    const [, next = ""] = /^\)?\s*([a-z]+)/i.exec(text.slice(unitEnd)) ?? [];
    return (
      sizes.some((size) => same(size, value)) ||
      // “14-ounce can”, “400g tins”, “200 g each”
      text.slice(end, unitEnd - unit.length).includes("-") ||
      next.toLowerCase() === "each" ||
      (!!unitNamed(next) && !isMeasure(next))
    );
  };
}

/**
 * An ingredient line for the servings on screen, in the recipe's own words. Each amount is
 * replaced where it stands, or none is. If one cannot be found, the words stay and `added` says
 * what the amounts are. `planned` is what the plan says of this line, empty when the server could
 * not read it, and null while there is no plan.
 */
export function lineWords(
  line: Line,
  planned: PlannedAmount[] | null,
  scale: string,
  total?: LineTotal,
): { parts: Part[]; added: string[] } {
  const { text } = line;
  const ownSize = sameScale(scale, "1");
  const foods = (line.interpretation?.requirements ?? []).flatMap((food) => {
    const plan = planned?.find((each) => each.id === food.id);
    if (planned && !plan) return [];
    return [{ choices: food.choices, factor: factorOf(plan) }];
  });
  if (!foods.length && total) {
    const amount = {
      ...{ kind: "measured", value: total.quantity, unit: total.unit },
      ...{ min: null, max: null, approximate: false },
    } satisfies Amount;
    const factor = over(exact(total.scaled), exact(total.quantity));
    const found = changes(text, [
      { amount, factor, must: true, food: 0, choice: null },
    ]);
    return found
      ? { parts: assemble(text, found, []), added: [] }
      : {
          parts: [{ text }],
          added: same(factor, ONE)
            ? []
            : [amountWords({ ...amount, value: total.scaled })],
        };
  }
  const size = foods.some(({ choices }) =>
    choices.some((choice) => readsSize(text, choice)),
  );
  if (size)
    return {
      parts: [{ text, ...(!ownSize && { kind: "unscaled" }) }],
      added: [],
    };
  if (!foods.length) {
    return {
      parts: [
        { text, ...(!ownSize && saysAmount(text) && { kind: "unscaled" }) },
      ],
      added: [],
    };
  }
  const found = changes(
    text,
    foods.flatMap(({ choices, factor }, i) =>
      choices.flatMap((choice) => expectedOf(choice, factor, i)),
    ),
  );
  const unscaled: Array<[number, number]> = [];
  const lost: string[] = [];
  if (!ownSize) {
    const counted = foods.some(({ choices }) =>
      choices.some(({ amount }) => terms(amount).some(measured)),
    );
    for (const words of line.interpretation?.unresolved ?? []) {
      const all = numbersIn(words);
      const cut =
        all.every((each) => LENGTH.test(words.slice(each.end))) &&
        (counted || !MAY_COUNT.test(words));
      if (all.length ? cut : !saysAmount(words)) continue;
      const at = text.indexOf(words);
      if (at < 0) lost.push(words);
      else unscaled.push([at, at + words.length]);
    }
    const sizes = foods.flatMap(({ choices }) =>
      choices.map((choice) => sizesOf(text, choice)),
    );
    if (found)
      for (const number of numbersIn(text)) {
        const within = (from: number, to: number) =>
          number.start >= from && number.start < to;
        if (
          isMeasure(number.unit) &&
          !found.some(({ from, to }) => within(from, to)) &&
          !unscaled.some(([from, to]) => within(from, to)) &&
          !sizes.some((holds) => holds(number))
        )
          unscaled.push(around(text, number));
      }
  }
  const changed = !ownSize || foods.some(({ factor }) => !same(factor, ONE));
  return {
    parts: [
      ...assemble(text, found ?? [], unscaled),
      ...lost.flatMap((words): Part[] => [
        { text: " " },
        { text: words, kind: "unscaled" },
      ]),
    ],
    added:
      found || !changed
        ? []
        : foods.map(({ choices, factor }) =>
            [
              amountWords(scaled(choices[0].amount, factor)),
              foods.length > 1 && choices[0].food,
            ]
              .filter(Boolean)
              .join(" "),
          ),
  };
}

const scaled = (amount: Amount, factor: Exact): Amount => {
  const now = (raw: string | null) =>
    raw === null ? null : written(times(exact(raw), factor));
  return {
    ...amount,
    ...{ value: now(amount.value), min: now(amount.min), max: now(amount.max) },
    sum: amount.sum?.map((term) => scaled(term, factor)),
  };
};

function assemble(
  text: string,
  found: Change[],
  unscaled: Array<[number, number]>,
): Part[] {
  const pieces = [
    ...found.map(({ from, to, text: now }) => ({
      ...{ from, to },
      part: { text: now, kind: "amount" } as Part,
    })),
    ...unscaled.map(([from, to]) => ({
      ...{ from, to },
      part: { text: text.slice(from, to), kind: "unscaled" } as Part,
    })),
  ].sort((a, b) => a.from - b.from);
  const parts: Part[] = [];
  let at = 0;
  for (const { from, to, part } of pieces) {
    if (from < at) continue;
    if (from > at) parts.push({ text: text.slice(at, from) });
    parts.push(part);
    at = to;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}
