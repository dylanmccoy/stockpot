import { describe, expect, test } from "vitest";
import {
  aislesOf,
  headingOf,
  linesOf,
  openText,
  plural,
  titleOf,
  type Item,
  type ShownItem,
} from "./lines";
import { reasonsOf } from "./recipeWords";
import { item } from "./shopping.fixture";

const of = (name: string, ...amounts: Array<[string, string?]>) =>
  titleOf(
    amounts.map(([amount, unit]) => item(name, { amount, unit: unit ?? null })),
  );
const pack = (name: string, packages: number, size: string, unit: string) =>
  item(name, { packages, package_size: size, unit });

describe("the title of a line", () => {
  test("says how much of what", () => {
    expect(of("Lemon", ["3", "unit"])).toBe("3 lemons");
    expect(of("Lemon", ["1", "unit"])).toBe("1 lemon");
    expect(of("Lemon", ["1/2", "unit"])).toBe("½ lemon");
    expect(of("Egg", ["1", "dozen"])).toBe("1 dozen eggs");
    expect(of("Wheat flour", ["800", "g"])).toBe("800 g wheat flour");
    expect(titleOf([pack("Canned diced tomatoes", 2, "14", "oz")])).toBe(
      "2 × 14 oz canned diced tomatoes",
    );
    expect(titleOf([pack("Egg", 2, "6", "unit")])).toBe("2 × 6 eggs");
    expect(titleOf([pack("Melon", 2, "1", "unit")])).toBe("2 × 1 melon");
    expect(of("Garlic", ["2", "clove"])).toBe("2 cloves garlic");
  });

  test("says about for an estimate, alone and in a sum", () => {
    const flour = (amount: string, more = {}) =>
      item("Flour", { amount, unit: "g", ...more });
    const guess = flour("150", { estimated: true });
    expect(titleOf([guess])).toBe("about 150 g flour");
    expect(headingOf([guess])).toBe("About 150 g flour");
    expect(titleOf([guess, flour("300")])).toBe("about 450 g flour");
    const cooked = flour("50", { state: "cooked" });
    expect(titleOf([guess, cooked])).toBe("about 150 g flour + 50 g cooked");
    const [line] = linesOf([
      { ...guess, ticked: false },
      { ...flour("300", { id: "b" }), ticked: true },
    ]);
    expect(openText(line)).toBe("about 150 g not ticked yet");
  });

  test("adds up what can be added, exactly", () => {
    expect(of("Wheat flour", ["500", "g"], ["1", "kg"])).toBe(
      "1.5 kg wheat flour",
    );
    expect(of("Beef", ["8", "oz"], ["1", "lb"])).toBe("1.5 lb beef");
    expect(of("Beef", ["1", "lb"], ["200", "g"])).toBe("654 g beef");
    expect(of("Beef", ["1/3", "g"], ["2/3", "g"])).toBe("1 g beef");
    expect(
      titleOf([
        { ...pack("Flour", 2, "500", "g"), amount: "800" },
        item("Flour", { amount: "300", unit: "g" }),
      ]),
    ).toBe("1.3 kg flour");
  });

  test("puts what cannot be added side by side", () => {
    expect(of("Egg", ["2", "unit"], ["1", "dozen"])).toBe("2 eggs + 1 dozen");
    expect(of("Milk", ["2", "cup"], ["1", "cup"], ["200", "ml"])).toBe(
      "3 cups milk + 200 ml",
    );
    expect(of("Yogurt", ["2", "tubs"], ["200", "g"])).toBe(
      "2 tubs yogurt + 200 g",
    );
    expect(
      titleOf([
        item("Rice", { amount: "500", unit: "g", state: "dry" }),
        item("Rice", { amount: "200", unit: "g", state: "cooked" }),
      ]),
    ).toBe("500 g dry rice + 200 g cooked");
    expect(
      titleOf([item("Salt", { amount: "5", unit: "g" }), item("Salt")]),
    ).toBe("5 g salt + some");
    expect(headingOf([item("Salt"), item("Salt")])).toBe("Salt");
    expect(titleOf([item("Salt")])).toBe("salt");
  });

  test("keeps the words of a thing without a food", () => {
    expect(titleOf([item("candles for Friday", { of: null })])).toBe(
      "candles for Friday",
    );
    expect(
      titleOf([item("candles", { of: null, amount: "2", unit: "box" })]),
    ).toBe("candles, 2 boxes");
  });

  test("the recipe's words and one amount", () => {
    const from = (name: string, amount: string, unit: string, more = {}) =>
      titleOf([
        item(name, {
          ...{ of: null, added_from: "recipe", amount, unit },
          ...more,
        }),
      ]);
    expect(from("225 g potatoes", "1350", "g")).toBe(
      "1350 g for the recipe's “225 g potatoes”",
    );
    expect(from("225 g potatoes", "225", "g")).toBe("225 g potatoes");
    expect(from("1 1/2 cups lentils", "3/2", "cup")).toBe("1 1/2 cups lentils");
    expect(from("Two big potatoes", "2", "unit")).toBe("Two big potatoes");
    // Words that could mean another amount never stand alone.
    expect(from("225 g or 8 oz potatoes", "225", "g")).toBe(
      "225 g for the recipe's “225 g or 8 oz potatoes”",
    );
    expect(from("2 cans of soup", "2", "unit")).toBe(
      "2 for the recipe's “2 cans of soup”",
    );
    // An amount in words is one too.
    expect(from("half a celeriac", "3", "unit")).toBe(
      "3 for the recipe's “half a celeriac”",
    );
    expect(from("half a celeriac", "1/2", "unit")).toBe("half a celeriac");
    expect(from("a dozen quail eggs", "6", "dozen")).toBe(
      "6 dozen for the recipe's “a dozen quail eggs”",
    );
    expect(from("a dozen quail eggs", "1", "dozen")).toBe("a dozen quail eggs");
    expect(from("a celeriac", "6", "unit")).toBe(
      "6 for the recipe's “a celeriac”",
    );
    expect(from("a celeriac", "1", "unit")).toBe("a celeriac");
    expect(from("juice of half a pomelo", "3", "unit")).toBe(
      "3 for the recipe's “juice of half a pomelo”",
    );
    // Without a recipe the words are what somebody typed.
    expect(from("225 g potatoes", "500", "g", { added_from: "typed" })).toBe(
      "500 g for “225 g potatoes”",
    );
  });

  test("has a plural for the usual names", () => {
    expect(
      ["tomato", "cherry", "radish", "eggs", "head of lettuce", "leaf"].map(
        plural,
      ),
    ).toEqual([
      ...["tomatoes", "cherries", "radishes", "eggs", "heads of lettuce"],
      "leaves",
    ]);
  });
});

describe("why a line is there", () => {
  const recipe = (title: string, id = title) => ({
    recipe: { id, title, revision_id: "r" },
    added_from: "recipe" as const,
  });
  const salad = recipe("Greek salad");
  const why = (...items: Item[]) => reasonsOf(items, "alice");

  test("names each recipe once, with what is in doubt", () => {
    const salt = (more: Partial<ShownItem>) =>
      item("Salt", { ...salad, ...more });
    expect(why(salt({}))).toEqual(["Greek salad"]);
    expect(why(salt({ optional: true, amount: "5", unit: "g" }))).toEqual([
      "Greek salad (optional)",
    ]);
    expect(why(salt({ optional: true }))).toEqual([
      "Greek salad (optional, or you have only a little)",
    ]);
    expect(why(salt({ uncertain: true }))).toEqual([
      "Greek salad (check if you have it)",
    ]);
    expect(why(salt({ uncertain: true, food: null }))).toEqual([
      "Greek salad (check how much you need)",
    ]);
    expect(why(salt({ recipe: null }))).toEqual(["From a recipe that is gone"]);
    expect(
      why(salt({ optional: true }), item("Salt", recipe("Soup")), salt({})),
    ).toEqual(["Greek salad", "Soup"]);
  });

  test("says who typed it, and the words that the title lacks", () => {
    const lemons = { of: "food:lemon", amount: "2", unit: "unit" };
    const typed = (name: string, more: Partial<ShownItem> = {}) => ({
      ...item("Lemon", { ...lemons, ...more }),
      name,
    });
    expect(why(typed("2 lemons"))).toEqual(["Added by you"]);
    expect(why(typed("two lemons", { added_by: "bob" }))).toEqual([
      "Added by bob",
    ]);
    expect(why(typed("2-3 lemons, organic", { added_by: "bob" }))).toEqual([
      "“2-3 lemons, organic” · Added by bob",
    ]);
    expect(why(typed("½ lemon", { amount: "1/2" }))).toEqual(["Added by you"]);
    expect(
      (["ran_out", "buy_soon", "usual", "buy_too"] as const).flatMap(
        (added_from) => why(item("Milk", { added_from })),
      ),
    ).toEqual([
      ...["Ran out", "To buy soon", "You usually buy this"],
      "To cook more recipes",
    ]);
  });
});

test("one line for each food, in the order of the shop and of time", () => {
  const at = (name: string, id: string, category = name) => ({
    food: { id, name, category: { id: category, name: category } },
  });
  const items = [
    item("candles", { of: null }),
    item("Milk", at("Milk", "milk", "category:dairy")),
    item("Lemon", at("Lemon", "lemon", "category:produce")),
    item("Dog food", at("Dog food", "dog", "Pets")),
    item("Kelp", { of: "kelp" }),
    item("Apple", at("Apple", "apple", "category:produce")),
    item("candles", { of: null }),
    item("Lemon", at("Lemon", "lemon", "category:produce")),
    item("Foil", at("Foil", "foil", "Kitchen")),
  ];
  const aisles = aislesOf(linesOf(items));
  expect(
    aisles.map(({ name, lines }) => [
      name,
      ...lines.map((line) => line.items.map((each) => each.name).join("+")),
    ]),
  ).toEqual([
    ["category:produce", "Lemon+Lemon", "Apple"],
    ["category:dairy", "Milk"],
    ["Kitchen", "Foil"],
    ["Pets", "Dog food"],
    ["Other things", "candles", "Kelp", "candles"],
  ]);
});

test("the sections stand in the order of the ticket", () => {
  const order = [
    ...["produce", "protein", "dairy", "pantry", "baking", "oils", "sauces"],
    "herbs",
  ].map((name) => "category:" + name);
  const items = [...order].reverse().map((id) =>
    item(id, {
      food: { id, name: id, category: { id, name: id } },
    }),
  );
  expect(aislesOf(linesOf(items)).map(({ name }) => name)).toEqual(order);
});

test("a partly ticked line says what is open", () => {
  const [line] = linesOf([
    item("Egg", { amount: "2", unit: "unit", ticked: true }),
    item("Egg", { amount: "1", unit: "dozen" }),
  ]);
  expect(openText(line)).toBe("1 dozen not ticked yet");
});

test("what is not ticked yet says a cut in words", () => {
  const cups = { amount: "250", unit: "ml", state: "chop before measuring" };
  const [line] = linesOf([
    item("Onion", { ...cups, ticked: true }),
    item("Onion", cups),
  ]);
  expect(openText(line)).toBe("250 ml chopped not ticked yet");
});

test("a name that has the cut says it once", () => {
  const some = item("Canned diced tomatoes", {
    ...{ amount: "250", unit: "ml", state: "dice before measuring" },
  });
  expect(titleOf([some])).toBe("250 ml canned diced tomatoes");
  expect(titleOf([{ ...some, state: "drained" }])).toBe(
    "250 ml drained canned diced tomatoes",
  );
});
