import { expect, test } from "vitest";
import type { Totals } from "./mealApi";
import { combineMeal, idIn } from "./mealGraph";
import {
  batchOf,
  dishOf,
  lasagna,
  planOf,
  recipeOf,
  linkOf,
} from "./mealGraph.fixture";

const names = {
  a: "dish 1: Lasagna",
  b: "dish 2: Salad",
  c: "dish 3: Steak",
};
const combine = (plan: Totals, serve = true) => {
  const meal = combineMeal(plan, names, { by: "dish", serve });
  const actions = meal.document.engineering!.actions;
  const byId = new Map(actions.map((a) => [a.id, a]));
  const at = (dish: string, batch: string | null, id: string) =>
    idIn(
      meal.parts.find(
        (p) => p.dish.dish_id === dish && (p.batch?.batch_id ?? null) === batch,
      )!.key,
      id,
    );
  /** What an action takes from other recipes: label, reference and amount. */
  const takenBy = (id: string) =>
    byId.get(id)!.inputs.flatMap((input) => {
      const from = actions.find((a) =>
        a.outputs.some((o) => o.id === input.source_id),
      );
      const output = from?.outputs.find((o) => o.id === input.source_id);
      const given = meal.scaled.find((s) => s.source_id === input.source_id);
      return output?.reference
        ? [[from!.label, output.reference, given?.resolved_quantity]]
        : [];
    });
  return {
    ...meal,
    actions,
    action: (dish: string, batch: string | null, id: string) =>
      byId.get(at(dish, batch, id))!,
    /** The point where a recipe ends, named after it. */
    end: (title: string) => actions.find((a) => a.label === "End of " + title)!,
    at,
    taken: (dish: string, batch: string | null, id: string) =>
      takenBy(at(dish, batch, id)),
    takenBy,
  };
};

test("one cheese batch hands 60 g and 40 g to its uses", () => {
  const meal = combine(planOf([lasagna()]));
  expect(meal.actions.filter((a) => a.label === "Grate")).toHaveLength(1);
  expect(meal.taken("a", "b-sauce", "a1")).toEqual([
    ["Grate", "Grated cheese", "60"],
  ]);
  expect(meal.taken("a", null, "a2")).toEqual([
    ["Grate", "Grated cheese", "40"],
  ]);
  const grate = meal.action("a", "b-cheese", "a0");
  const handed = grate.outputs.filter((o) => o.reference);
  expect(handed.map((o) => o.quantity)).toEqual(["60", "40"]);
  // The server worked these out, so nothing scales them again.
  expect(handed.map((o) => meal.scope.scales.get(o.id))).toEqual(["1", "1"]);
});

test("every dish ends at one serving point", () => {
  const plain = recipeOf(
    "Salad",
    { leaves: "80 g leaves" },
    ["Toss"],
    [],
    false,
  );
  const steak = recipeOf("Steak", { beef: "200 g beef" }, ["Sear"]);
  // Two last steps: neither uses the other.
  steak.engineering!.actions.push({
    ...steak.engineering!.actions[0],
    id: "extra",
    label: "Make butter",
    inputs: [],
    outputs: [],
  });
  const meal = combine(
    planOf([lasagna(), dishOf("b", plain), dishOf("c", steak)]),
  );
  const serving = meal.actions.filter((a) => a.label === "Serving point");
  expect(serving).toHaveLength(1);
  expect(serving[0]).not.toHaveProperty("active_minutes");
  expect(serving[0].step_id).toBe("");
  expect(meal.scope.points.has(serving[0].id)).toBe(true);
  const from = serving[0].inputs.map((input) => {
    const source = meal.actions.find((a) =>
      a.outputs.some((o) => o.id === input.source_id),
    )!;
    return [
      source.label,
      source.outputs.find((o) => o.id === input.source_id)!.label,
    ];
  });
  expect(from).toEqual([
    ["Bake", names.a],
    ["Follow the written method", names.b],
    ["Sear", names.c],
    ["Make butter", names.c],
  ]);
});

test("a recipe read alone has no serving point", () => {
  const meal = combine(planOf([lasagna()]), false);
  expect(meal.actions.map((a) => a.label)).not.toContain("Serving point");
});

test("one recipe twice keeps each dish's scale", () => {
  const steak = recipeOf("Steak", { butter: "10 g butter" }, ["Baste"]);
  steak.engineering!.actions[0].outputs[0] = {
    id: "water",
    label: "Juices",
    quantity: "150",
    unit: "ml",
    reference: "A",
  };
  const meal = combine(planOf([dishOf("a", steak), dishOf("b", steak, "2")]));
  const amounts = (dish: string) =>
    meal.scaled
      .filter((s) => s.source_id === meal.at(dish, null, "butter"))
      .map((s) => s.resolved_quantity);
  expect([amounts("a"), amounts("b")]).toEqual([["10"], ["20"]]);
  expect(meal.notes.get(meal.at("a", null, "butter"))).toBeUndefined();
  expect(meal.notes.get(meal.at("b", null, "butter"))![0].text).toBe(
    "20 g butter",
  );
  expect(meal.scope.scales.get(meal.at("a", null, "water"))).toBe("1");
  expect(meal.scope.scales.get(meal.at("b", null, "water"))).toBe("2");
});

test("two dishes linking one recipe keep two batches", () => {
  const second = { ...lasagna(), dish_id: "c" };
  const meal = combine(planOf([lasagna(), second]));
  const grated = meal.actions.filter((a) => a.label === "Grate");
  expect(grated.map((a) => meal.scope.owners.get(a.id))).toEqual([
    "Grated cheese for " + names.a,
    "Grated cheese for " + names.c,
  ]);
  expect(meal.taken("c", null, "a2")).toHaveLength(1);
  expect(new Set(meal.actions.map((a) => a.id)).size).toBe(meal.actions.length);
});

test("batches a dish makes apart are told apart", () => {
  const cheese = recipeOf("Grated cheese", { p: "50 g parmesan" }, ["Grate"]);
  const whole = recipeOf(
    "Bake",
    { basil: "5 g basil" },
    ["Layer"],
    [
      { id: "x", recipe_id: "cheese", into: "Layer" },
      { id: "y", recipe_id: "cheese", into: "Layer" },
    ],
  );
  const meal = combine(
    planOf([
      dishOf("a", whole, "1", {
        uses: [
          linkOf(["x"], "b1", { needed: "10", made: "10" }),
          linkOf(["y"], "b2", { needed: "10", made: "10" }),
        ],
        batches: [
          batchOf("b1", cheese, [["x"]], "10"),
          batchOf("b2", cheese, [["y"]], "10"),
        ],
      }),
    ]),
  );
  expect(meal.parts.map((p) => p.owner)).toEqual([
    "Grated cheese #1 for " + names.a,
    "Grated cheese #2 for " + names.a,
    names.a,
  ]);
});

const saucy = (
  use: ReturnType<typeof linkOf>,
  into?: string,
  ...above: Array<ReturnType<typeof linkOf>>
) => {
  const sauce = recipeOf("Red sauce", { tomato: "200 g tomato" }, ["Stew"]);
  const whole = recipeOf(
    "Pasta",
    { basil: "5 g basil" },
    ["Boil", "Toss"],
    [{ id: "sauce", label: "Sauce", recipe_id: "sauce", into }],
  );
  return combine(
    planOf([
      dishOf("a", whole, "1", {
        uses: [...above, use],
        batches: use.batch_id ? [batchOf("b", sauce, [["sauce"]], "50")] : [],
      }),
    ]),
  );
};

test("stored, bought and made portions reach their action", () => {
  const partly = saucy(
    linkOf(
      ["sauce"],
      "b",
      { needed: "200", stored: "150", made: "50" },
      { label: "Sauce" },
    ),
    "Toss",
  );
  expect(partly.portions.get(partly.at("a", null, "a1"))).toEqual([
    { text: "Sauce: 150 g from stock" },
  ]);
  expect(partly.taken("a", null, "a1")).toEqual([["Stew", "Red sauce", "50"]]);

  const supplied = saucy(
    linkOf(
      ["sauce"],
      null,
      { needed: "200", stored: "120", bought: "80" },
      { label: "Sauce" },
    ),
    "Toss",
  );
  expect(supplied.portions.get(supplied.at("a", null, "a1"))).toEqual([
    { text: "Sauce: 120 g from stock" },
    { text: "Sauce: 80 g to buy", bought: true },
  ]);
  expect(supplied.parts).toHaveLength(1);
});

test("a use without an action joins the end of its recipe", () => {
  const meal = saucy(
    linkOf(["sauce"], "b", { needed: "50", made: "50" }, { label: "Sauce" }),
  );
  const end = meal.end("Pasta");
  expect(meal.portions.get(end.id)).toEqual([
    { text: "The recipe names no step for Sauce." },
  ]);
  expect(meal.takenBy(end.id)).toEqual([["Stew", "Red sauce", "50"]]);
  // The recipe's own last step leads there, and only the end reaches the table.
  const outputs = meal.action("a", null, "a1").outputs.map((o) => o.id);
  expect(end.inputs.some((i) => outputs.includes(i.source_id))).toBe(true);
  const serving = meal.actions.find((a) => a.label === "Serving point")!;
  expect(serving.inputs).toHaveLength(1);
  expect(end.outputs.map((o) => o.id)).toContain(serving.inputs[0].source_id);
});

test("actions a recipe names like an added point stay its own", () => {
  const steak = recipeOf("Steak", { beef: "200 g beef" }, ["Sear"]);
  steak.engineering!.actions[0].id = "end";
  const sauce = recipeOf("Sauce", { milk: "5 g milk" }, ["Stir"]);
  steak.components = [
    { id: "sauce", label: "Sauce", recipe_id: "s", amount: "5", unit: "g" },
  ];
  const meal = combine(
    planOf([
      dishOf("a", steak, "1", {
        uses: [linkOf(["sauce"], "b", { needed: "5", made: "5" })],
        batches: [batchOf("b", sauce, [["sauce"]], "5")],
      }),
    ]),
  );
  expect(meal.action("a", null, "end").label).toBe("Sear");
  expect(meal.takenBy(meal.end("Steak").id)).toEqual([["Stir", "Sauce", "5"]]);
});

test("a use that stock covers takes no number from the batch beside it", () => {
  const sauce = recipeOf("Sauce", { milk: "5 g milk" }, ["Stir"]);
  const whole = recipeOf(
    "Pie",
    { flour: "5 g flour" },
    ["Fill"],
    [
      { id: "x", recipe_id: "s", into: "Fill" },
      { id: "y", recipe_id: "s", into: "Fill" },
    ],
  );
  const meal = combine(
    planOf([
      dishOf("a", whole, "1", {
        uses: [
          linkOf(["x"], "b", { needed: "5", stored: "5" }),
          linkOf(["y"], "b", { needed: "5", made: "5" }),
        ],
        batches: [batchOf("b", sauce, [["x"], ["y"]], "5")],
      }),
    ]),
  );
  expect(meal.taken("a", null, "a0")).toEqual([["Stir", "Sauce", "5"]]);
});

test("a batch with several last steps hands off from where they end", () => {
  const roast = recipeOf("Roast chicken", { hen: "900 g hen" }, [
    "Strain gravy",
  ]);
  roast.engineering!.actions.push({
    ...roast.engineering!.actions[0],
    id: "rest",
    label: "Rest chicken",
    inputs: [],
    outputs: [],
  });
  const pie = recipeOf(
    "Pie",
    { flour: "5 g flour" },
    ["Fill"],
    [{ id: "x", recipe_id: "r", into: "Fill" }],
  );
  const meal = combine(
    planOf([
      dishOf("a", pie, "1", {
        uses: [linkOf(["x"], "b", { needed: "200", made: "200" })],
        batches: [batchOf("b", roast, [["x"]], "200")],
      }),
    ]),
  );
  // Nothing says which step makes the portion, so no step claims it.
  expect(meal.taken("a", null, "a0")).toEqual([
    ["End of Roast chicken", "Roast chicken", "200"],
  ]);
  for (const id of ["a0", "rest"])
    expect(
      meal.action("a", "b", id).outputs.some((o) => o.quantity || o.reference),
    ).toBe(false);
});

test("a linked recipe named like its dish is told apart", () => {
  const sauce = recipeOf("Tomato sauce", { tomato: "5 g tomato" }, ["Stew"]);
  const plan = planOf([
    dishOf("a", sauce, "1", {
      uses: [],
      batches: [batchOf("b", sauce, [["x"]], "5")],
    }),
  ]);
  const { document } = combineMeal(plan, names, {
    by: "component",
    serve: false,
  });
  expect(document.ingredient_groups!.map((g) => g.title)).toEqual([
    "Tomato sauce #1",
    "Tomato sauce",
  ]);
});

test("a changed link says why, and draws no amount or batch", () => {
  const meal = saucy(
    linkOf(
      ["sauce"],
      null,
      { needed: "50", unresolved: "50" },
      { label: "Sauce", flags: ["changed"] },
    ),
    "Toss",
  );
  expect(meal.portions.get(meal.at("a", null, "a1"))).toEqual([
    { text: "Sauce: not worked out. Changed since last review." },
  ]);
  expect(meal.parts).toHaveLength(1);
});

test("a use below a part that is not made draws nothing", () => {
  const meal = saucy(
    linkOf(["sauce", "stock"], null, { needed: "0" }, { label: "Stock" }),
    "Toss",
    linkOf(["sauce"], null, { needed: "0" }, { label: "Sauce" }),
  );
  expect(meal.portions.size).toBe(0);
});
