import type { Line, StepDetails } from "../api";
import { sliceCodePoints } from "../codePoints";
import { amountWords } from "./amountWords";
import type { Part } from "./lineWords";
import { withSigns } from "./numbers";
import { sameScale } from "./servings";

/** A time that a step writes. A timer for “25–30 minutes” counts the least. */
export type StepTime = { min_seconds: number; max_seconds: number };
export type StepPart = Part | { text: string; kind: "time"; time: StepTime };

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
    if (start > at) parts.push({ text: sliceCodePoints(step.text, at, start) });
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
  const rest = sliceCodePoints(step.text, at);
  if (rest) parts.push({ text: rest });
  return parts;
}
