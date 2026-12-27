import { expect, test } from "vitest";
import {
  byNeed,
  changedWords,
  hasPlenty,
  isListed,
  lookOf,
  modeWords,
  type Balance,
  type StockedFood,
} from "./words";

const balance = (value: string, more: Partial<Balance> = {}): Balance => ({
  household_id: "h",
  food_id: "f",
  unit: "g",
  state: "",
  basis: "",
  value,
  estimated: 0,
  version: 1,
  stale: 0,
  level: 0.4,
  ...more,
});
const presence = (value: string) =>
  balance(value, { unit: "presence", level: null });
const food = (
  name: string,
  mode: StockedFood["mode"],
  ...balances: Balance[]
): StockedFood => ({
  id: name,
  name,
  form: "",
  category_id: null,
  mode,
  origin: "curated",
  balances,
  states: [],
  package_sizes: [],
  recorded: true,
});

test.each([
  ["Out", 0, food("a", "presence", presence("out"))],
  ["A little", 0.25, food("a", "presence", presence("low"))],
  ["Half", 0.5, food("a", "presence", presence("half"))],
  ["Plenty", 0.75, food("a", "presence", presence("available"))],
  ["Full", 1, food("a", "presence", presence("full"))],
  ["Unknown", null, food("a", "presence", presence("unknown"))],
  ["Unknown", null, food("a", "presence")],
  ["Unknown", null, food("a", "presence", { ...presence("full"), stale: 1 })],
  ["500 g", 0.4, food("a", "quantity", balance("500"))],
  ["2", 0.4, food("a", "quantity", balance("2", { unit: "unit" }))],
  ["About 500 g", 0.4, food("a", "quantity", balance("500", { estimated: 1 }))],
  [
    "500 g cooked +1 more",
    0.4,
    food(
      "a",
      "quantity",
      balance("2", { unit: "unit", level: 0.1 }),
      balance("500", { state: "cooked" }),
    ),
  ],
  [
    // What needs a count can be there, and what is used up is not.
    "500 g, 1 needs a count",
    0.4,
    food(
      "a",
      "quantity",
      balance("500"),
      balance("0", { state: "cooked", level: 0 }),
      balance("9", { unit: "ml", stale: 1, level: null }),
    ),
  ],
  [
    "2 can (400 g) ",
    0.4,
    food("a", "quantity", balance("2", { unit: "can", basis: "400 g" })),
  ],
  [
    // Without its weight, nobody knows how much onion this is.
    "473 ml chopped",
    0.4,
    food(
      "a",
      "quantity",
      balance("473", { unit: "ml", state: "chop before measuring" }),
    ),
  ],
  [
    // Nobody knows whether the rest is there.
    "Needs a count",
    null,
    food(
      "a",
      "quantity",
      balance("0", { state: "cooked", level: 0 }),
      balance("500", { state: "dry", stale: 1, level: null }),
    ),
  ],
  [
    "Out",
    0,
    food(
      "a",
      "quantity",
      balance("0", { level: 0 }),
      balance("0", { unit: "unit", level: 0 }),
    ),
  ],
  [
    "Needs a count",
    null,
    food("a", "quantity", balance("500", { stale: 1, level: null })),
  ],
  ["Needs a count", null, food("a", "quantity")],
])("a row says %s", (words, part, shown) => {
  expect(lookOf(shown)).toEqual({ words: words.trim(), part });
});

test("what is listed", () => {
  expect(isListed(food("a", "quantity"))).toBe(true);
  expect(isListed({ ...food("a", "quantity"), recorded: false })).toBe(false);
  expect(isListed(food("a", "untracked"))).toBe(false);
  expect(isListed(food("a", "always"))).toBe(false);
  expect((["always", "untracked", "quantity"] as const).map(modeWords)).toEqual(
    ["Always on hand", "Not tracked", "Not in stock yet"],
  );
});

test("lowest first, then by name", () => {
  const foods = [
    food("Salt", "presence", presence("available")),
    food("Flour", "quantity", balance("5", { level: 0.5 })),
    food("dill", "presence", presence("unknown")),
    food("Bread", "presence", presence("half")),
    food("Rice", "quantity", balance("5", { level: 0.49 })),
    food("Basil", "presence", presence("low")),
    food("Egg", "quantity", balance("5", { level: 0.2 })),
  ];
  const sorted = byNeed(foods);
  expect(sorted.map(({ name }) => name)).toEqual([
    "Egg",
    "Basil",
    "Rice",
    "Bread",
    "Flour",
    "Salt",
    "dill",
  ]);
  expect(sorted.filter(hasPlenty).map(({ name }) => name)).toEqual([
    "Flour",
    "Salt",
  ]);
});

const said = { unit: "g", state: "", basis: "", estimated: false };
test.each([
  ["Full", { ...said, unit: "presence", value: "full" }],
  ["600 g", { ...said, value: "600" }],
  // It names the balance and never says that the food is out.
  ["0 g cooked", { ...said, value: "0", state: "cooked" }],
  [
    "about 2 can (400 g)",
    { ...said, value: "2", unit: "can", basis: "400 g", estimated: true },
  ],
])("a message says that Beans was set to %s", (words, now) => {
  expect(changedWords("Beans", now)).toBe(`Beans was set to ${words}.`);
});
