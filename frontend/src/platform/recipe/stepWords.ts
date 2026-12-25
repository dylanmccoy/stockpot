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
/** What a cook does with food, so “stir in 2 sachets” is an amount although “in 2 batches” is none. */
const ADDS = new RegExp(
  "\\b(?:add|beat|blend|combine|crumble|dissolve|empty|fold|knead|melt|mix|pour|put|rub|sprinkle|stir|take|throw|tip|toss|use|whisk)" +
    "(?:\\s+(?:in|together))?\\s+" +
    "(?:(?:about|around|roughly|another|up\\s+to|the|other|remaining|rest\\s+of\\s+the|a)\\s+)*$",
  "i",
);
/** What goes on with another food, as in “flour and one sachet yeast”. */
const ALSO = /(?:\b(?:and|with|plus)|,)\s+$/i;
/** Before a number that counts no food, as in “in 2 batches” and “step 3”. */
const PLACE =
  /\b(?:in|into|on|onto|over|at|to|for|by|from|between|every|serves?|makes?|steps?|mark|gas|no|number|nr|part|page|level|speed|setting|heat|method|option|day|the|these|those|both|first|last|next|all)\.?\s+(?:about\s+)?$/i;
/** What is counted but is no food: a size, a time, a heat, a tool or a part of the dish. */
const OTHER_THING =
  /^(?:°?[cf]|degrees?|fan|mm|cms?|centi?met(?:er|re)s?|met(?:er|re)s?|inch(?:es)?|times?|secs?|seconds?|mins?|minutes?|hrs?|hours?|days?|nights?|weeks?|months?|steps?|sides?|corners?|edges?|ends?|folds?|turns?|cuts?|slits?|holes?|wells?|circles?|rounds?|quarters?|thirds?|halves|half|layers?|rows?|batch(?:es)?|parts?|portions?|servings?|guests?|people|persons?|hands?|ingredients?|mixtures?|plates?|bowls?|dish(?:es)?|pots?|pans?|tins?|trays?|sheets?|racks?|burners?|ramekins?|mou?lds?|skewers?|forks?|spoons?)$/i;
/** The sentence goes on, so the number has no unit. */
const NO_UNIT =
  /^(?:remaining|other|last|at|by|to|or|and|of|for|then|the|each|in|on|with|if|until|till|before|after|while|when|as|is|are|so|but|from|over|under|out|off|back|aside|together|again|once|twice|x)$/i;
const PLURAL = /[^s]s$|^(?:leaves|loaves)$/i;
/** One or less, which takes a word in the singular. */
const SINGLE = /^(?:1|0?[.,]\d+)$|\/\d+$|[¼½¾⅓⅔⅛⅜⅝⅞]$/;

/**
 * Whether a word that names no known unit still counts food, such as sachets, so that its number is
 * an amount. Too much said about a number is better than a wrong amount without a word.
 */
function countsFood(
  before: string,
  count: string,
  unit: string,
  next: string,
): boolean {
  if (/^(?:more|extra)$/i.test(unit))
    return countsFood(before, count, next, "");
  if (!unit || OTHER_THING.test(unit) || NO_UNIT.test(unit)) return false;
  // In “2 large nests” the word after it counts.
  const plural = PLURAL.test(unit) || PLURAL.test(next);
  if (!PLURAL.test(unit) && OTHER_THING.test(next)) return false;
  if (ADDS.test(before)) return true;
  if (PLACE.test(before)) return false;
  // “One goes in the oven” counts nothing.
  if (/^(?:one|half)\b/i.test(count))
    return ALSO.test(before) && !!next && !NO_UNIT.test(next);
  return SINGLE.test(count) || plural;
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
      (unitNamed(next) && !isMeasure(next))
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
