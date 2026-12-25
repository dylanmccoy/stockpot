import type { Amount } from "../IngredientReview";
import { readable } from "../readableAmount";
import { exact, isNone, mixed, written, type Exact } from "./exact";

// Each word for a unit, with the one the server saves. The second is the plural, where it has one.
const WORDS: Array<[unit: string, ...words: string[]]> = [
  ["tsp", "teaspoon", "teaspoons"],
  ["tbsp", "tablespoon", "tablespoons"],
  ["cup", "cup", "cups"],
  ["pint", "pint", "pints"],
  ["quart", "quart", "quarts"],
  ["gallon", "gallon", "gallons"],
  ["g", "gram", "grams"],
  ["kg", "kilogram", "kilograms"],
  ["mg", "milligram", "milligrams"],
  ["ml", "milliliter", "milliliters"],
  ["ml", "millilitre", "millilitres"],
  ["l", "liter", "liters"],
  ["l", "litre", "litres"],
  ["oz", "ounce", "ounces"],
  ["lb", "pound", "pounds"],
];
// On an ingredient line only. In a step such a word may be a tool, as in “2 sheets of baking paper”.
const ON_LINES = [
  ...["branch", "carton", "container", "dessertspoon", "ear", "envelope"],
  ...["leaf", "loaf", "pod", "punnet", "rasher", "rib", "sachet", "scoop"],
  ...["sheet", "stem", "strip", "tub"],
];
const COUNTED: Array<[one: string, many: string]> = [
  ...["clove", "can", "slice", "block", "bag", "bulb", "handful"],
  ...["head", "jar", "knob", "package", "sprig", "stalk", "stick"],
  ...["wineglass", "box", "bunch", "pinch", "dash", "splash"],
  ...["bottle", "packet", "piece", "drop", "glug", "dollop", "tin"],
  ...ON_LINES,
].map((one) => [
  one,
  /f$/.test(one)
    ? one.slice(0, -1) + "ves"
    : one + (/(s|x|ch|sh)$/.test(one) ? "es" : "s"),
]);
const SHORT: Record<string, string> = {
  ...{ tsp: "tsp", tsps: "tsp", tbsp: "tbsp", tbsps: "tbsp", tbs: "tbsp" },
  ...{ g: "g", kg: "kg", mg: "mg", ml: "ml", l: "l" },
  ...{ oz: "oz", lb: "lb", lbs: "lb", dozen: "dozen" },
};
const MEASURES = new Map([
  ...Object.entries(SHORT),
  ...WORDS.flatMap(([unit, ...words]) =>
    words.map((word) => [word, unit] as const),
  ),
]);
const PAIRS = [
  ...WORDS.map(([, one, many]) => [one, many] as const),
  ...COUNTED,
];
const UNITS = new Map([
  ...MEASURES,
  ...COUNTED.flatMap(([one, many]) => [
    [one, one] as const,
    [many, one] as const,
  ]),
]);

const plain = (word: string) => word.toLowerCase().replace(/\.$/, "");
/** What the server calls the unit that a word names, or null when it names none. */
export const unitNamed = (word: string) => UNITS.get(plain(word)) ?? null;
/** Whether a word is a unit wherever it stands, also in a step. */
export const isStepUnit = (word: string) =>
  isMeasure(word) ||
  (!!unitNamed(word) && !ON_LINES.includes(unitNamed(word)!));
/** More words for a weight or a volume that the server does not count in. */
const OTHER_MEASURE =
  /^(?:fl(?:uid)?\.?\s*(?:oz|ounces?)|dl|cl|deci\w+|centilit\w+|pts?|qts?|gals?|kilos?|cc)$/;
/** A weight or a volume, which is an amount wherever it stands. */
export const isMeasure = (word: string) =>
  MEASURES.has(plain(word)) || OTHER_MEASURE.test(plain(word));

/** “cup” or “cups”, for this many. A word that is no unit stays. */
export function unitFor(word: string, count: Exact): string {
  const pair = PAIRS.find((each) => each.includes(plain(word)));
  return pair ? pair[count[0] <= count[1] ? 0 : 1] : word;
}

const METRIC = new Set(["g", "kg", "mg", "ml", "l"]);
export const inMetric = (unit: string | null | undefined) =>
  METRIC.has(unitNamed(unit ?? "") ?? "");

/** One number as a cook reads it. Nobody measures 100/3 g or 37/96 cup, so those are rounded. */
export const numberWords = (value: Exact, unit: string | null | undefined) =>
  inMetric(unit) || value[1] > 16n
    ? readable(written(value), "g")
    : mixed(value);

/** An amount in words, such as “about 1½ cups”. Empty for one without a number. */
export function amountWords(amount: Amount): string {
  if (amount.sum?.length) return amount.sum.map(amountWords).join(" + ");
  const ends = [
    amount.value ?? amount.min,
    amount.value ? null : amount.max,
  ].flatMap((end) => (isNone(end) ? [] : [exact(end)]));
  if (!ends.length) return "";
  const unit = amount.source_unit ?? amount.unit;
  return [
    amount.approximate && "about",
    ends.map((end) => numberWords(end, amount.unit)).join("–"),
    unit && unit !== "unit" && unitFor(unit, ends[ends.length - 1]),
  ]
    .filter(Boolean)
    .join(" ");
}
