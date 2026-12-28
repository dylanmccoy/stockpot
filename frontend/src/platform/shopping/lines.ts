import type { Reply } from "../api";
import { stateWords } from "../foodState";
import { isMeasure, unitFor, unitNamed } from "../recipe/amountWords";
import {
  exact,
  mixed,
  over,
  plus,
  same,
  times,
  written,
  type Exact,
} from "../recipe/exact";
import { listed } from "../recipe/shoppingWords";
import { plainName } from "../recipes/words";
import { readable } from "../readableAmount";
import { stockUnit } from "./stockUnit";

/** One row of the server's list. */
export type Item = Reply<"ListedItem">;
/** An item as the page shows it, with what still waits for an answer. */
export type ShownItem = Item & {
  ticked: boolean;
  /** The last press on it got no answer yet. */
  unsaved?: boolean;
};
/** One line of the recipe that an item is for. */
export type RecipeLine = Reply<"RecipeLine">;
/** What the screen shows as one thing to buy: the items of one food, or one item without a food. */
export type Line = {
  /** Of its food, or of its item. */
  id: string;
  food: Item["food"];
  /** The oldest first. */
  items: ShownItem[];
};
export type Aisle = { id: string; name: string; lines: Line[] };

const ONE: Exact = [1n, 1n];
const isMore = ([over, under]: Exact) => over > under;

// Amounts that add up. The first unit of each family is the largest that a sum is shown in.
const GRAMS = { kg: "1000", g: "1", mg: "1/1000" };
const OUNCES = { lb: "45359237/100000", oz: "45359237/1600000" };
const LITERS = { l: "1000", ml: "1" };
const FAMILIES: Array<Record<string, string>> = [GRAMS, OUNCES, LITERS];
const SAME_KIND = [[GRAMS, OUNCES], [LITERS]];

type Part = {
  value: Exact;
  unit: string;
  state: string;
  basis: string;
  /** What one package holds, where the unit is the recipe's package. */
  size?: string;
  /** The app worked it out from an estimate, such as what a cup typically weighs. */
  estimated: boolean;
};
/** Items whose amounts add up, and what they come to. */
type Sum = { part: Part; of: Item[] };

const unitOf = (unit: string | null) =>
  unitNamed(unit ?? "") ?? (unit ?? "unit").trim().toLowerCase();
const spaced = (...words: Array<string | false>) =>
  words.filter(Boolean).join(" ");
const kindOf = (unit: string) =>
  SAME_KIND.findIndex((families) => families.some((each) => unit in each));
/** How much of the base unit one of these is. */
const factor = (unit: string) =>
  exact(FAMILIES.find((each) => unit in each)![unit]);

/** How much of an item is wanted. What its packages hold comes first, as when it is put in stock. */
export function wanted(
  item: Pick<Item, "amount" | "unit" | "package_size" | "packages">,
): { value: Exact; unit: string } | null {
  const { amount, package_size: size, packages, unit } = item;
  if (size && packages)
    return {
      value: times(exact(size), exact(String(packages))),
      unit: unitOf(unit),
    };
  return amount ? { value: exact(amount), unit: unitOf(unit) } : null;
}

/** What its recipe says of an item. A reply from before U27 says nothing. */
export const linesFrom = (item: Item): RecipeLine[] => item.recipe_lines ?? [];

/** Units that a cook buys or measures in as the recipe says. The others already are what a scale shows. */
const AS_WRITTEN = new Set([
  ...["cup", "tbsp", "tsp", "fl oz", "pint", "quart", "gallon", "lb", "oz"],
]);
type Measure = NonNullable<RecipeLine["measure"]>;

/** The one package or unit in which the recipes ask for all of these, if there is one. */
function measureOf(items: Item[]): Measure | null {
  const measures = items.filter(wanted).flatMap((item) => {
    const lines = linesFrom(item);
    return lines.length ? lines.map(({ measure }) => measure) : [null];
  });
  const [first] = measures;
  if (!first || !(first.size || AS_WRITTEN.has(first.unit))) return null;
  const alike = measures.every(
    (each) =>
      each &&
      unitOf(each.unit) === unitOf(first.unit) &&
      each.size === first.size &&
      each.size_unit === first.size_unit &&
      each.one === first.one,
  );
  return alike ? first : null;
}

/** The parts of one that a cup or a scale has. */
const PARTS = ["1/8", "1/4", "1/3", "3/8", "1/2", "5/8", "2/3", "3/4", "7/8"];
const CLOSE: Exact = [1n, 100n];
const isMoreThan = (a: Exact, b: Exact) => a[0] * b[1] > b[0] * a[1];
/** A sum with an estimate in it is one. */
const isEstimated = (parts: Part[]) => parts.some((part) => part.estimated);
/** The number of units that this is, within a hundredth of one: stock says 425 g for a can of 425.24 g. */
function asCounted(value: Exact, whole: boolean): Exact | null {
  const full = value[0] / value[1];
  const numbers: Exact[] = [
    ...(full ? [[full, 1n] as const] : []),
    [full + 1n, 1n],
    ...(whole ? [] : PARTS.map((part) => plus([full, 1n], exact(part)))),
  ];
  const near = (number: Exact) =>
    !isMoreThan(value, plus(number, CLOSE)) &&
    !isMoreThan(number, plus(value, CLOSE));
  return numbers.find(near) ?? null;
}

/** These amounts in the units of the recipe, or null where that is no number a cook can buy or measure. */
function asWritten(
  parts: Part[],
  { one, unit, size, size_unit }: Measure,
): Part | null {
  const value = asCounted(
    over(parts.map((part) => part.value).reduce(plus), exact(one)),
    !!size,
  );
  if (!value) return null;
  const holds = size && amountText(exact(size), unitOf(size_unit));
  return {
    ...{ ...parts[0], value, unit: unitOf(unit) },
    estimated: isEstimated(parts),
    ...(holds && { size: holds }),
  };
}

/** The sums that cannot be added to each other, in the order of the items, and the items without an amount. */
function sumsOf(items: Item[]): { sums: Sum[]; some: Item[] } {
  const groups: Array<{ parts: Part[]; of: Item[] }> = [];
  const some: Item[] = [];
  for (const item of items) {
    const found = wanted(item);
    if (!found) {
      some.push(item);
      continue;
    }
    const { state, basis } = item;
    const part = { ...found, state, basis, estimated: !!item.estimated };
    const kind = kindOf(part.unit);
    const group = groups.find(
      ({ parts: [first] }) =>
        first.state === part.state &&
        first.basis === part.basis &&
        (first.unit === part.unit ||
          (kind >= 0 && kindOf(first.unit) === kind)),
    );
    if (group) {
      group.parts.push(part);
      group.of.push(item);
    } else groups.push({ parts: [part], of: [item] });
  }
  const measure = measureOf(items);
  const written = groups.map(
    ({ parts }) => measure && asWritten(parts, measure),
  );
  // One that is no whole can leaves all of them in grams.
  const fits = written.every((part) => part !== null);
  const sums = groups.map(({ parts, of }, i) => ({
    part: (fits && written[i]) || together(parts),
    of,
  }));
  return { sums, some };
}

/** One amount for parts that add up, in the largest of their units, or in metric ones if they mix. */
function together(parts: Part[]): Part {
  const first = { ...parts[0], estimated: isEstimated(parts) };
  const alike = parts.every(({ unit }) => unit === first.unit);
  const family = alike
    ? FAMILIES.find((each) => first.unit in each)
    : (FAMILIES.find((each) => parts.every(({ unit }) => unit in each)) ??
      GRAMS);
  if (!family)
    return { ...first, value: parts.map(({ value }) => value).reduce(plus) };
  const base = parts
    .map(({ value, unit }) => times(value, factor(unit)))
    .reduce(plus);
  const into = (unit: string): Part => {
    const [over, under] = factor(unit);
    return { ...first, unit, value: times(base, [under, over]) };
  };
  const [large, small] = Object.keys(family);
  // What was said stays, but nobody says 1500 g.
  if (alike && (family === OUNCES || first.unit !== small))
    return into(first.unit);
  const { value } = into(large);
  return into(
    family === OUNCES || isMore(value) || same(value, ONE) ? large : small,
  );
}

/** “lemons” for “lemon”. A name that is no plain English word may read a little odd, and never wrong. */
export function plural(name: string): string {
  const of = name.indexOf(" of ");
  if (of > 0) return plural(name.slice(0, of)) + name.slice(of);
  if (!/[a-z]$/i.test(name) || /s$/i.test(name)) return name;
  if (/(?:ch|sh|x|z)$/i.test(name) || /(?:tomat|potat|mang)o$/i.test(name))
    return name + "es";
  if (/[^aeiou]y$/i.test(name)) return name.slice(0, -1) + "ies";
  if (/(?:lea|loa|hal)f$/i.test(name)) return name.slice(0, -1) + "ves";
  return name + "s";
}

const METRIC = new Set(["kg", "g", "mg", "l", "ml"]);
/** A number as a cook reads it: “1½” cups, and “1.5” lb as a scale shows it. */
function numberOf(value: Exact, unit: string) {
  const scale = METRIC.has(unit) || (unit in OUNCES && isMore(value));
  return scale || value[1] > 16n ? readable(written(value), "g") : mixed(value);
}

const TWO: Exact = [2n, 1n];
/** The word for this many of a unit. A word that nobody knows, such as “tub”, gets its plural too. */
function unitWord(unit: string, value: Exact) {
  const known = isMeasure(unit) || unitFor(unit, ONE) !== unitFor(unit, TWO);
  if (known || !isMore(value) || !/^[a-z]{3,}$/.test(unit))
    return unitFor(unit, value);
  return plural(unit);
}

/** “2 cups”, “1.5 kg”, or “2” for what is only counted. */
export function amountText(value: Exact, unit: string) {
  const number = numberOf(value, unit);
  return unit === "unit" ? number : number + " " + unitWord(unit, value);
}

/** An amount that is no more than an estimate says so. */
const roughly = (words: string, estimated?: boolean) =>
  estimated ? "about " + words : words;

/** The same for a part of a line, such as “2 cans (15 oz)” or “about 1 cup”. */
const partText = ({ value, unit, size, estimated }: Part) =>
  roughly(amountText(value, unit) + (size ? ` (${size})` : ""), estimated);

/** How much an item wants, such as “2 × 500 g” or “about 250 g”. Empty when nobody said. */
export function itemAmount(item: Item) {
  const { package_size: size, packages, unit, estimated } = item;
  if (size && packages)
    return `${packages} × ${amountText(exact(size), unitOf(unit))}`;
  return item.amount
    ? roughly(amountText(exact(item.amount), unitOf(unit)), estimated)
    : "";
}

export const capital = (words: string) =>
  words.charAt(0).toLocaleUpperCase() + words.slice(1);

/** What an item is about, for the middle of a sentence. */
export const nameOf = (food: Item["food"], { name }: Pick<Item, "name">) =>
  food ? plainName(food.name) : name;

/** The same for a whole line, such as “eggs” for one that counts them. */
export function lineName({ food, items }: Pick<Line, "food" | "items">) {
  const name = nameOf(food, items[0]);
  const counted = items.some((item) =>
    ["unit", "dozen"].includes(wanted(item)?.unit ?? ""),
  );
  return food && counted ? plural(name) : name;
}

/**
 * A thing without a food, by the words it came with, and how much of it. Those words can say an
 * amount too, and at another scale a different one. Then only the one to buy stands on its own.
 */
export function ownWords(
  { name, added_from }: Pick<Item, "name" | "added_from">,
  amount: string,
) {
  const words = wordsIn(inFigures(name));
  if (!amount || saysOnly(words, wordsIn(amount))) return name;
  if (!words.some(isNumber)) return `${name}, ${amount}`;
  return `${amount} for ${added_from === "recipe" ? "the recipe's " : ""}“${name}”`;
}

/** The server reads “half a celeriac” and “a dozen eggs” as amounts too. */
export const inFigures = (name: string) =>
  name.replace(/^(half(?:\s+an?)?|an?)\s+/i, (word) =>
    /^h/i.test(word) ? "1/2 " : "1 ",
  );
export const isNumber = (word: string) => /^(?:\d|halves$|dozens?$)/.test(word);
/** Whether the words begin with this amount and say no other. “2 cans of soup” does not say 2. */
function saysOnly(words: string[], amount: string[]) {
  const rest = words.slice(amount.length);
  return (
    amount.every((word, i) => words[i] === word) &&
    !rest.some(isNumber) &&
    (amount.length > 1 || !rest[0] || !unitNamed(rest[0]))
  );
}

/** Whether the name says the state already, as in “2 cups canned diced tomatoes”. */
const twice = (state: string, name: string) =>
  name.toLowerCase().split(" ").includes(state.toLowerCase());

/** The name after its amount. “1 can (400 g)” says “canned” already. */
const nameAfter = ({ unit, size }: Part, name: string) =>
  size && ["can", "tin"].includes(unit) ? name.replace(/^canned /i, "") : name;

/** The amounts of a title, each in words with the items that it is for. The first one has the name. */
export function titlesOf(items: Item[]): Array<{ words: string; of: Item[] }> {
  const [first] = items;
  const { food } = first;
  if (!food) return [{ words: ownWords(first, itemAmount(first)), of: items }];
  const name = plainName(food.name);
  const packed = items.length === 1 && !!first.packages;
  const { sums, some } = sumsOf(items);
  if (!sums.length) {
    const alike = items.every((item) => item.state === first.state);
    return [
      { words: spaced(alike && stateWords(first.state), name), of: items },
    ];
  }
  const titles = sums.map(({ part, of }, i) => {
    const { value, unit, state } = part;
    const amount = packed ? itemAmount(first) : partText(part);
    const said = stateWords(state);
    if (i) return { words: spaced(amount, said), of };
    const counted = unit === "unit" || unit === "dozen";
    // Of packages, what one of them holds.
    const each = packed ? exact(first.package_size!) : value;
    const many = counted && (unit === "dozen" || isMore(each));
    const words = spaced(
      amount,
      !twice(said, name) && said,
      nameAfter(part, many ? plural(name) : name),
    );
    return { words, of };
  });
  return [...titles, ...(some.length ? [{ words: "some", of: some }] : [])];
}

/**
 * What a line asks for, such as “3 lemons” or “500 g dry rice + 200 g cooked”. Without an amount
 * it is a name, which `headingOf` starts with a capital.
 */
export const titleOf = (items: Item[]) =>
  titlesOf(items)
    .map(({ words }) => words)
    .join(" + ");

/** The title where it stands alone. The words of a thing without a food stay as they were typed. */
export const headingOf = (items: Item[]) =>
  items[0].food ? capital(titleOf(items)) : titleOf(items);

/** What of a partly ticked line is not ticked, such as “1 dozen not ticked yet”. */
export function openText(line: Line): string {
  const open = line.items.filter((item) => !item.ticked);
  const { sums, some } = sumsOf(open);
  const words = [
    ...sums.map(({ part }) => spaced(partText(part), stateWords(part.state))),
    some.length > 0 && sums.length > 0 && "some",
  ].filter(Boolean);
  return words.length
    ? words.join(" + ") + " not ticked yet"
    : "Only a part of it is ticked yet";
}

const WORD = /\d+(?:[.,/]\d+)?|\p{L}+/gu;
const SMALL = ["a", "an", "of", "the", "some"];
const NUMBERS =
  "zero one two three four five six seven eight nine ten eleven twelve".split(
    " ",
  );
/** The words to compare: numbers in figures, and one and several alike. */
export function wordsIn(text: string) {
  const plain = text
    .toLowerCase()
    .replace(/[½¼¾⅓⅔⅛]/g, (sign) => " " + sign.normalize("NFKD"))
    .replace(/⁄/g, "/");
  return (plain.match(WORD) ?? [])
    .filter((word) => !SMALL.includes(word))
    .map((word) => {
      const number = NUMBERS.indexOf(word);
      if (number > 0) return String(number);
      const unit = unitNamed(word);
      return unit ?? (word.length > 2 ? plural(word) : word);
    });
}
/** Whether the title says all that was typed, apart from order and small words. */
export function saysAll(title: string, typed: string) {
  const said = new Set(wordsIn(title));
  return wordsIn(typed).every((word) => said.has(word));
}

const OFFERED: Partial<Record<Item["added_from"], string>> = {
  ran_out: "Ran out",
  buy_soon: "To buy soon",
  usual: "You usually buy this",
  buy_too: "To cook more recipes",
};

/** Why an item is there. `me` is who looks, and empty while nobody knows. */
export function reasonOf(item: Item, me: string): string {
  if (item.recipe) {
    const note = item.uncertain
      ? item.food
        ? "check if you have it"
        : "check how much you need"
      : item.optional
        ? item.amount
          ? "optional"
          : "optional, or you have only a little"
        : "";
    return item.recipe.title + (note && ` (${note})`);
  }
  if (item.added_from === "recipe") return "From a recipe that is gone";
  const offered = OFFERED[item.added_from];
  if (offered) return offered;
  const by = "Added by " + (item.added_by === me ? "you" : item.added_by);
  return !item.food || saysAll(titleOf([item]), item.name)
    ? by
    : `“${item.name}” · ${by}`;
}

/** The title of an item among these. One that others have too gets its reason, and then a number. */
export function titleAmong(items: Item[], { id }: Item, me: string) {
  const titled = items.map((item) => ({
    id: item.id,
    title: titleOf([item]),
    reason: reasonOf(item, me),
  }));
  const { title, reason } = titled.find((each) => each.id === id)!;
  const alike = titled.filter((each) => each.title === title);
  if (alike.length < 2) return title;
  const same = alike.filter((each) => each.reason === reason);
  const place = same.findIndex((each) => each.id === id) + 1;
  return `${title} (${reason}${same.length > 1 ? ", " + place : ""})`;
}

/** One line for each food. The server gives the oldest item first. */
export function linesOf(items: ShownItem[]): Line[] {
  const lines = new Map<string, Line>();
  for (const item of items) {
    const id = item.food?.id ?? item.id;
    const line = lines.get(id);
    if (line) line.items.push(item);
    else lines.set(id, { id, food: item.food, items: [item] });
  }
  return [...lines.values()];
}

export const isTicked = (line: Line) => line.items.every((item) => item.ticked);
export const isPartly = (line: Line) =>
  !isTicked(line) && line.items.some((item) => item.ticked);

const ORDER = [
  ...["produce", "protein", "dairy", "pantry", "baking", "oils"],
  ...["sauces", "herbs"],
].map((slug) => "category:" + slug);
export const OTHER = "other";

/** The lines by kind of food, in the order of the page. */
export function aislesOf(lines: Line[]): Aisle[] {
  const aisles = new Map<string, Aisle>();
  for (const line of lines) {
    const { id, name } = line.food?.category ?? {
      id: OTHER,
      name: "Other things",
    };
    const aisle = aisles.get(id);
    if (aisle) aisle.lines.push(line);
    else aisles.set(id, { id, name, lines: [line] });
  }
  const place = ({ id }: Aisle) => {
    const at = ORDER.indexOf(id);
    return at >= 0 ? at : ORDER.length + (id === OTHER ? 1 : 0);
  };
  return [...aisles.values()].sort(
    (a, b) => place(a) - place(b) || a.name.localeCompare(b.name),
  );
}

/** The item with another amount. What its recipe says of units is then no longer about it. */
export function restated<Changed extends Item>(
  item: Item,
  now: Changed,
): Changed {
  const same = HOW_MUCH.every(
    (name) => (now[name] ?? null) === (item[name] ?? null),
  );
  if (same && now.food?.id === item.food?.id) return now;
  return {
    ...now,
    recipe_lines: linesFrom(now).map((line) => ({ ...line, measure: null })),
  };
}
const HOW_MUCH = ["amount", "unit", "package_size", "packages"] as const;

const WANTED = [...HOW_MUCH, "state", "basis"] as const;
/** Whether two states of an item ask to buy the same, so that a tick on one is meant for the other. */
export const sameToBuy = (a: Item, b: Item) =>
  a.name === b.name &&
  a.food?.id === b.food?.id &&
  WANTED.every((name) => a[name] === b[name]);

/** “1 thing”, “3 things”. */
export const things = (count: number) =>
  `${count} thing${count === 1 ? "" : "s"}`;
export { listed };

/** What stock counts it as. Null for no number, and for a unit that stock refuses, such as a cup. */
export function counted(amount: string, unit: string) {
  const one = AMOUNT.test(amount) ? stockUnit(unit) : null;
  return one && { ...one, value: times(exact(amount), one.value) };
}
/** A number or a fraction, as the server takes it. */
export const AMOUNT = /^\d+(?:\.\d+)?(?:\/0*[1-9]\d*)?$/;

/** How many packages of `size` hold at least `value`. */
export function packagesFor(value: Exact, size: Exact) {
  const [over, under] = [value[0] * size[1], value[1] * size[0]];
  return Number((over + under - 1n) / under) || 1;
}
