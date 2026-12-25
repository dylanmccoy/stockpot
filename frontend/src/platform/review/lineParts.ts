import type { Line } from "../api";
import { isMeasure, unitNamed } from "../recipe/amountWords";
import { lineWords, type Part } from "../recipe/lineWords";
import { JOINS, numbersIn, withSigns } from "../recipe/numbers";

/** “80/20” is no amount, and as one it would read “4”. */
const RATIO = /^(\d+)\/(\d+)$/;

/**
 * An ingredient as the recipe page shows it. The server reads a line only when the recipe is saved,
 * so until then the amount is the number, or the two ends of a range, that the line starts with.
 */
export function lineParts(line: Line): Part[] {
  if (line.interpretation?.requirements.length)
    return lineWords(line, null, "1").parts;
  const { text } = line;
  const [first, second] = numbersIn(text);
  if (!first || !/^\s*(?:about\s+)?$/i.test(text.slice(0, first.start)))
    return [{ text }];
  const [, above, below] = RATIO.exec(first.text) ?? [];
  if (above && +above >= +below) return [{ text }];
  const range = second && JOINS.test(text.slice(first.end, second.start));
  const { end, unit, unitEnd } = range ? second : first;
  const to = unitNamed(unit) || isMeasure(unit) ? unitEnd : end;
  // Not “2% milk” or “9-inch pie crust”.
  if (!/^(?:[\s(,]|$)/.test(text.slice(to))) return [{ text }];
  return [
    { text: withSigns(text.slice(0, to)), kind: "amount" },
    { text: text.slice(to) },
  ];
}
