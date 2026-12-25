import type { Line, StepDetails } from "../api";
import { sliceCodePoints } from "../codePoints";
import { amountWords, isMeasure, unitNamed } from "./amountWords";
import type { Part } from "./lineWords";
import { JOINS, numbersIn, withSigns } from "./numbers";
import { sameScale } from "./servings";

/** A time that a step writes. A timer for “25–30 minutes” counts the least. */
export type StepTime = { min_seconds: number; max_seconds: number };
export type StepPart = Part | { text: string; kind: "time"; time: StepTime };

const VESSEL =
  /^\s*(?:pots?|(?:sauce|frying|baking|loaf|cake|roasting)?\s*(?:pans?|tins?)|skillets?|dish(?:es)?|bowls?|ovens?|casseroles?|mou?lds?|containers?|jugs?|ramekins?|measur\w*)\b/i;
const IN_WORDS =
  /\b(?:an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|several|(?:a\s+)?few|half(?:\s+an?)?)\s+([a-z]+)\b/gi;
/** After “a” these are amounts too. “A can” or “a box” may be anything. */
const SOME = /^(?:handful|pinch|dash|splash|glug|knob|dollop|sprig|clove)$/i;
/** What a cook cuts something into. */
const PIECE = /^(?:piece|slice|block|stick|stalk|bunch|box)(?:es|s)?$/i;
const INTO = /\bin(?:to)?\s+(?:about\s+)?$/i;
/** Before a number that counts no food, as in “into 4 pieces”, “step 3” and “size 8”. */
const PLACE =
  /\b(?:into|onto|between|at|for|by|every|serves|makes|steps?|steps?\s+\d+\s*(?:and|or|to|,|[-–])|mark|gas|no|number|nr|part|page|level|speed|setting|method|option|day|type|size)\.?\s*(?:about\s+)?$/i;
/** What is counted but is no food: a size, a time, a heat, a tool, a turn or a part of the dish. */
const OTHER_THING =
  /^(?:°?[cf]|degrees?|celsius|fahrenheit|fan|conventional|convection|mm|cms?|centi?met(?:er|re)s?|met(?:er|re)s?|inch(?:es)?|times?|secs?|seconds?|mins?|minutes?|hrs?|hours?|days?|nights?|weeks?|months?|stages?|intervals?|go(?:es)?|lots|additions?|stirs?|shakes?|strokes?|steps?|sides?|corners?|edges?|ends?|folds?|turns?|cuts?|slits?|holes?|wells?|circles?|rounds?|quarters?|thirds?|halves|half|layers?|rows?|batch(?:es)?|parts?|portions?|servings?|guests?|people|persons?|hands?|ingredients?|mixtures?|plates?|bowls?|dish(?:es)?|pots?|pans?|tins?|trays?|sheets?|racks?|burners?|notch(?:es)?|ramekins?|mou?lds?|nozzles?|skewers?|forks?|spoons?)$/i;
/** The sentence goes on, so the number has no unit. */
const NO_UNIT =
  /^(?:remaining|other|another|last|at|by|to|or|and|of|for|then|the|each|in|on|with|if|until|till|before|after|while|when|as|is|are|so|but|from|over|under|out|off|back|aside|together|again|once|twice|[ap]m|o|x)$/i;
/** Where “one” may well stand for something named before, as in “one goes in the oven”. */
const CLAUSE =
  /(?:^|[.,;:!?(]|\b(?:and|with|plus|then|when|while|if|as|but))\s*$/i;

/**
 * Whether a word that names no known unit still counts food, such as sachets, so that its number is
 * an amount. Everything does that is not known to count something else. A word too much is better
 * than a wrong amount without one.
 */
function countsFood(
  before: string,
  count: string,
  unit: string,
  next: string,
): boolean {
  if (/^(?:more|extra|(?!jelly$)[a-z]+ly)$/i.test(unit))
    return countsFood(before, count, next, "");
  const counts = (word: string) =>
    !!word && !OTHER_THING.test(word) && !NO_UNIT.test(word);
  // “2 sheets gelatine” and “2 spoons of sugar”, but not “2 spoons to toss it”.
  if (/^(?:sheets?|spoons?)$/i.test(unit) && !PLACE.test(before))
    return counts(next) || /^of$/i.test(next);
  // “2 large bowls” are bowls.
  if (!counts(unit) || (!/s$/i.test(unit) && OTHER_THING.test(next)))
    return false;
  if (PLACE.test(before)) return false;
  // “Until half cooked” counts nothing.
  if (/^half\s+(?!an?\b)/i.test(count)) return counts(next);
  if (/^one\b/i.test(count) && CLAUSE.test(before))
    return counts(next) || /^of$/i.test(next);
  return true;
}

/**
 * Amounts that the server did not find, because it does not know their unit, as in “2 glugs oil”.
 * The size of a pot, a tin or a piece is none, and neither is the heat of the oven.
 */
function unread(text: string): Array<[from: number, to: number]> {
  const numbers = numbersIn(text);
  /** The word that starts here. */
  const wordAt = (at: number) =>
    /^\s*([a-z]+)/i.exec(text.slice(at))?.[1] ?? "";
  const inFigures = numbers.flatMap((number, i) => {
    const { start, end, unit, unitEnd } = number;
    /** Without the full stop of its sentence. */
    const word = unit.replace(/\W+$/, "");
    const known = !!unitNamed(unit) || isMeasure(unit);
    const next = wordAt(unitEnd);
    const first = numbers[i - 1];
    const from =
      first && JOINS.test(text.slice(first.end, start)) ? first.start : start;
    if (
      !(
        known ||
        countsFood(
          text.slice(0, from),
          number.text,
          word,
          // Not the first word of the next sentence.
          word === unit ? next : "",
        )
      ) ||
      text.slice(end, unitEnd - unit.length).includes("-") ||
      VESSEL.test(text.slice(unitEnd)) ||
      /(?:^|[^a-z])[x×]\s*$/i.test(text.slice(0, start)) ||
      (known && unitNamed(next) && !isMeasure(next))
    )
      return [];
    return PIECE.test(word) && INTO.test(text.slice(0, from))
      ? []
      : [
          [from, known ? unitEnd : unitEnd - unit.length + word.length] as [
            number,
            number,
          ],
        ];
  });
  const inWords = [...text.matchAll(IN_WORDS)].flatMap((match) => {
    const [all, unit] = match;
    const to = match.index + all.length;
    const named = /^an?\s/i.test(all)
      ? isMeasure(unit) || SOME.test(unit)
      : unitNamed(unit) ||
        countsFood(text.slice(0, match.index), all, unit, wordAt(to));
    return !named ||
      /^one\s+can$/i.test(all) ||
      (PIECE.test(unit) && INTO.test(text.slice(0, match.index))) ||
      VESSEL.test(text.slice(to))
      ? []
      : [[match.index, to] as [number, number]];
  });
  return [...inFigures, ...inWords].sort((a, b) => a[0] - b[0]);
}

/** Words between the amounts that the server found. At another size what it missed is marked. */
function between(text: string, ownSize: boolean): StepPart[] {
  const parts: StepPart[] = [];
  let at = 0;
  for (const [from, to] of ownSize ? [] : unread(text)) {
    if (from > at) parts.push({ text: text.slice(at, from) });
    parts.push({ text: text.slice(from, to), kind: "unscaled" });
    at = to;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

/**
 * A step for the servings on screen, in the recipe's own words. `keeps` says of which ingredients
 * the amounts stay as written, because the cook's plan does something else with them.
 */
export function stepWords(
  step: Line,
  details: StepDetails | undefined,
  scale: string,
  keeps: (ingredientId: string) => boolean = () => false,
): StepPart[] {
  const ownSize = sameScale(scale, "1");
  const parts: StepPart[] = [];
  let at = 0;
  const places = [
    ...(details?.written_amounts ?? []).map((each) => ({
      ...each,
      time: null,
    })),
    ...(details?.times ?? []).map(({ start, end, ...time }) => ({
      ...{ start, end, time },
      ...{ as_written: true as const, amount: null, ingredient_id: null },
    })),
  ].sort((a, b) => a.start - b.start);
  for (const { start, end, time, ...each } of places) {
    if (start < at) continue;
    parts.push(...between(sliceCodePoints(step.text, at, start), ownSize));
    const text = sliceCodePoints(step.text, start, end);
    at = end;
    if (time) parts.push({ text, kind: "time", time });
    else if (ownSize) parts.push({ text: withSigns(text), kind: "amount" });
    else if (each.as_written || keeps(each.ingredient_id))
      parts.push({ text, kind: "unscaled" });
    else
      parts.push({
        // “About” stands before the amount and stays there.
        text: amountWords({ ...each.amount, approximate: false }),
        kind: "amount",
      });
  }
  return [...parts, ...between(sliceCodePoints(step.text, at), ownSize)];
}
