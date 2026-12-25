import { expect, test } from "vitest";
import type { Document } from "./api";
import { curry, shaped } from "./lanes.fixture";
import { laneNames, lanesOf, placesOf, type Lane } from "./lanes";
import { combineMeal } from "./mealGraph";
import { dishOf, planOf, recipeOf } from "./mealGraph.fixture";
import { alice, pancakes } from "./placements.fixture";

const number = (id: string) => Number(id.slice(1));
/** Each branch as its steps, with the ones that meet in it before it: `[[1], [2], 3]`. */
type Shape = Array<number | Shape>;
const shape = (lane: Lane): Shape => [
  ...lane.from.map(shape),
  ...lane.steps.map(number),
];
const shapes = (document: Document) => lanesOf(document).ends.map(shape);
const numbered = (action: { id: string }) => number(action.id);
const names = (document: Document, owners?: Map<string, string>) => [
  ...laneNames(document, lanesOf(document), numbered, owners).values(),
];

test("the order of the steps", () => {
  expect(lanesOf(curry()).order.map(number)).toEqual([1, 3, 4, 5, 6, 7, 8]);
  // The order of the recipe, not of the longest way to a step.
  const mixed = shaped("Mixed", [{}, {}, { takes: [1] }, { takes: [2, 3] }]);
  expect(lanesOf(mixed).order.map(number)).toEqual([1, 2, 3, 4]);
  // Actions that a meal adds have no step, and stand after what they need.
  const meal = shaped("Meal", [{}, {}, {}]);
  meal.engineering!.actions.unshift({
    ...{ id: "a9", step_id: "", label: "Serving point", outputs: [] },
    ...{ prerequisites: ["a1", "a2", "a3"], inputs: [] },
  });
  expect(lanesOf(meal).order).toEqual(["a1", "a2", "a3", "a9"]);
});

test.each([
  ["one branch", [{}, { takes: [1] }], [[1, 2]]],
  ["two that meet", [{}, {}, { takes: [1, 2] }], [[[1], [2], 3]]],
  [
    "two that meet before a third",
    [{}, {}, { takes: [1, 2] }, {}, { takes: [3, 4] }],
    [[[[1], [2], 3], [4], 5]],
  ],
  [
    "one that a step takes, and another only waits for",
    [{}, {}, {}, { after: [3] }, {}, { takes: [3], after: [5] }],
    [[1], [2], [[3], [5], 6], [4]],
  ],
  [
    "a need that a longer way implies",
    [{}, { after: [1] }, { takes: [1], after: [2] }],
    [[1, 2, 3]],
  ],
  ["a result used twice", [{}, { takes: [1] }, { takes: [1] }], [[1, 2], [3]]],
  [
    "a step without ingredients",
    [{ label: "Preheat the oven" }, {}, { takes: [2], after: [1] }],
    [[[1], [2], 3]],
  ],
  ["two dishes that never meet", [{}, {}, { takes: [1] }], [[1, 3], [2]]],
  [
    "five that meet at once",
    [{}, {}, {}, {}, {}, { takes: [1, 2, 3, 4, 5] }],
    [[[1], [2], [3], [4], [5], 6]],
  ],
])("branches of each shape: %s", (_, steps, expected) => {
  expect(shapes(shaped("Shape", steps))).toEqual(expected);
});

test("a loop ends", () => {
  const loop = shaped("Loop", [
    { takes: [2] },
    { takes: [1, 2] },
    { takes: [1, 2] },
  ]);
  expect(lanesOf(loop).order.map(number)).toEqual([1, 2, 3]);
  expect(shapes(loop)).toEqual([[1, 2, 3]]);
  // Nobody can start this one.
  const round = shaped("Round", [
    { takes: [3] },
    { takes: [1] },
    { takes: [2] },
  ]);
  expect(shapes(round)).toEqual([[1, 2, 3]]);
});

/** Where each step stands, as “row side”, and each line. */
function drawn(document: Document, rowOrder?: string[]) {
  const { places, joins } = placesOf(lanesOf(document, rowOrder));
  return {
    steps: Object.fromEntries(
      [...places].map(([id, { row, rows, side, depth }]) => [
        id,
        [row, rows > 1 ? "to " + (row + rows - 1) : "", side, depth || ""]
          .filter(Boolean)
          .join(" "),
      ]),
    ),
    joins: joins.map(({ kind, row, rows, side }) =>
      [kind, side, row, rows > 1 ? "to " + (row + rows - 1) : ""]
        .filter(Boolean)
        .join(" "),
    ),
  };
}

test("two branches stand side by side and meet", () => {
  expect(drawn(curry())).toEqual({
    steps: {
      a1: "1 left",
      a3: "2 to 3 left",
      a4: "1 right",
      a5: "2 right",
      a6: "3 right",
      a7: "5 all",
      a8: "6 all",
    },
    joins: ["across all 4"],
  });
});

test("a join leads only into the branch that goes on beside another", () => {
  const recipe = shaped("Beef", [
    {},
    {},
    { takes: [1, 2] },
    {},
    { takes: [3, 4] },
  ]);
  expect(drawn(recipe)).toEqual({
    steps: {
      ...{ a1: "1 left", a2: "1 right" },
      ...{ a3: "3 left", a4: "3 right", a5: "5 all" },
    },
    joins: ["turn left 2", "across all 4"],
  });
  expect(placesOf(lanesOf(recipe)).places.get("a4")!.apart).toBe("beside");
});

test("three or more branches", () => {
  const five = shaped("Bowls", [
    ...[{}, {}, {}, {}, {}],
    { takes: [1, 2, 3, 4, 5] },
  ]);
  expect(drawn(five)).toEqual({
    steps: {
      a1: "1 left 1",
      a2: "1 right 1",
      a3: "3 left 1",
      a4: "3 right 1",
      a5: "5 all 1",
      a6: "7 all",
    },
    joins: ["across all 2", "across all 4", "across all 6", "side all 2 to 6"],
  });
});

test("dishes that never meet have no line between them", () => {
  expect(drawn(shaped("Dinner", [{}, {}, { takes: [1] }]))).toEqual({
    steps: { a1: "1 left", a3: "2 left", a2: "1 to 2 right" },
    joins: [],
  });
});

test("no two steps stand in one place", () => {
  // Every pair of needs that five steps can have.
  const pairs = [1, 2, 3, 4].flatMap((need) =>
    [2, 3, 4, 5].filter((step) => step > need).map((step) => [need, step]),
  );
  for (let mask = 0; mask < 1 << pairs.length; mask++) {
    const steps = [1, 2, 3, 4, 5].map((step) => ({
      takes: pairs.flatMap(([need, to], i) =>
        to === step && mask & (1 << i) ? [need] : [],
      ),
    }));
    const { places, joins } = placesOf(lanesOf(shaped("Any", steps)));
    expect(places.size).toBe(5);
    const taken = new Set<string>();
    const cells = [
      ...places.values(),
      ...joins.filter((join) => join.kind !== "side"),
    ];
    for (const { row, rows, side } of cells)
      for (let r = row; r < row + rows; r++)
        for (const half of side === "all" ? ["left", "right"] : [side]) {
          const cell = r + half;
          if (taken.has(cell)) throw new Error(`${cell} twice in ${mask}`);
          taken.add(cell);
        }
  }
});

test("a reader's own order moves a branch, not the order of the steps", () => {
  const order = ["flour", "sugar", "egg", "milk", "lemon", "heat"];
  const lanes = lanesOf(pancakes(), order);
  expect(lanes.laneOf.get("mix")!.from.map((lane) => lane.steps[0])).toEqual([
    "dry",
    "wet",
  ]);
  expect(lanes.order).toEqual(lanesOf(pancakes()).order);
  expect(
    lanesOf(pancakes(), alice().rows)
      .laneOf.get("cook")!
      .from.map((lane) => lane.steps[0]),
  ).toEqual(["heat", "mix"]);
});

test("names of branches", () => {
  expect(names(curry())).toEqual(["Chicken", "Sauce"]);
  // One branch alone needs no name.
  expect(names(shaped("Soup", [{}, { takes: [1] }]))).toEqual([]);
  const steak = shaped("Steak", [
    { label: "Preheat the oven" },
    { label: "Whisk", lines: ["2 egg yolks"], makes: "Sauce" },
    { label: "Reduce", lines: ["1 cup wine"], makes: "Sauce" },
    { label: "Serve", takes: [2, 3], after: [1] },
  ]);
  steak.engineering!.actions[0].outputs = [];
  expect(names(steak)).toEqual([
    "Preheat the oven",
    "Sauce, from step 2",
    "Sauce, from step 3",
  ]);
  const owners = new Map([
    ["a1", "dish 1: Steak"],
    ["a2", "dish 1: Steak"],
    ["a3", "dish 2: Mash"],
  ]);
  expect(names(steak, owners)).toEqual([
    "dish 1: Steak · Preheat the oven",
    "dish 1: Steak · Sauce",
    "dish 2: Mash",
  ]);
});

test("a branch is set aside only while another goes on", () => {
  const waiting = (document: Document) => {
    const { lanes, waits } = lanesOf(document);
    return lanes.filter(waits).map((lane) => number(lane.steps[0]));
  };
  expect(waiting(curry())).toEqual([1]);
  // Nothing is set aside of a hot oven.
  expect(waiting(shaped("Bake", [{}, {}, { takes: [2], after: [1] }]))).toEqual(
    [],
  );
});

test("a dish without a diagram keeps its place in the meal", () => {
  const steak = recipeOf("Steak", { beef: "1 lb beef" }, ["Sear", "Rest"]);
  const salad = recipeOf(
    "Salad",
    { leaf: "1 head lettuce" },
    ["Toss"],
    [],
    false,
  );
  const read = (...dishes: Document[]) => {
    const { document, scope } = combineMeal(
      planOf(dishes.map((each, i) => dishOf("d" + i, each))),
      {},
      { by: "dish", serve: true },
    );
    const label = (id: string) =>
      document.engineering!.actions.find((each) => each.id === id)!.label;
    return lanesOf(document, [], scope.before).order.map(label);
  };
  const written = "Follow the written method";
  expect(read(steak, salad)).toEqual([
    "Sear",
    "Rest",
    written,
    "Serving point",
  ]);
  expect(read(salad, steak)).toEqual([
    written,
    "Sear",
    "Rest",
    "Serving point",
  ]);
});

test("a branch moves past one that shares its first ingredient", () => {
  const recipe = shaped("Two sauces", [
    { lines: ["100 g butter", "1 onion"] },
    { lines: ["1 clove garlic"] },
    { takes: [1, 2] },
  ]);
  const [butter, onion, garlic] = recipe.ingredients.map(({ id }) => id!);
  recipe.engineering!.actions[1].inputs.push({
    source: "ingredient",
    source_id: butter,
  });
  const first = (rows: string[]) =>
    lanesOf(recipe, rows)
      .laneOf.get("a3")!
      .from.map((lane) => lane.steps[0]);
  expect(first([butter, onion, garlic])).toEqual(["a1", "a2"]);
  expect(first([butter, garlic, onion])).toEqual(["a2", "a1"]);
});
