import { exact, type Exact } from "../recipe/exact";

type Factors = Record<string, string>;
const MASS: Factors = {
  ...{ g: "1", kg: "1000", mg: "1/1000" },
  ...{ oz: "28.349523125", lb: "453.59237" },
};
const VOLUME: Factors = { ml: "1", l: "1000" };
const COUNT: Factors = { unit: "1", dozen: "12" };
const US: Factors = {
  ...{ cup: "236.5882365", tbsp: "14.78676478125", tsp: "4.92892159375" },
  ...{ "fl oz": "29.5735295625", pint: "473.176473", quart: "946.352946" },
  gallon: "3785.411784",
};
const METRIC: Factors = { cup: "250", tbsp: "15", tsp: "5" };
const UK: Factors = {
  ...{ cup: "284.130625", tbsp: "14.20653125", tsp: "28.4130625/6" },
  ...{ "fl oz": "28.4130625", pint: "568.26125", quart: "1136.5225" },
  gallon: "4546.09",
};
const REGIONS = new Map<string, Factors>([
  ["us", US],
  ["metric", METRIC],
  ["uk", UK],
  ["imperial", UK],
]);
/** What stock counts by its own name, because nobody knows how much is in one. */
const PACKAGES = [
  ...["clove", "bulb", "can", "jar", "bunch"],
  ...["bag", "bottle", "box", "package"],
];
const NAMES: Array<[unit: string, ...words: string[]]> = [
  ["g", "gram", "grams", "gr", "gm", "gms"],
  ["kg", "kilogram", "kilograms"],
  ["mg", "milligram", "milligrams"],
  ["ml", "milliliter", "milliliters", "millilitre", "millilitres"],
  ["l", "liter", "liters", "litre", "litres"],
  ["oz", "ounce", "ounces"],
  ["lb", "pound", "pounds", "lbs"],
  ["cup", "cups", "c"],
  ["tbsp", "tablespoon", "tablespoons", "tbs", "tb", "tbsps"],
  ["tsp", "teaspoon", "teaspoons", "tsps"],
  ["fl oz", "fluid ounce", "fluid ounces"],
  ["pint", "pints", "pt", "pts"],
  ["quart", "quarts", "qt", "qts"],
  ["gallon", "gallons", "gal", "gals"],
  ["unit", "units", "piece", "pieces"],
  ["dozen", "dozens", "doz"],
];
const UNITS = new Map(
  NAMES.flatMap(([unit, ...words]) => words.map((word) => [word, unit])),
);
/** The usual word for a unit, such as “cup” for “c”. Any other word stays. */
export const unitSpelled = (word: string) => UNITS.get(word) ?? word;

/**
 * What stock counts one of a typed unit as, or null for one that it refuses, such as a cup of no
 * region. It has to read what `stock.canonical` of the server reads. A test compares both.
 */
export function stockUnit(
  typed: string,
): { value: Exact; unit: string } | null {
  const words = typed
    .toLowerCase()
    .trim()
    .replace(/\.+$/, "")
    .trim()
    .split(/\s+/);
  const region = words.length > 1 ? REGIONS.get(words[0]) : undefined;
  const word = words.slice(region ? 1 : 0).join(" ");
  const name = unitSpelled(word);
  for (const [unit, factors] of [
    ["g", MASS],
    ["ml", VOLUME],
    ["ml", region ?? {}],
    ["unit", COUNT],
  ] as const)
    if (Object.keys(factors).includes(name))
      return { value: exact(factors[name]), unit };
  const named =
    !region &&
    PACKAGES.find(
      (each) =>
        [each, each + "s"].includes(word) ||
        (["box", "bunch"].includes(each) && word === each + "es"),
    );
  return named ? { value: exact("1"), unit: named } : null;
}
