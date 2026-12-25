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
    "500 g +1 more",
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

const none = {
  value: "0",
  unit: "g",
  state: "cooked",
  basis: "",
  estimated: false,
};
test.each<[string, Parameters<typeof changedWords>]>([
  ["Beans is Out now.", ["Beans", none, []]],
  [
    "Beans is Out now.",
    ["Beans", none, [balance("0", { state: "dry", level: 0 })]],
  ],
  ["Beans: none left cooked.", ["Beans", none, [balance("500")]]],
  [
    "Beans: none left cooked.",
    ["Beans", none, [balance("0", { state: "dry", stale: 1 })]],
  ],
  [
    "Beans: none left in g.",
    ["Beans", { ...none, state: "" }, [balance("2", { unit: "unit" })]],
  ],
  [
    "Beans: none left (400 g can).",
    ["Beans", { ...none, state: "", basis: "400 g can" }, [balance("500")]],
  ],
  [
    "Beans is About 200 g cooked now.",
    ["Beans", { ...none, value: "200", estimated: true }, [balance("500")]],
  ],
  ["Beans is back to Out.", ["Beans", none, [], { undo: true }]],
  [
    "Beans is back to none left cooked.",
    ["Beans", none, [balance("500")], { undo: true }],
  ],
  [
    "Beans needs a count again.",
    ["Beans", { ...none, needs_count: true }, [], { undo: true }],
  ],
  [
    "Beans needs a count again, cooked.",
    ["Beans", { ...none, needs_count: true }, [balance("5")], { undo: true }],
  ],
  [
    "The change to Beans was taken back.",
    ["Beans", none, [], { undo: true, first: true }],
  ],
])("a message says “%s”", (words, change) => {
  expect(changedWords(...change)).toBe(words);
});
