import { readFileSync } from "node:fs";
import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import theme from "../parts/theme.css?raw";
import { DishDrawing, IngredientDrawing } from "./DishDrawing";
import { COLOR_TONES, dishTone, FRUIT_TONES, SWEET } from "./colors";
import { arrange } from "./arrange";
import { DISHES } from "./dishes";
import { PIECES } from "./pieces";
import { DISH_TYPES, FOOD_COLORS, INGREDIENTS, type DishWords } from "./words";

const python = readFileSync(
  "../backend/platform_app/recipe_pictures.py",
  "utf8",
);
/** The words of one list in the backend, which alone decides them. */
const listed = (name: string) => {
  const [, body] =
    new RegExp(`^${name} = Literal\\[([^\\]]*)\\]`, "m").exec(python) ?? [];
  return [...(body ?? "").matchAll(/"(\w+)"/g)].map((match) => match[1]);
};
const WORDS = {
  DishType: listed("DishType"),
  Color: listed("Color"),
  Ingredient: listed("Ingredient"),
};
const paints = [...theme.matchAll(/--color-dish-([\w-]+):/g)].map((m) => m[1]);

/** The words of each list that nothing is drawn for. */
const undrawn = (words: typeof WORDS) => [
  ...words.DishType.filter((word) => !DISHES.has(word)),
  ...words.Color.filter(
    (word) => !COLOR_TONES.has(word) || !paints.includes(`food-${word}`),
  ),
  ...words.Ingredient.filter((word) => !PIECES.has(word)),
];

const say = (
  dish_type: string,
  color: string,
  ...ingredients: string[]
): DishWords => ({ dish_type, color, ingredients });
const draw = (words?: DishWords | null) =>
  render(<DishDrawing words={words} className="w-9" />).container.querySelector(
    "svg",
  )!;
const lying = (svg: Element) =>
  new Set(
    [...svg.querySelectorAll<SVGElement>("[data-word]")].map(
      (piece) => piece.dataset.word,
    ),
  );
const TONES = "peach yellow rose blue green sand pink amber".split(" ");

it("every word has a drawing or a named stand-in", () => {
  expect(Object.values(WORDS).map((list) => list.length)).toEqual([36, 12, 69]);
  expect(undrawn(WORDS)).toEqual([]);
  expect(undrawn({ ...WORDS, Ingredient: ["egg", "durian"] })).toEqual([
    "durian",
  ]);
  expect(undrawn({ ...WORDS, DishType: ["fondue"] })).toEqual(["fondue"]);
  expect(undrawn({ ...WORDS, Color: ["teal"] })).toEqual(["teal"]);
  // The page of words shows these lists.
  expect([DISH_TYPES, FOOD_COLORS, INGREDIENTS]).toEqual(Object.values(WORDS));
});

it("no two words of a list share a drawing", () => {
  for (const looks of [
    [...DISHES.values()].map(({ vessel, food }) => [vessel, food]),
    [...PIECES.values()],
  ]) {
    const texts = looks.map((look) => JSON.stringify(look));
    expect(new Set(texts).size).toBe(texts.length);
  }
});

it("the eight dishes of the design", () => {
  const dishes: Array<[DishWords, vessel: string, food: string]> = [
    [say("curry", "orange", "chicken", "herbs", "cream"), "pan", "#d97324"],
    [say("pasta", "yellow", "lemon", "herbs"), "plate", "#f3d483"],
    [say("soup", "red", "bread", "herbs", "cream"), "bowl", "#dc4a30"],
    [say("pancakes", "golden", "blueberry", "butter"), "plate", "#e9ab58"],
    [
      say("salad", "green", "tomato", "cucumber", "cheese", "olives"),
      "bowl",
      "#9cc56b",
    ],
    [say("rice", "cream", "mushroom", "herbs", "peas"), "bowl", "#f0dfb7"],
    [say("cake", "dark_brown", "raspberry"), "plate", "#6b3d29"],
    [say("stir_fry", "cream", "egg", "peas", "carrot"), "pan", "#f0d9a2"],
  ];
  for (const [words, vessel, food] of dishes) {
    const svg = draw(words);
    const paint = /var\((.*)\)/.exec(svg.style.getPropertyValue("--dish-food"));
    expect(DISHES.get(words.dish_type)?.vessel).toBe(vessel);
    expect(theme).toContain(`${paint?.[1]}: ${food};`);
    expect(
      svg.querySelector(
        '[fill="var(--dish-food)"], [stroke="var(--dish-food)"]',
      ),
    ).not.toBeNull();
    expect(lying(svg)).toEqual(new Set(words.ingredients));
  }
  expect(draw(dishes[0][0]).querySelectorAll("[data-word=cream]")).toHaveLength(
    1,
  );
  expect(
    draw(dishes[3][0]).querySelectorAll("[data-word=butter]"),
  ).toHaveLength(1);
});

it("the same words give the same drawing", () => {
  const words = () => say("salad", "green", "tomato", "egg", "corn");
  expect(draw(words()).outerHTML).toBe(draw(words()).outerHTML);
  expect(draw(words()).outerHTML).not.toBe(
    draw(say("salad", "green", "egg", "tomato", "corn")).outerHTML,
  );
});

it("shows each of six ingredients", () => {
  for (const type of WORDS.DishType)
    for (let from = 0; from < WORDS.Ingredient.length; from += 6) {
      const six = WORDS.Ingredient.slice(from, from + 6);
      const { pieces, swirl } = arrange(say(type, "red", ...six));
      const seen = new Set(pieces.map(({ word }) => word));
      if (swirl) seen.add("cream");
      expect([type, ...seen].sort()).toEqual([type, ...six].sort());
    }
});

it("a bowl keeps each ingredient together", () => {
  const { pieces } = arrange(
    say("bowl", "brown", "beef", "peas", "radish", "carrot", "rice"),
  );
  const words = [...new Set(pieces.map(({ word }) => word))];
  expect(words).toHaveLength(5);
  const middles = words.map((word) => {
    const own = pieces.filter((piece) => piece.word === word);
    const mean = (side: "x" | "y") =>
      own.reduce((sum, piece) => sum + piece[side], 0) / own.length;
    return { word, x: mean("x"), y: mean("y") };
  });
  for (const { word, x, y } of pieces) {
    const [nearest] = middles
      .map((middle) => ({
        word: middle.word,
        away: Math.hypot(middle.x - x, middle.y - y),
      }))
      .sort((a, b) => a.away - b.away);
    expect(nearest.word).toBe(word);
  }
});

it("the one pat of butter lies on top", () => {
  for (const type of WORDS.DishType) {
    const svg = draw(say(type, "red", "pork", "butter", "beef", "chicken"));
    const pieces = [...svg.querySelectorAll<SVGElement>("[data-word]")];
    expect(pieces[pieces.length - 1].dataset.word, type).toBe("butter");
  }
});

it("no ingredient lies hidden under another, or outside the drawing", () => {
  for (const type of WORDS.DishType)
    for (const count of [1, 2, 3, 4, 5, 6]) {
      const { pieces } = arrange(
        say(type, "red", ...WORDS.Ingredient.slice(0, count)),
      );
      pieces.forEach((one, i) => {
        for (const side of [one.x, one.y]) {
          expect(side).toBeGreaterThan(24);
          expect(side).toBeLessThan(276);
        }
        for (const other of pieces.slice(i + 1))
          expect(
            Math.hypot(one.x - other.x, one.y - other.y),
            `${type} with ${count}`,
          ).toBeGreaterThan(12);
      });
    }
});

it("no drawing has more than 150 shapes", () => {
  const largest = [...PIECES.keys()].sort(
    (a, b) => PIECES.get(b)!.shapes.length - PIECES.get(a)!.shapes.length,
  );
  const counts = WORDS.DishType.flatMap((type) =>
    [1, 2, 3, 4, 5, 6].map(
      (count) =>
        draw(say(type, "red", ...largest.slice(0, count))).querySelectorAll(
          "path, circle, ellipse, rect, line, polygon, polyline, use",
        ).length,
    ),
  );
  expect(Math.max(...counts)).toBeLessThanOrEqual(150);
  expect(Math.min(...counts)).toBeGreaterThan(5);
});

it("an unknown dish gets a plain plate", () => {
  const plain = draw(null);
  expect(plain.querySelectorAll("path")).toHaveLength(3);
  for (const words of [
    undefined,
    say("", ""),
    say("fondue", "red", "cheese", "bread"),
    say("constructor", "toString", "__proto__"),
  ]) {
    expect(draw(words).innerHTML).toBe(plain.innerHTML);
    expect(TONES).toContain(dishTone(words));
  }
});

it("an unknown word breaks nothing", () => {
  const svg = draw(say("soup", "teal", "durian", "constructor", "egg"));
  expect(lying(svg)).toEqual(new Set(["egg"]));
  expect(svg.outerHTML).not.toMatch(/undefined|teal|NaN/);
  expect(
    render(
      <IngredientDrawing word="constructor" className="w-9" />,
    ).container.querySelector("path"),
  ).toBeNull();
});

it("the first fruit colors a sweet dish", () => {
  const words = say("pancakes", "golden", "butter", "blueberry", "raspberry");
  expect(dishTone(words)).toBe("blue");
  expect(draw(words).style.getPropertyValue("--dish-rim")).toBe(
    "var(--color-dish-rim-blue)",
  );
  expect(dishTone(say("cake", "golden", "raspberry", "blueberry"))).toBe(
    "pink",
  );
  expect(SWEET.filter((type) => !WORDS.DishType.includes(type))).toEqual([]);
});

it("the color word colors the rest", () => {
  for (const [words, tone] of [
    [say("salad", "green", "strawberry"), "green"],
    [say("pancakes", "golden", "butter"), "amber"],
    [say("pie", "red", "tomato", "avocado"), "rose"],
  ] as const) {
    expect(dishTone(words)).toBe(tone);
    expect(draw(words).style.getPropertyValue("--dish-rim")).toBe(
      `var(--color-dish-rim-${tone})`,
    );
  }
});

it("every color and fruit has a card color", () => {
  const start = WORDS.Ingredient.indexOf("apple");
  const fruit = WORDS.Ingredient.slice(start, start + 16);
  expect(fruit[15]).toBe("raisins");
  expect([...COLOR_TONES.keys()]).toEqual(WORDS.Color);
  expect([...FRUIT_TONES.keys()]).toEqual(fruit);
  for (const tone of [...COLOR_TONES.values(), ...FRUIT_TONES.values()])
    expect(TONES).toContain(tone);
});

it("every paint is in the theme, and each one there is used", () => {
  const used = new Set(["pan-rim"]);
  const see = (svg: Element) => {
    for (const [, name] of svg.outerHTML.matchAll(/--color-dish-([\w-]+)/g))
      used.add(name);
  };
  const all = [
    ...WORDS.DishType.map((type) => say(type, "red", "cream")),
    ...WORDS.Color.map((color) => say("soup", color)),
    ...WORDS.Ingredient.map((word) => say("cake", "white", word)),
    say("stir_fry", "cream"),
  ];
  all.forEach((words) => see(draw(words)));
  expect([...used].sort()).toEqual([...paints].sort());
});
