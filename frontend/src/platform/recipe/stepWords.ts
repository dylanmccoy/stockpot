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
/** What adds the food after it, so “add 2 sachets” is an amount in whatever a sachet is. */
const ADDS = new RegExp(
  "\\b(?:add|dissolve|sprinkle|crumble|empty|melt|(?:beat|blend|fold|mix|pour|put|rub|stir|throw|tip|toss|whisk)\\s+in)\\s+" +
    "(?:(?:about|around|roughly|another|up\\s+to|the|other|remaining|rest\\s+of\\s+the|a)\\s+)*$",
  "i",
);
/** Words after a number that count no food: a size, a time, a heat, a tool, or no unit at all. */
const NO_FOOD =
  /^(?:°?[cf]|degrees?|mm|cms?|centi?met(?:er|re)s?|in|inch(?:es)?|times?|secs?|seconds?|mins?|minutes?|hrs?|hours?|days?|weeks?|steps?|sides?|layers?|rows?|batch(?:es)?|parts?|portions?|servings?|people|plates?|bowls?|pots?|pans?|tins?|trays?|sheets?|racks?|forks?|spoons?|more|remaining|other|last|halves|at|by|to|or|and|of|for|then|the|each|with|if|on|until|x)$/i;

/**
 * Amounts that the server did not find, because it does not know their unit, as in “2 glugs oil”.
 * The size of a pot, a tin or a piece is none, and neither is the heat of the oven.
 */
function unread(text: string): Array<[from: number, to: number]> {
  const numbers = numbersIn(text);
  const added = (from: number, unit: string) =>
    !!unit && !NO_FOOD.test(unit) && ADDS.test(text.slice(0, from));
  const inFigures = numbers.flatMap(({ start, end, unit, unitEnd }, i) => {
    /** Without the full stop of its sentence. */
    const word = unit.replace(/\W+$/, "");
    const known = !!unitNamed(unit) || isMeasure(unit);
    const [, next = ""] = /^\s*([a-z]+)/i.exec(text.slice(unitEnd)) ?? [];
    const first = numbers[i - 1];
    const from =
      first && JOINS.test(text.slice(first.end, start)) ? first.start : start;
    if (
      !(known || added(from, word)) ||
      text.slice(end, unitEnd - unit.length).includes("-") ||
      VESSEL.test(text.slice(unitEnd)) ||
      /[x×]\s*$/i.test(text.slice(0, start)) ||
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
      : unitNamed(unit) || added(match.index, unit);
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
