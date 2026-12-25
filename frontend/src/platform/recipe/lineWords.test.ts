import { expect, test } from "vitest";
import type { Line } from "../api";
import { amountWords } from "./amountWords";
import type { Amount } from "../IngredientReview";
import { lineWords, type PlannedAmount } from "./lineWords";

type Reading = NonNullable<Line["interpretation"]>;
const amount = (value: string, unit: string | null = null, more = {}) => ({
  ...{ kind: "measured" as const, value, unit, min: null, max: null },
  ...{ approximate: false, sum: null, ...more },
});
const range = (min: string, max: string, unit: string | null = null) => ({
  ...amount("0", unit),
  ...{ value: null, min, max },
});
/** A line as the server reads it. Each food gives its amount, or a whole choice. */
function line(text: string, foods: object[][], unresolved: string[] = []) {
  return {
    id: "line",
    text,
    interpretation: {
      requirements: foods.map((choices, r) => ({
        id: "r" + r,
        optional: false,
        divided: false,
        choices: choices.map((choice, c) => ({
          id: `r${r}c${c}`,
          food: "food" + c,
          package: null,
          ...choice,
        })),
      })),
      unresolved,
    } as unknown as Reading,
  } satisfies Line;
}
const at = (factor: string, id = "r0"): PlannedAmount => ({
  id,
  scale_factor: factor,
  selection: { substitute: null, substitution_factor: "1" },
});
/** The words with *amounts* and what did not scale in [brackets]. */
const read = (...args: Parameters<typeof lineWords>) => {
  const { parts, added } = lineWords(...args);
  return (
    parts
      .map(({ text, kind }) =>
        kind === "amount"
          ? `*${text}*`
          : kind === "unscaled"
            ? `[${text}]`
            : text,
      )
      .join("") + (added.length ? " + " + added.join(", ") : "")
  );
};

const CUMIN = line("1 1/2 tsp ground cumin", [
  [{ amount: amount("3/2", "tsp") }],
]);
const EGGS = line("2-3 eggs", [[{ amount: range("2", "3") }]]);
const MILK = line("1 cup plus 2 tbsp milk", [
  [
    {
      amount: {
        ...amount("0"),
        value: null,
        sum: [amount("1", "cup"), amount("2", "tbsp")],
      },
    },
  ],
]);
const EITHER = line("1 cup milk or 2 cups cream", [
  [
    { amount: amount("1", "cup") },
    { amount: amount("2", "cup", { source_unit: "cups" }) },
  ],
]);

test.each([
  [CUMIN, "*1⅛ tsp* ground cumin"],
  [EGGS, "*1½–2¼* eggs"],
  [MILK, "*¾ cup* plus *1½ tbsp* milk"],
  [EITHER, "*¾ cup* milk or *1½ cups* cream"],
])("at three quarters of the servings, $text", (each, words) => {
  expect(read(each, [at("3/4")], "3/4")).toBe(words);
});

test("at the recipe's own size every word stays, with fractions as signs", () => {
  expect(read(CUMIN, [at("1")], "1")).toBe("*1½ tsp* ground cumin");
  expect(read(EGGS, [at("1")], "1")).toBe("*2-3* eggs");
  expect(read(EITHER, [at("1")], "1")).toBe("*1 cup* milk or *2 cups* cream");
  // Before any plan is known, too.
  expect(read(EITHER, null, "1")).toBe("*1 cup* milk or *2 cups* cream");
  expect(read(line("a handful of parsley", []), null, "1")).toBe(
    "a handful of parsley",
  );
});

test("fixed amounts stay and carry no word about it", () => {
  const butter = line("100 g butter", [[{ amount: amount("100", "g") }]]);
  expect(read(butter, [at("1")], "2")).toBe("*100 g* butter");
  expect(read(butter, [at("2")], "2")).toBe("*200 g* butter");
  // A part of it is fixed.
  expect(read(butter, [at("17/10")], "2")).toBe("*170 g* butter");
});

test("what did not scale says so", () => {
  const broth = line(
    "1 lb chicken breast, plus 2 cups chicken broth",
    [[{ amount: amount("1", "lb") }]],
    ["plus 2 cups chicken broth"],
  );
  expect(read(broth, [at("2")], "2")).toBe(
    "*2 lb* chicken breast, [plus 2 cups chicken broth]",
  );
  const again = line("1 cup milk (240 ml)", [[{ amount: amount("1", "cup") }]]);
  expect(read(again, [at("2")], "2")).toBe("*2 cups* milk [(240 ml)]");
  // Nobody read this one, so the plan does not have it.
  const glugs = { id: "line", text: "2 glugs milk", interpretation: null };
  expect(read(glugs, [], "2")).toBe("[2 glugs milk]");
  expect(read(glugs, [], "1")).toBe("2 glugs milk");
  const thighs = { ...glugs, text: "4 chicken thighs (about 6 oz each)" };
  expect(read(thighs, [], "1/2")).toBe("[4 chicken thighs (about 6 oz each)]");
  expect(read({ ...glugs, text: "Some parsley" }, [], "2")).toBe(
    "Some parsley",
  );
  expect(read({ ...glugs, text: "A handful of parsley" }, [], "2")).toBe(
    "[A handful of parsley]",
  );
});

test("a remark with an amount in words says that it did not scale", () => {
  const chicken = (remark: string) =>
    read(
      line(
        `1 lb chicken breast, ${remark}`,
        [[{ amount: amount("1", "lb") }]],
        [remark],
      ),
      [at("2")],
      "2",
    );
  for (const remark of [
    "plus a cup of chicken broth",
    "plus one tablespoon oil",
    "plus half a cup of broth",
    "and the juice of two lemons",
  ])
    expect(chicken(remark)).toBe(`*2 lb* chicken breast, [${remark}]`);
  for (const remark of ["cut in half", "at a slow boil", "(1-inch thick)"])
    expect(chicken(remark)).toBe(`*2 lb* chicken breast, ${remark}`);
});

test("a size, a package and “to taste” say nothing", () => {
  const can = { amount: amount("1", "can"), package: amount("14", "oz") };
  expect(read(line("1 (14 oz) can beans", [[can]]), [at("3")], "3")).toBe(
    "*3* (14 oz) can beans",
  );
  expect(
    read(
      line("1 10-ounce bag spinach", [
        [{ ...can, package: amount("10", "oz"), amount: amount("1", "bag") }],
      ]),
      [at("3")],
      "3",
    ),
  ).toBe("*3* 10-ounce bag spinach");
  const taste = { amount: { ...amount("0"), value: null, kind: "to_taste" } };
  expect(read(line("salt, to taste", [[taste]]), [at("3")], "3")).toBe(
    "salt, to taste",
  );
  const tins = line("2 x 400g tins tomatoes", [
    [{ food: "x 400g tins tomatoes", amount: amount("2") }],
  ]);
  expect(read(tins, [at("2")], "2")).toBe("*4* x 400g tins tomatoes");
  const onion = line("1 onion, cut into 1 inch pieces", [
    [{ amount: amount("1"), preparation: ["cut into 1 inch pieces"] }],
  ]);
  expect(read(onion, [at("2")], "2")).toBe("*2* onion, cut into 1 inch pieces");
  const lean = line("2 lb 80/20 ground beef", [
    [{ amount: amount("2", "lb") }],
  ]);
  expect(read(lean, [at("1/2")], "1/2")).toBe("*1 lb* 80/20 ground beef");
  const each = {
    amount: amount("2"),
    per_item: amount("200", "g"),
  };
  expect(read(line("2 steaks, 200 g each", [[each]]), [at("2")], "2")).toBe(
    "*4* steaks, 200 g each",
  );
});

test("the size of a crust is no amount", () => {
  // The server reads each of these as that many pieces.
  const sized = (text: string, value: string) =>
    read(line(text, [[{ amount: amount(value) }]]), [at("2")], "2");
  expect(sized("9-inch pie crust", "9")).toBe("[9-inch pie crust]");
  expect(sized("8 inch flour tortillas", "8")).toBe("[8 inch flour tortillas]");
  expect(sized("1/2-inch piece ginger", "1/2")).toBe("[1/2-inch piece ginger]");
  expect(sized('9" pie crust', "9")).toBe('[9" pie crust]');
  expect(sized("2 9-inch pie crusts", "2")).toBe("*4* 9-inch pie crusts");
});

test("a length never scales", () => {
  const cut = (text: string, length: string, unit: string | null = null) =>
    read(
      line(text, [[{ amount: amount("1", unit) }]], [length]),
      [at("2")],
      "2",
    );
  expect(cut("1-inch piece ginger", "1-inch", "piece")).toBe(
    "1-inch piece ginger + 2 pieces",
  );
  expect(cut("1 inch piece of ginger", "1 inch", "piece")).toBe(
    "1 inch piece of ginger + 2 pieces",
  );
  expect(cut("1-in. piece ginger", "1-in.", "piece")).toBe(
    "1-in. piece ginger + 2 pieces",
  );
  expect(cut("9-inch pie crust", "9-inch")).toBe("9-inch pie crust + 2");
  const clams = line("12 in-shell clams", [[{ amount: amount("12") }]]);
  expect(read(clams, [at("2")], "2")).toBe("*24* in-shell clams");
  // Nothing is added at the recipe's own size.
  const own = line(
    "1-inch piece ginger",
    [[{ amount: amount("1", "piece") }]],
    ["1-inch"],
  );
  expect(read(own, [at("1")], "1")).toBe("1-inch piece ginger");
});

test("every amount of a line scales once", () => {
  const sum = line("100 g butter, plus 200 g butter", [
    [
      {
        amount: {
          ...amount("0"),
          value: null,
          sum: [amount("100", "g"), amount("200", "g")],
        },
      },
    ],
  ]);
  expect(read(sum, [at("2")], "2")).toBe("*200 g* butter, plus *400 g* butter");
  const two = line("1 lb chicken breast, plus 2 cups chicken broth", [
    [{ amount: amount("1", "lb") }],
    [{ amount: amount("2", "cup", { source_unit: "cups" }) }],
  ]);
  expect(read(two, [at("2"), at("2", "r1")], "2")).toBe(
    "*2 lb* chicken breast, plus *4 cups* chicken broth",
  );
});

test("two foods with the same number both scale, or the words stay", () => {
  const both = (text: string, one: Amount, other: Amount, left?: string[]) =>
    read(
      line(text, [[{ amount: one }], [{ amount: other }]], left),
      [at("2"), at("2", "r1")],
      "2",
    );
  const piece = amount("1", "piece");
  expect(
    both(
      "1-inch piece ginger and 1 clove garlic",
      piece,
      amount("1", "clove"),
      ["1-inch"],
    ),
  ).toMatch(/^1-inch piece ginger and 1 clove garlic \+ 2 pieces.* 2 cloves/);
  expect(
    both("1-inch piece ginger and 1 piece turmeric", piece, piece, ["1-inch"]),
  ).toMatch(/^1-inch piece ginger and 1 piece turmeric \+ 2 pieces/);
  expect(
    both(
      "1 lb chicken breast, plus a handful of parsley",
      amount("1", "lb"),
      amount("1", "handful"),
    ),
  ).toMatch(/^1 lb chicken breast, plus a handful of parsley \+ 2 lb.* 2 hand/);
  expect(
    both(
      "1 cup flour, plus a cup of sugar",
      amount("1", "cup"),
      amount("1", "cup"),
    ),
  ).toMatch(/^1 cup flour, plus a cup of sugar \+ 2 cups.* 2 cups/);
  // One number for both is still one number.
  expect(
    both(
      "1/2 tsp each salt and pepper",
      amount("1/2", "tsp"),
      amount("1/2", "tsp"),
    ),
  ).toBe("*1 tsp* each salt and pepper");
  const twice = line("1 cup sugar, plus a cup of sugar", [
    [
      {
        amount: {
          ...amount("0"),
          value: null,
          sum: [amount("1", "cup"), amount("1", "cup")],
        },
      },
    ],
  ]);
  expect(read(twice, [at("2")], "2")).toBe(
    "1 cup sugar, plus a cup of sugar + 2 cups + 2 cups",
  );
});

test.each([
  ["9x13-inch pie crust", "9"],
  ["9 × 13 inch pie crust", "9"],
  ["9-by-13-inch pie crust", "9"],
  ["9- to 10-inch pie crust", "9"],
  ["5-centimeter piece ginger", "5"],
])("a saved reading that counts the size of %s", (text, value) => {
  expect(read(line(text, [[{ amount: amount(value) }]]), [at("2")], "2")).toBe(
    `[${text}]`,
  );
});

test.each([
  ["3 x 12-inch flour tortillas", "3 x 12-inch"],
  ["4 1/2-inch thick moonroot chops", "4 1/2-inch thick"],
])("a number in %s that may be how many is not scaled", (text, length) => {
  const none = { amount: { ...amount("0"), kind: "unspecified", value: null } };
  expect(read(line(text, [[none]], [length]), [at("2")], "2")).toBe(
    text.replace(length, `[${length}]`),
  );
});

test("a number in the name of a food is no amount", () => {
  const milk = line("1 cup half and half or moon milk", [
    [
      { food: "half and half", amount: amount("1", "cup") },
      { food: "moon milk", amount: amount("1", "cup") },
    ],
  ]);
  expect(read(milk, [at("2")], "2")).toBe(
    "*2 cups* half and half or moon milk",
  );
});

test.each([
  ["2 c flour", amount("2", "cup", { source_unit: "c" }), "*4 c* flour"],
  ["2 doz eggs", amount("2", "dozen", { source_unit: "doz" }), "*4 doz* eggs"],
  ["1 leaf basil", amount("1", "leaf"), "*2 leaves* basil"],
  ["1 loaf bread", amount("1", "loaf"), "*2 loaves* bread"],
  [
    "2 rosemary sprigs",
    amount("2", "sprig", { source_unit: "sprigs" }),
    "*4* rosemary sprigs",
  ],
  ["Dash of hot sauce", amount("1", "dash"), "Dash of hot sauce + 2 dashes"],
])("%s at twice the size", (text, each, shown) => {
  expect(read(line(text, [[{ amount: each }]]), [at("2")], "2")).toBe(shown);
});

test.each([
  ["1 cup (8 fl oz) water", "*2 cups* [(8 fl oz)] water"],
  ["1 cup (8 fluid ounces) water", "*2 cups* [(8 fluid ounces)] water"],
  ["1 cup cream (2.4 dl)", "*2 cups* cream [(2.4 dl)]"],
  ["1 cup sugar/200g", "*2 cups* sugar/[200g]"],
  [
    "1 cup milk mixed with 1 tbsp vinegar",
    "*2 cups* milk mixed with [1 tbsp] vinegar",
  ],
  [
    "1 cup stock dissolved in 1 cup water",
    "*2 cups* stock dissolved in [1 cup] water",
  ],
])("a second amount that nobody read: %s", (text, words) => {
  // The server takes the rest of the line for a part of the food.
  const food = text.replace(/^1 cup (\(.*?\) )?/, "");
  const one = line(text, [[{ food, amount: amount("1", "cup") }]]);
  expect(read(one, [at("2")], "2")).toBe(words);
});

test("the same amount in other units scales with it", () => {
  const flour = line("1 1/2 cups (180 g) flour", [
    [
      {
        amount: amount("3/2", "cup", { source_unit: "cups" }),
        equivalents: [{ amount: amount("180", "g") }],
      },
    ],
  ]);
  expect(read(flour, [at("1/2")], "1/2")).toBe("*¾ cup* (*90 g*) flour");
});

test("one amount for two foods", () => {
  const each = line("1/2 tsp each salt and pepper", [
    [{ amount: amount("1/2", "tsp") }],
    [{ amount: amount("1/2", "tsp") }],
  ]);
  expect(read(each, [at("3/4"), at("3/4", "r1")], "3/4")).toBe(
    "*⅜ tsp* each salt and pepper",
  );
  // Only the salt is held at its amount, so one number cannot say both.
  expect(read(each, [at("1"), at("3/4", "r1")], "3/4")).toBe(
    "1/2 tsp each salt and pepper + ½ tsp food0, ⅜ tsp food0",
  );
});

test("an amount that is not in the words", () => {
  const dozen = line("one dozen eggs", [[{ amount: amount("1", "dozen") }]]);
  expect(read(dozen, [at("3/4")], "3/4")).toBe("one dozen eggs + ¾ dozen");
  expect(read(dozen, [at("1")], "1")).toBe("one dozen eggs");
});

test("a substitute's own multiplier is not the line's", () => {
  const butter = line("100 g butter", [[{ amount: amount("100", "g") }]]);
  const planned = {
    ...at("3"),
    selection: { substitute: "margarine", substitution_factor: "3/2" },
  };
  expect(read(butter, [planned], "2")).toBe("*200 g* butter");
});

test("a line that only its total measures", () => {
  const flour = { id: "line", text: "125 g flour", interpretation: null };
  const total = { quantity: "125", unit: "g", scaled: "250" };
  expect(read(flour, [], "2", total)).toBe("*250 g* flour");
});

test.each([
  [amount("3/2", "cup"), "1½ cups"],
  [amount("1", "cup"), "1 cup"],
  [amount("1/2", "cup", { source_unit: "cups" }), "½ cup"],
  [amount("2", "tbsp", { source_unit: "tablespoons" }), "2 tablespoons"],
  [amount("1", "tbsp", { source_unit: "tablespoons" }), "1 tablespoon"],
  [amount("1000/3", "g"), "333 g"],
  [amount("7/2", "g"), "3.5 g"],
  [amount("3/8", "lb"), "⅜ lb"],
  [amount("2", "clove"), "2 cloves"],
  [amount("4", "pinch"), "4 pinches"],
  [amount("2", "leaf"), "2 leaves"],
  [amount("2", "rasher"), "2 rashers"],
  [amount("3", "unit"), "3"],
  [amount("37/96", "cup"), "0.385 cup"],
  [amount("2", "cup", { approximate: true }), "about 2 cups"],
  [range("1", "3/2", "cup"), "1–1½ cups"],
  [
    {
      ...amount("0"),
      value: null,
      sum: [amount("1", "cup"), amount("2", "tbsp")],
    },
    "1 cup + 2 tbsp",
  ],
])("an amount in words: $value $unit", (each, words) => {
  expect(amountWords(each as never)).toBe(words);
});
