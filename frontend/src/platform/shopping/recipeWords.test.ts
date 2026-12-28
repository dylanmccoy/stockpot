import { describe, expect, test } from "vitest";
import {
  linesOf,
  openText,
  restated,
  titleOf,
  type RecipeLine,
  type ShownItem,
} from "./lines";
import { allOf, reasonsOf } from "./recipeWords";
import { item } from "./shopping.fixture";

// U27-A11 to A17. What one of each unit is, as the server writes it.
const ONE: Record<string, string> = {
  ...{ g: "1", oz: "45359237/1600000", lb: "45359237/100000" },
  ...{ cup: "473176473/2000000", tbsp: "473176473/32000000", unit: "1" },
};
const scaled = (one: string, by: number) => {
  const [over, under = "1"] = one.split("/");
  return `${BigInt(over) * BigInt(Math.round(by * 1000))}/${BigInt(under) * 1000n}`;
};
type Size = [size: string, unit: string];

/** A line that asks for `amount` of `unit`, each a package of `size` if there is one. */
function line(
  text: string,
  amount: string | null,
  unit: string,
  size?: Size,
  more: Partial<RecipeLine> = {},
): RecipeLine {
  const one = size
    ? scaled(
        ONE[size[1]] ?? "1",
        size[0]
          .split("/")
          .map(Number)
          .reduce((a, b) => a / b),
      )
    : (ONE[unit] ?? "1");
  return {
    ...{ text, recipe: null, beside: [] },
    measure: {
      ...{ amount, unit, one },
      ...{ size: size?.[0] ?? null, size_unit: size?.[1] ?? null },
    },
    ...more,
  };
}
const wordsOnly = (text: string, more: Partial<RecipeLine> = {}) => ({
  ...{ text, recipe: null, beside: [], measure: null },
  ...more,
});

/** What the recipe `title` asks for of a food. The amount is in the unit that the list counts in. */
const from = (
  title: string,
  food: string,
  amount: string | null,
  unit: string | null,
  lines: RecipeLine[],
  more: Partial<ShownItem> = {},
) =>
  item(food, {
    ...{ amount, unit, recipe_lines: lines, added_from: "recipe" },
    recipe: { id: title, title, revision_id: "r" },
    ...more,
  });
const said = (...items: ShownItem[]) => [
  titleOf(items),
  reasonsOf(items, "alice").join(" · "),
];

const CAN = "136077711/320000"; // 15 oz
const TWO_CANS = "136077711/160000";
const beans = line("1 can (15 oz) black beans", "1", "can", ["15", "oz"]);
const chili = (amount: string, more: Partial<ShownItem> = {}) =>
  from("Chili", "Black beans", amount, "g", [beans], more);
const edited = {
  recipe_lines: [{ ...beans, measure: null }],
  amount_edited: true,
};
const HAS = "Chili: the recipe has 1 can (15 oz) black beans";

describe("cans", () => {
  test.each([
    ["as it is", CAN, "1 can (15 oz) black beans", "Chili"],
    ["twice", TWO_CANS, "2 cans (15 oz) black beans", "Chili"],
    // 425 g at home is not quite a can, and nobody buys 1.0006 cans.
    ["425 g at home", "425.486", "1 can (15 oz) black beans", "Chili"],
    ["212 g at home", "638.486", "638 g black beans", HAS],
    ["half", "136077711/640000", "213 g black beans", HAS],
    ["a little too much for whole cans", "430", "430 g black beans", HAS],
    ["next to nothing", "0.243", "0.243 g black beans", HAS],
  ])("%s", (_, amount, title, under) => {
    expect(said(chili(amount))).toEqual([title, under]);
  });

  test("with a second recipe", () => {
    const soup = from("Soup", "Black beans", TWO_CANS, "g", [
      line("2 cans (15 oz) black beans", "2", "can", ["15", "oz"]),
    ]);
    expect(said(chili(CAN), soup)).toEqual([
      "3 cans (15 oz) black beans",
      "Chili · Soup",
    ]);
    const dip = from("Dip", "Black beans", "400", "g", [
      line("1 can (400 g) black beans", "1", "can", ["400", "g"]),
    ]);
    expect(said(chili(CAN), dip)).toEqual([
      "825 g black beans",
      "Chili: 1 can (15 oz) black beans · Dip: 1 can (400 g) black beans",
    ]);
    const tacos = from("Tacos", "Black beans", "2", "can", [
      line("2 cans black beans", "2", "can"),
    ]);
    expect(said(chili(CAN), tacos)).toEqual([
      "425 g black beans + 2 cans",
      "Chili: 1 can (15 oz) black beans · Tacos",
    ]);
    // A tin of the same size is another word for a cook, so it is no can.
    const tin = line("1 tin (15 oz) black beans", "1", "tin", ["15", "oz"]);
    expect(
      titleOf([chili(CAN), from("Stew", "Black beans", CAN, "g", [tin])]),
    ).toBe("850 g black beans");
  });

  test("another amount of the title does not speak for this one", () => {
    const of = (title: string, words: string, amount: string, unit: string) => {
      const [, one, kind, size, holds] =
        /^(\d+) (\w+)(?: \((\d+) (\w+)\))?/.exec(words)!;
      return from(title, "Black beans", amount, unit, [
        line(
          words,
          one,
          kind.replace(/s$/, ""),
          size ? [size, holds] : undefined,
        ),
      ]);
    };
    const tacos = of("Tacos", "2 cans black beans", "2", "can");
    const can = "1 can (400 g) black beans";
    expect(said(of("Chili", can, "400", "g"), tacos)).toEqual([
      "400 g black beans + 2 cans",
      "Chili: 1 can (400 g) black beans · Tacos",
    ]);
    expect(said(of("Chili", can, "800", "g"), tacos)).toEqual([
      "800 g black beans + 2 cans",
      "Chili: the recipe has 1 can (400 g) black beans · Tacos",
    ]);
    expect(said(of("Chili", "400 g black beans", "400", "g"), tacos)).toEqual([
      "400 g black beans + 2 cans",
      "Chili · Tacos",
    ]);
    expect(
      said(
        of("Chili", "1 bag (500 g) black beans", "500", "g"),
        of("Tacos", "1 bag black beans", "1", "bag"),
      ),
    ).toEqual([
      "500 g black beans + 1 bag",
      "Chili: 1 bag (500 g) black beans · Tacos",
    ]);
    // Both lines in one recipe.
    expect(
      said(of("Chili", can, "400", "g"), {
        ...tacos,
        recipe: { id: "Chili", title: "Chili", revision_id: "r" },
      }),
    ).toEqual([
      "400 g black beans + 2 cans",
      "Chili: 1 can (400 g) black beans + 2 cans black beans",
    ]);
  });
  test("a dozen is a number", () => {
    const eggs = (amount: string) =>
      said(
        from("Cake", "Egg", amount, "unit", [
          { ...line("1 dozen eggs", "1", "dozen") },
        ]),
      )[1];
    expect([eggs("12"), eggs("24")]).toEqual(["Cake", "Cake"]);
  });

  test("what somebody changed wins", () => {
    expect(said(chili("900", edited))).toEqual(["900 g black beans", HAS]);
    expect(
      said(
        chili(TWO_CANS, {
          ...edited,
          food: { id: "c", name: "Chickpeas", category: null },
        }),
      ),
    ).toEqual(["850 g chickpeas", HAS]);
    expect(titleOf([chili(CAN), chili("425.243", edited)])).toBe(
      "850 g black beans",
    );
    expect(
      titleOf([
        chili(CAN),
        item("Black beans", { amount: CAN, unit: "g", recipe_lines: [] }),
      ]),
    ).toBe("850 g black beans");
  });

  test("an amount that was typed drops the measure, and another name keeps it", () => {
    const saved = chili(CAN);
    const typed = restated(saved, { ...saved, amount: "850" });
    expect(titleOf([typed])).toBe("850 g black beans");
    expect(titleOf([restated(saved, { ...saved, name: "Beans" })])).toBe(
      "1 can (15 oz) black beans",
    );
    const food = { id: "c", name: "Chickpeas", category: null };
    expect(titleOf([restated(saved, { ...saved, food })])).toBe(
      "425 g chickpeas",
    );
  });

  test("other packages", () => {
    const chickpeas = [
      line("2 cans (14 oz) chickpeas", "2", "can", ["14", "oz"]),
    ];
    const of = (amount: string) =>
      titleOf([from("Chili", "Chickpeas", amount, "g", chickpeas)]);
    expect(of("793.79")).toBe("2 cans (14 oz) chickpeas");
    expect(of("393.79")).toBe("1 can (14 oz) chickpeas");
    expect(of("493.786")).toBe("494 g chickpeas");
    expect(
      titleOf([
        from("Pie", "Butter", "473176473/2000000", "ml", [
          line("1 stick (1/2 cup) butter", "1", "stick", ["1/2", "cup"]),
        ]),
      ]),
    ).toBe("2 sticks (½ cup) butter");
    expect(
      titleOf([
        from(
          "Pasta",
          "Canned diced tomatoes",
          "400",
          "g",
          [line("1 can (400 g) diced tomatoes", "1", "can", ["400", "g"])],
          { state: "diced" },
        ),
      ]),
    ).toBe("1 can (400 g) diced tomatoes");
  });

  test("what is not ticked yet", () => {
    const [both] = linesOf([
      chili(CAN, { ticked: true }),
      from("Soup", "Black beans", CAN, "g", [beans]),
    ]);
    expect(openText(both)).toBe("1 can (15 oz) not ticked yet");
  });
});

const tomatoes = line("400 g chopped tomatoes", "400", "g");
const cups = line("1 1/2 cups all-purpose flour", "3/2", "cup");
const flour = (amount: string, more = {}) =>
  from("Chili", "All-purpose flour", amount, "ml", [cups], more);

describe("words and units", () => {
  test("chopped tomatoes", () => {
    const of = (amount: string) =>
      from("Chili", "Tomato", amount, "g", [tomatoes]);
    expect(said(of("400"))).toEqual([
      "400 g tomato",
      "Chili: 400 g chopped tomatoes",
    ]);
    expect(said(of("800"))).toEqual([
      "800 g tomato",
      "Chili: the recipe has 400 g chopped tomatoes",
    ]);
    expect(titleOf([of("250")])).toBe("250 g tomato");
    const soup = from("Soup", "Tomato", "200", "g", [
      line("200 g chopped tomatoes", "200", "g"),
    ]);
    expect(said(of("400"), soup)).toEqual([
      "600 g tomato",
      "Chili: 400 g chopped tomatoes · Soup: 200 g chopped tomatoes",
    ]);
    const salad = from("Salad", "Tomato", "2", "unit", [
      line("2 tomatoes", "2", "unit"),
    ]);
    expect(said(of("400"), salad)).toEqual([
      "400 g tomato + 2",
      "Chili: 400 g chopped tomatoes · Salad",
    ]);
  });

  test("cups and pounds", () => {
    expect(said(flour("354.8823548", { uncertain: true }))).toEqual([
      "1½ cups all-purpose flour",
      "Chili (check if you have it)",
    ]);
    expect(said(flour("709.764709"))).toEqual([
      "3 cups all-purpose flour",
      "Chili",
    ]);
    expect(said(flour("117.88"))).toEqual(["½ cup all-purpose flour", "Chili"]);
    expect(said(flour("254.8823548"))).toEqual([
      "255 ml all-purpose flour",
      "Chili: the recipe has 1 1/2 cups all-purpose flour",
    ]);
    const soup = from("Soup", "All-purpose flour", "473176473/16000000", "ml", [
      line("2 tbsp all-purpose flour", "2", "tbsp"),
    ]);
    expect(said(flour("1419529419/4000000"), soup)).toEqual([
      "384 ml all-purpose flour",
      "Chili: 1 1/2 cups all-purpose flour · Soup: 2 tbsp all-purpose flour",
    ]);
    const dip = from("Dip", "All-purpose flour", "120", "g", [
      line("120 g all-purpose flour", "120", "g"),
    ]);
    expect(titleOf([flour("354.8823548"), dip])).toBe(
      "355 ml all-purpose flour + 120 g",
    );
    const beef = [line("1 lb ground beef", "1", "lb")];
    const pounds = (amount: string) =>
      titleOf([from("Chili", "Ground beef", amount, "g", beef)]);
    expect([pounds("453.59237"), pounds("680.39")]).toEqual([
      "1 lb ground beef",
      "1.5 lb ground beef",
    ]);
  });

  test("cups that the list counts in grams, by an estimate", () => {
    const text = "1 1/2 cups all-purpose flour";
    const cups = {
      ...wordsOnly(text),
      measure: {
        ...{ amount: "3/2", unit: "cup", one: "125" },
        ...{ size: null, size_unit: null },
      },
    };
    const flour = (title: string, amount: string, estimated?: true) =>
      from(title, "All-purpose flour", amount, "g", [cups], { estimated });
    const guess = flour("Chili", "125", true);
    expect(said(guess)).toEqual(["about 1 cup all-purpose flour", "Chili"]);
    expect(said(flour("Chili", "175/2", true))).toEqual([
      "about 87.5 g all-purpose flour",
      "Chili: the recipe has " + text,
    ]);
    // One estimate makes the sum one, whichever comes first.
    const sure = flour("Dip", "125");
    for (const both of [
      [guess, sure],
      [sure, guess],
    ])
      expect(titleOf(both)).toBe("about 2 cups all-purpose flour");
    const [line] = linesOf([guess, { ...sure, ticked: true }]);
    expect(openText(line)).toBe("about 1 cup not ticked yet");
  });

  test("a cup of another country is another cup", () => {
    const metric = {
      ...cups,
      measure: { ...cups.measure!, amount: "1", one: "250" },
    };
    expect(
      titleOf([
        flour("354.8823548"),
        from("Cake", "All-purpose flour", "250", "ml", [metric]),
      ]),
    ).toBe("605 ml all-purpose flour");
  });

  test("a thing without an amount beside it", () => {
    expect(
      titleOf([
        flour("354.8823548"),
        from("Dip", "All-purpose flour", null, null, [
          wordsOnly("flour for dusting"),
        ]),
      ]),
    ).toBe("1½ cups all-purpose flour + some");
  });

  test("a reply from the version before", () => {
    const { recipe_lines: _, ...old } = flour("354.8823548");
    expect(said(old as ShownItem)).toEqual([
      "355 ml all-purpose flour",
      "Chili",
    ]);
  });
});

describe("words that add nothing", () => {
  const unsure = { uncertain: true };
  const no = { ...unsure, of: null };
  const under = (...items: ShownItem[]) => said(...items)[1];
  const one = (
    food: string,
    text: string,
    amount: string | null,
    unit: string,
    more = {},
  ) => from("Chili", food, amount, unit, [line(text, amount, unit)], more);

  test.each([
    ["Onion", "2 onions, chopped", "2", "unit"],
    ["Onion", "Two onions", "2", "unit"],
    ["Onion", "2 onions, peeled and finely chopped", "2", "unit"],
    ["Onion", "2-3 onions", "3", "unit"],
    ["Butter", "about 100 g of butter, melted", "100", "g"],
    ["Potato", "1 kg potatoes", "1000", "g"],
  ])("%s for “%s”", (food, text, amount, unit) => {
    expect(under(one(food, text, amount, unit))).toBe("Chili");
  });

  test.each([
    ["Milk", "1 unit 2% milk", "1", "unit"],
    ["Onion", "2 large onions, chopped", "2", "unit"],
    ["Tomato", "3 tomatoes on the vine", "3", "unit"],
    ["Butter", "100 g butter, cold", "100", "g"],
    ["Tomato", "2 tomatoes, or 1 can", "2", "unit"],
  ])("but %s for “%s” does", (food, text, amount, unit) => {
    expect(under(one(food, text, amount, unit))).toBe("Chili: " + text);
  });

  test("a number of the title does not stand for another one", () => {
    const milk = from("Chili", "Milk", "473.176473", "ml", [
      line("1 cup 2% milk", "1", "cup"),
    ]);
    expect(said(milk)).toEqual([
      "2 cups milk",
      "Chili: the recipe has 1 cup 2% milk",
    ]);
    const low = { ...milk, food: { ...milk.food!, name: "2% milk" } };
    expect(said(low)).toEqual(["2 cups 2% milk", "Chili"]);
  });

  test("a size however it is written, and only once", () => {
    const can = (text: string, amount: string) =>
      said(
        from("Chili", "Black beans", amount, "g", [
          line(text, "1", "can", ["29/2", "oz"]),
        ]),
      );
    for (const text of [
      "1 (14.5 oz) can black beans",
      "1 (14 1/2-ounce) can black beans",
      "1 can (14½ oz) black beans",
    ])
      expect([can(text, "411.0681"), can(text, "822.1362")]).toEqual([
        ["1 can (14.5 oz) black beans", "Chili"],
        ["2 cans (14.5 oz) black beans", "Chili"],
      ]);
    const carton = "1 carton (1 l) 1% milk";
    expect(
      said(
        from("Chili", "Milk", "1000", "ml", [
          {
            ...wordsOnly(carton),
            measure: {
              ...{ amount: "1", unit: "carton", one: "1000" },
              ...{ size: "1", size_unit: "l" },
            },
          },
        ]),
      ),
    ).toEqual(["1 carton (1 l) milk", "Chili: " + carton]);
  });

  test("a unit however it is spelled", () => {
    const milk = (text: string, unit: string, one: string, amount: string) =>
      said(
        from("Chili", "Milk", amount, "ml", [
          {
            ...wordsOnly(text),
            measure: { ...line(text, "1", unit).measure!, one },
          },
        ]),
      );
    expect(milk("1 c. milk", "cup", "236.5882365", "473.176473")).toEqual([
      "2 cups milk",
      "Chili",
    ]);
    expect(
      milk("1 fluid ounce milk", "fl oz", "29.5735295625", "473.176473"),
    ).toEqual(["16 fl oz milk", "Chili"]);
  });

  test("cans that are drained at home", () => {
    const drained = "1 can (15 oz) black beans, drained and rinsed";
    expect(
      under(chili(CAN, { recipe_lines: [{ ...beans, text: drained }] })),
    ).toBe("Chili");
  });

  test("salt", () => {
    const salt = (...lines: RecipeLine[]) =>
      under(from("Chili", "Salt", null, null, lines, unsure));
    expect(salt(line("1 tsp salt", "1", "tsp"))).toBe(
      "Chili (check if you have it): the recipe has 1 tsp salt",
    );
    expect(salt(wordsOnly("salt to taste"))).toBe(
      "Chili (check if you have it)",
    );
    expect(salt(wordsOnly("salt and pepper", { beside: ["pepper"] }))).toBe(
      "Chili (check if you have it)",
    );
  });

  test("another food, a choice and a substitute", () => {
    const stock = from("Soup", "Chicken broth", "946.352946", "ml", [
      line("4 cups low-sodium chicken stock", "4", "cup"),
    ]);
    expect(said(stock)).toEqual([
      "4 cups chicken broth",
      "Soup: 4 cups low-sodium chicken stock",
    ]);
    const butter = from("Rice", "Butter", "473176473/32000000", "ml", [
      line("1 tbsp butter or 1 tbsp ghee", null, "tbsp"),
    ]);
    expect(said(butter)).toEqual([
      "1 tbsp butter",
      "Rice: the recipe has 1 tbsp butter or 1 tbsp ghee",
    ]);
    const ghee = from(
      "Rice",
      "ghee",
      null,
      null,
      [wordsOnly("1 tbsp butter")],
      no,
    );
    expect(said({ ...ghee, food: null })).toEqual([
      "ghee",
      "Rice (check how much you need): the recipe has 1 tbsp butter",
    ]);
  });

  test("a line that nobody could read, and its food once someone chose it", () => {
    const text = "1 jar (12 oz) roasted red peppers";
    const unread = from("Chili", text, null, null, [wordsOnly(text)], no);
    expect(said(unread)).toEqual([text, "Chili (check how much you need)"]);
    const peppers = { id: "p", name: "Roasted red peppers", category: null };
    expect(
      under({ ...unread, food: peppers, uncertain: false, food_edited: true }),
    ).toBe("Chili: the recipe has " + text);
  });

  test("typed, offered and without a recipe", () => {
    expect(under(item("Lemon", { recipe_lines: [] }))).toBe("Added by you");
    expect(
      under(item("Lemon", { added_from: "recipe", recipe_lines: [] })),
    ).toBe("From a recipe that is gone");
  });
});

describe("several lines and recipes", () => {
  const two = line("2 tomatoes", "2", "unit");
  const ripe = line("2 ripe tomatoes", "2", "unit");
  const salad = (amount: string, ...lines: RecipeLine[]) =>
    from("Salad", "Tomato", amount, "unit", lines);

  test("lines of one recipe", () => {
    expect(said(salad("4", two, ripe))).toEqual([
      "4 tomatoes",
      "Salad: 2 tomatoes + 2 ripe tomatoes",
    ]);
    expect(said(salad("6", two, ripe, two))[1]).toBe(
      "Salad: 2 tomatoes + 2 ripe tomatoes + 1 more",
    );
    expect(said(salad("8", two, ripe))[1]).toBe(
      "Salad: the recipe has 2 tomatoes + 2 ripe tomatoes",
    );
  });

  test("two items of one recipe name a line once", () => {
    const item = () => salad("1", ripe);
    expect(said(item(), item())[1]).toBe(
      "Salad: the recipe has 2 ripe tomatoes",
    );
  });

  test("a linked recipe", () => {
    const sauce = { ...tomatoes, recipe: "Tomato sauce" };
    const lasagne = (amount: string, ...lines: RecipeLine[]) =>
      said(from("Lasagne", "Tomato", amount, "g", lines))[1];
    expect(lasagne("200", sauce)).toBe(
      "Lasagne: “Tomato sauce” has 400 g chopped tomatoes",
    );
    expect(lasagne("400", sauce)).toBe("Lasagne: 400 g chopped tomatoes");
    expect(lasagne("300", line("100 g tomatoes", "100", "g"), sauce)).toBe(
      "Lasagne: the recipe has 100 g tomatoes + “Tomato sauce” has 400 g chopped tomatoes",
    );
  });

  test("three recipes", () => {
    const one = (title: string, text: string) =>
      from(title, "Tomato", "2", "unit", [line(text, "2", "unit")]);
    expect(
      said(
        one("Salad", "2 ripe tomatoes"),
        one("Toast", "2 tomatoes"),
        one("Soup", "2 beef tomatoes"),
        one("Dip", "2 green tomatoes"),
        one("Stew", "2 tomatoes, chopped"),
      )[1],
    ).toBe(
      "Salad: 2 ripe tomatoes · Toast · Soup: 2 beef tomatoes · Dip: see details · Stew",
    );
  });

  test("the details have all of it", () => {
    expect(allOf(chili(CAN), "alice")).toBe("Chili: 1 can (15 oz) black beans");
    expect(allOf(salad("6", two, ripe, two), "alice")).toBe(
      "Salad: 2 tomatoes + 2 ripe tomatoes + 2 tomatoes",
    );
    expect(allOf(item("Lemon"), "alice")).toBe("Added by you");
  });
});
