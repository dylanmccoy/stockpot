import { exact, FRACTION_GLYPHS, mixed, plus, type Exact } from "./exact";

const GLYPH = `[${Object.keys(FRACTION_GLYPHS).join("")}]`;
// Not the second half of “80/20”. After a word, as in “1 cup/240 ml”, it is an amount.
const FREE = `(?<![\\w.,]|[\\d${GLYPH.slice(1)}\\s*/)`;
const NUMBER = new RegExp(
  `${FREE}(?:(\\d+)(?:\\s+|\\s*(?=${GLYPH})))?(\\d+/[1-9]\\d*|${GLYPH})(?![\\w/])` +
    `|${FREE}(\\d{1,3}(?:,\\d{3})+|\\d+(?:\\.\\d+)?)(?![\\d/]|[.,]\\d)`,
  "g",
);
/** What stands between the two ends of a range. */
export const JOINS = /^\s*(?:[-–—]|to|or)\s*$/i;
export type Found = {
  start: number;
  /** After the number, before its unit. */
  end: number;
  text: string;
  value: Exact;
  /** The word that follows, or “fl oz”, and where it ends. */
  unit: string;
  unitEnd: number;
};
/** Every number written in figures. “80/20” is one too, so compare it before using it. */
export function numbersIn(text: string): Found[] {
  return [...text.matchAll(NUMBER)].map((match) => {
    const [all, whole, part, plain] = match;
    const end = match.index + all.length;
    const [, gap = "", unit = ""] =
      /^(\s*-?\s*)(fl(?:uid)?\b\.?\s*(?:oz|ounces?)\b\.?|[a-z]+\b\.?)/i.exec(
        text.slice(end),
      ) ?? [];
    return {
      start: match.index,
      end,
      text: all,
      value: plain
        ? exact(plain.replace(/,/g, ""))
        : plus(exact(whole ?? "0"), exact(FRACTION_GLYPHS[part] ?? part)),
      unit,
      unitEnd: end + (unit ? gap.length + unit.length : 0),
    };
  });
}

/** The words with each written fraction as a cook reads it, such as “1½” for “1 1/2”. */
export function withSigns(text: string): string {
  let shown = text;
  for (const { start, end, text: written, value } of numbersIn(text).reverse())
    if (written.includes("/"))
      shown = shown.slice(0, start) + mixed(value) + shown.slice(end);
  return shown;
}
