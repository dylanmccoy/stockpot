import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { EngineeringInput, Recipe } from "./api";
import { renderPanel, serve } from "./fakeServer";
import { dishOf, linkOf, recipeOf } from "./mealGraph.fixture";
import type { PlanUse } from "./PlanBatches";
import type { CookPlanView } from "./RecipeFormat";
import { RecipePage } from "./RecipePage";

const uses = [
  { id: "sauce", label: "Red sauce", recipe_id: "sauce", amount: "100" },
  { id: "stock", label: "Stock", recipe_id: "stock", amount: "1", unit: "cup" },
];
/** Links a sauce, which the last step takes, and a stock that no step names. */
function dinner(graph: "none" | "draft" | "complete" = "none"): Recipe {
  const document = recipeOf(
    "Dinner",
    { flour: "125 g flour" },
    ["Mix", "Bake"],
    [{ ...uses[0], into: "Bake" }, uses[1]],
    graph !== "none",
  );
  document.outputs = [
    { id: "o", label: "Tray", yield: { amount: "500", unit: "g" } },
  ];
  if (graph === "draft") document.engineering!.complete = false;
  return { id: "r1", revision_id: "rev1", number: 1, document };
}

/** What the server says each link needs, as `component_batches` writes it. */
const planned: PlanUse[] = [
  linkOf(["sauce"], "b", { needed: "200", made: "200" }),
  // A linked recipe's own sauce can carry the same name. It is not on this page.
  linkOf(["sauce", "sauce"], "c", { needed: "70" }),
  linkOf(
    ["stock"],
    "d",
    { needed: "473176473/1000000", unit: "ml" },
    { demand: "473176473/1000000", demand_unit: "ml" },
  ),
];
const plan = (over: Partial<CookPlanView> = {}): CookPlanView => {
  const { scale = "2" } = over;
  return {
    revision_id: "rev1",
    scale,
    uses: planned,
    requirements: dishOf("d", dinner().document, scale).requirements,
    ...over,
  };
};

let saved: CookPlanView;
beforeEach(() => {
  saved = plan();
  const states = uses.map(({ id }) => ({
    id,
    flags: [],
    reviewed: null,
    current: null,
  }));
  serve({
    "GET /recipes/r1/cooking-plan": () => saved,
    "GET /preferences/recipe-view?recipe_id=r1": {
      version: 0,
      format: "traditional",
      effective: "traditional",
      recipe_override: null,
    },
    "POST /components/review": { links: states },
  });
});

function page(over: Partial<Parameters<typeof RecipePage>[0]> = {}) {
  const does = vi.fn();
  return (
    <RecipePage
      recipe={dinner()}
      kitchen={false}
      plan={null}
      onPlan={does}
      onCook={does}
      onChange={does}
      onReload={does}
      onOpen={does}
      onEdit={does}
      onConvert={does}
      onHistory={does}
      onInterchange={does}
      onImport={does}
      onImage={does}
      onLibrary={does}
      {...over}
    />
  );
}
const linked = () =>
  within(screen.getByRole("region", { name: "Outputs and linked recipes" }));
/** The plan has loaded once Print stops waiting for it. */
const loaded = async () => {
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Print" })).toBeEnabled(),
  );
  // The page outside the format hears of the plan in an effect.
  await act(async () => {});
};

test.each(["none", "draft", "complete"] as const)(
  "a saved plan's linked amounts stand beside the written ones, on the page and in kitchen view (graph: %s)",
  async (graph) => {
    const recipe = dinner(graph);
    const view = renderPanel(page({ recipe }));
    for (const kitchen of [false, true]) {
      view.rerender(page({ recipe, kitchen }));
      expect(await linked().findByText("Plan: 200 g of Red sauce")).toHaveClass(
        "plan-note",
      );
      expect(linked().getByText("100 g of Red sauce")).toBeVisible();
      expect(linked().getByText("1 cup of Stock")).toBeVisible();
      expect(linked().getByText("Plan: 473 ml of Stock")).toBeVisible();
      expect(linked().getAllByText(/^Plan:/)).toHaveLength(3);
      expect(linked().getByText("Tray — 500 g")).toBeVisible();
      expect(linked().getByText("Plan: 1000 g")).toHaveClass("plan-note");
    }
  },
);

test("a plan at the recipe's own size adds nothing", async () => {
  saved = plan({
    scale: "1",
    uses: [
      linkOf(["sauce"], "b", { needed: "100" }),
      // Another unit is not another amount.
      linkOf(["stock"], "d", { needed: "237", unit: "ml" }),
    ],
  });
  renderPanel(page());
  await loaded();
  expect(linked().getByText("100 g of Red sauce")).toBeVisible();
  expect(linked().queryByText(/^Plan:/)).toBeNull();
});

test("a previewed plan replaces the saved one before it is saved", async () => {
  const view = renderPanel(page());
  await linked().findByText("Plan: 200 g of Red sauce");
  const preview = plan({
    scale: "3",
    uses: [linkOf(["sauce"], "b", { needed: "300" })],
  });
  view.rerender(page({ plan: preview }));
  expect(await linked().findByText("Plan: 300 g of Red sauce")).toBeVisible();
  expect(linked().queryByText(/200 g/)).toBeNull();
});

test("a plan for an earlier revision scales no linked amount", async () => {
  saved = plan({ revision_id: "rev0" });
  const view = renderPanel(page());
  expect(
    await screen.findByText(/^Your saved plan is for an earlier revision/),
  ).toBeVisible();
  expect(screen.queryByText(/^Plan:/)).toBeNull();

  // Links keep their IDs, so the last plan must not reach a revision saved since.
  saved = plan();
  view.rerender(page({ recipe: { ...dinner(), revision_id: "rev2" } }));
  await loaded();
  expect(screen.queryByText(/^Plan:/)).toBeNull();
});

const blocked = { demand: null, demand_unit: null, batch_id: null };
test.each([
  [
    "taken from prepared stock",
    linkOf(["sauce"], null, { needed: "200", stored: "150", bought: "50" }),
  ],
  [
    "whose recipe changed since its review",
    linkOf(
      ["sauce"],
      null,
      { needed: "200" },
      { ...blocked, flags: ["changed"] },
    ),
  ],
  [
    "moved to another revision and output",
    linkOf(
      ["sauce"],
      "b",
      { needed: "200", made: "200" },
      { revision_id: "v2", output_id: "o2" },
    ),
  ],
  [
    "that is no longer linked",
    linkOf(
      ["sauce"],
      null,
      { needed: "200" },
      { ...blocked, flags: ["unlinked"] },
    ),
  ],
])("a link %s shows what the plan needs of it", async (_, use) => {
  saved = plan({ uses: [use] });
  renderPanel(page());
  expect(await linked().findByText("Plan: 200 g of Red sauce")).toBeVisible();
});

test("a scaled plan without an amount for a link says so", async () => {
  // Past the path limit the server lists no use at all.
  saved = plan({ uses: [] });
  renderPanel(page());
  expect(await linked().findAllByText("Plan: Amount unresolved")).toHaveLength(
    2,
  );
});

/**
 * A line's foods. Each lists the author's choices, as "80 g oats" or "80 g oats or 60 g rye".
 * Foods get the line's ID and a number, and choices another: "oats0" offers "oats00" and "oats01".
 */
const lineOf = (id: string, text: string, foods: string[]) => ({
  id,
  text,
  interpretation: {
    requirements: foods.map((food, i) => ({
      id: id + i,
      optional: true,
      choices: food.split(" or ").map((choice, n) => {
        const [value, unit, name] = choice.split(" ");
        return {
          id: id + i + n,
          food: name,
          amount: { kind: "measured", value, unit, min: null, max: null },
        };
      }),
    })),
    unresolved: [],
  } as never,
});
/**
 * Oats go in twice, by amount and as the rest. Nuts go in by halves. The server lets a graph
 * complete only when each total has one food and equal choices, so the others stay drafts.
 */
function porridge(complete: boolean): Recipe {
  const from = (source_id: string) => ({
    source: "ingredient" as const,
    source_id,
  });
  const act = (id: string, label: string, inputs: EngineeringInput[]) => ({
    id,
    label,
    step_id: "s",
    prerequisites: [],
    inputs,
    outputs: [
      { id: "o-" + id, label: label + " bowl", quantity: "90", unit: "g" },
    ],
  });
  return {
    id: "r1",
    revision_id: "rev1",
    number: 1,
    document: {
      version: 1,
      title: "Porridge",
      ingredients: [
        lineOf("oats", "80 g oats", [
          complete ? "80 g oats or 80 g barley" : "80 g oats or 60 g rye",
        ]),
        complete
          ? lineOf("nuts", "10 g walnuts", ["10 g walnuts"])
          : lineOf("nuts", "5 g walnuts and 5 g pecans", [
              "5 g walnuts",
              "5 g pecans",
            ]),
      ],
      steps: [{ id: "s", text: "Soak 30 g oats, then add the rest." }],
      outputs: [
        { id: "o", label: "Porridge", yield: { amount: "500", unit: "g" } },
        { id: "u", label: "Skin" },
      ],
      engineering: {
        complete,
        totals: [
          { ingredient_id: "oats", quantity: "80", unit: "g" },
          { ingredient_id: "nuts", quantity: "10", unit: "g" },
        ],
        actions: [
          act("soak", "Soak", [
            { ...from("oats"), quantity: "30" },
            { ...from("nuts"), fraction: "1/2" },
          ]),
          act("stir", "Stir", [
            { ...from("oats"), remainder: true },
            { source: "output", source_id: "o-soak", quantity: "60" },
            { source: "output", source_id: "o-soak" },
          ]),
        ],
      },
    },
  };
}
type Row = NonNullable<CookPlanView["requirements"]>[number];
type Change = Partial<Omit<Row, "selection">> & {
  selection?: Partial<Row["selection"]>;
};
/**
 * The server's plan for a porridge. `amounts` are its five inputs in order. `results` is null
 * when it leaves the shares of a result unresolved.
 */
function porridgePlan(
  recipe: Recipe,
  scale: string,
  amounts: Array<string | null | "omitted">,
  changes: Record<string, Change> = {},
  results: string | null = scale,
): CookPlanView {
  const { ingredients, engineering } = recipe.document;
  return {
    revision_id: "rev1",
    scale,
    yield_scale: results,
    changed_results: results ? [] : ["o-soak"],
    uses: [],
    engineering_inputs: engineering!.actions
      .flatMap((a) => a.inputs.map((input) => ({ action_id: a.id, ...input })))
      .map((input, i) => ({
        ...input,
        resolved_quantity:
          amounts[i] === "omitted" || (!results && input.source === "output")
            ? null
            : amounts[i],
        omitted: amounts[i] === "omitted",
      })),
    requirements: ingredients.flatMap((line) =>
      line.interpretation!.requirements.map((r) => {
        const { selection, ...over } = changes[r.id!] ?? {};
        const [{ id, food, amount }] = r.choices;
        return {
          id: r.id!,
          ingredient_id: line.id!,
          food,
          display: Number(amount.value) * Number(scale) + " g",
          included: true,
          scale_factor: scale,
          choices: r.choices.map((c) => ({ id: c.id!, food: c.food })),
          ...over,
          selection: {
            choice_id: id!,
            substitute: null,
            substitution_factor: "1",
            ...selection,
          },
        };
      }),
    ),
  };
}
/** The inputs under the two actions, as the cook reads them. */
const inputs = () =>
  within(screen.getByRole("region", { name: "Engineering actions" }))
    .getAllByRole("listitem")
    .filter((item) => !item.id && !/^Result/.test(item.textContent!))
    .map((item) => item.textContent);
const yields = () =>
  linked()
    .getAllByRole("listitem")
    .map((i) => i.textContent);
const written = ({ document }: Recipe) => [
  "80 g oats 30",
  document.ingredients[1].text + " 1/2 of total",
  "80 g oats (remainder)",
  "Soak bowl 60",
  "Soak bowl ",
];
const DOUBLED = ["60", "10", "100", "120", null];
const UNSCALED =
  "Plan: Not worked out, because the plan does not simply scale the whole recipe";

test.each([true, false])(
  "actions and the yield follow the plan's scale beside what was written (complete: %s)",
  async (complete) => {
    const recipe = porridge(complete);
    const lines = written(recipe);
    saved = porridgePlan(recipe, "2", DOUBLED);
    const view = renderPanel(page({ recipe }));
    await loaded();
    for (const kitchen of [false, true]) {
      view.rerender(page({ recipe, kitchen }));
      expect(inputs()).toEqual([
        lines[0] + "Plan: 60 g",
        lines[1] + (complete ? "Plan: 10 g" : "Plan: amount unknown"),
        lines[2] + (complete ? "Plan: 100 g" : "Plan: amount unknown"),
        lines[3] + "Plan: 120 g",
        lines[4],
      ]);
      expect(yields()).toEqual([
        "Porridge — 500 gPlan: 1000 g",
        "Skin — yield unknown",
      ]);
      expect(
        screen.getByRole("region", { name: "Engineering actions" }),
      ).toHaveTextContent("Soak 30 g oats, then add the rest.");
    }
  },
);

type Case = {
  graph: "complete" | "draft";
  scale: string;
  amounts: Array<string | null>;
  changes?: Record<string, Change>;
  /** The plan's notes on the two oats, the nuts between them and the measured bowl. */
  notes: string[];
  made: string;
};
const SAME = ["30", "5", "50", "60", null];
const cases: Record<string, Case> = {
  "at the recipe's own size": {
    graph: "complete",
    scale: "1",
    amounts: SAME,
    notes: ["", "", "", ""],
    made: "",
  },
  "with a factor of its own for the oats": {
    graph: "complete",
    scale: "2",
    amounts: ["90", "10", "150", "120", null],
    changes: { oats0: { scale_factor: "3", display: "240 g" } },
    notes: ["Plan: 90 g", "Plan: 10 g", "Plan: 150 g", UNSCALED],
    made: UNSCALED,
  },
  "with oats that never scale": {
    graph: "complete",
    scale: "2",
    amounts: ["30", "10", "50", "120", null],
    changes: { oats0: { scale_factor: "1", display: "80 g" } },
    notes: ["", "Plan: 10 g", "Plan: 50 g", UNSCALED],
    made: UNSCALED,
  },
  "without the oats": {
    graph: "complete",
    scale: "1",
    amounts: ["omitted", "5", "omitted", "60", null],
    changes: { oats0: { included: false } },
    notes: ["Plan: Omitted", "", "Plan: Omitted", UNSCALED],
    made: UNSCALED,
  },
  "without one of two foods": {
    graph: "draft",
    scale: "1",
    amounts: ["30", null, "50", "60", null],
    changes: { nuts0: { included: false } },
    notes: ["", "Plan: amount unknown", "", UNSCALED],
    made: UNSCALED,
  },
  "with a stronger substitute": {
    graph: "complete",
    scale: "1",
    amounts: SAME,
    changes: {
      oats0: {
        food: "millet",
        display: "120 g",
        scale_factor: "3/2",
        selection: { substitute: "millet", substitution_factor: "3/2" },
      },
    },
    notes: [
      "Plan: 45 g millet (substitute)",
      "",
      "Plan: 75 g millet (substitute)",
      UNSCALED,
    ],
    made: UNSCALED,
  },
  "with an alternative the server found equal": {
    graph: "complete",
    scale: "2",
    amounts: DOUBLED,
    changes: {
      oats0: { food: "barley", selection: { choice_id: "oats01" } },
    },
    notes: ["Plan: 60 g barley", "Plan: 10 g", "Plan: 100 g barley", UNSCALED],
    made: UNSCALED,
  },
  "with an alternative nobody compared": {
    graph: "draft",
    scale: "1",
    amounts: SAME,
    changes: {
      oats0: {
        food: "rye",
        display: "60 g",
        selection: { choice_id: "oats01" },
      },
    },
    notes: [
      "Plan: rye, amount unknown",
      "",
      "Plan: rye, amount unknown",
      UNSCALED,
    ],
    made: UNSCALED,
  },
  "with a substitute for one of two foods": {
    graph: "draft",
    scale: "1",
    amounts: SAME,
    changes: {
      nuts1: { food: "almonds", selection: { substitute: "almonds" } },
    },
    notes: [
      "",
      "Plan: amount unknown, with almonds (substitute)",
      "",
      UNSCALED,
    ],
    made: UNSCALED,
  },
  "with a stronger substitute for one of two foods": {
    graph: "draft",
    scale: "1",
    amounts: SAME,
    changes: {
      nuts1: {
        food: "almonds",
        scale_factor: "2",
        selection: { substitute: "almonds", substitution_factor: "2" },
      },
    },
    notes: [
      "",
      "Plan: amount unknown, with almonds (substitute)",
      "",
      UNSCALED,
    ],
    made: UNSCALED,
  },
};
test.each(Object.entries(cases))(
  "a plan %s reads true at every action and yield",
  async (_, { graph, scale, amounts, changes, notes, made }) => {
    const recipe = porridge(graph === "complete");
    const results = made === UNSCALED ? null : scale;
    saved = porridgePlan(recipe, scale, amounts, changes, results);
    renderPanel(page({ recipe }));
    await loaded();
    expect(inputs()).toEqual(
      written(recipe).map((text, i) => text + (notes[i] ?? "")),
    );
    expect(yields()[0]).toBe("Porridge — 500 g" + made);
  },
);

test.each(["1", "2"])("part of a line is unread at scale %s", async (scale) => {
  const recipe = porridge(false);
  recipe.document.ingredients[0].interpretation!.unresolved = [
    "plus 1 tbsp for greasing",
  ];
  const [amounts, results] = scale === "1" ? [SAME, "1"] : [DOUBLED, null];
  saved = porridgePlan(recipe, scale, amounts, {}, results);
  renderPanel(page({ recipe }));
  await loaded();
  const said = scale === "1" ? "" : UNSCALED;
  expect(inputs()[3]).toBe(written(recipe)[3] + said);
  expect(yields()[0]).toBe("Porridge — 500 g" + said);
});

test("a line nobody read keeps the yield from scaling", async () => {
  const recipe = porridge(false);
  saved = porridgePlan(recipe, "2", DOUBLED, {}, null);
  // Added after the plan, since the server leaves a line it cannot read out of it.
  recipe.document.ingredients.push({ id: "x", text: "a little of this" });
  renderPanel(page({ recipe }));
  await loaded();
  expect(
    screen.getByText("Plan: Not scaled, amount not recognised"),
  ).toBeVisible();
  expect(yields()[0]).toBe("Porridge — 500 g" + UNSCALED);
});

test("an action that takes a whole line says what the plan makes of the line", async () => {
  const whole = { source: "ingredient" as const, source_id: "nuts" };
  const recipe = porridge(true);
  const [soak, stir] = recipe.document.engineering!.actions;
  soak.inputs[1] = whole;
  recipe.document.engineering!.totals.pop();
  const amounts = ["60", null, "100", "120", null];
  saved = porridgePlan(recipe, "2", amounts);
  const view = renderPanel(page({ recipe }));
  await loaded();
  expect(inputs()[1]).toBe("10 g walnuts Plan: 20 g walnuts");

  const without = { nuts0: { included: false } };
  view.rerender(
    page({ recipe, plan: porridgePlan(recipe, "2", amounts, without) }),
  );
  await waitFor(() => expect(inputs()[1]).toBe("10 g walnuts Plan: Omitted"));

  // Two actions that both take the line cannot each have all of it.
  stir.inputs[2] = whole;
  view.rerender(page({ recipe, plan: porridgePlan(recipe, "2", amounts) }));
  await waitFor(() =>
    expect(inputs()[1]).toBe("10 g walnuts Plan: amount unknown"),
  );
});

test("a line that has no amount to scale gets no note", async () => {
  const recipe = porridge(true);
  const taste = { food: "salt", display: "to taste" };
  recipe.document.engineering!.actions[0].inputs[1] = {
    source: "ingredient",
    source_id: "nuts",
  };
  recipe.document.engineering!.totals.pop();
  recipe.document.ingredients[1] = lineOf("nuts", "salt to taste", [
    "0 g salt",
  ]);
  saved = porridgePlan(recipe, "2", ["60", null, "100", "120", null], {
    nuts0: taste,
  });
  renderPanel(page({ recipe }));
  await loaded();
  expect(inputs()[1]).toBe("salt to taste ");
  expect(yields()[0]).toBe("Porridge — 500 gPlan: 1000 g");
});

type Held = {
  scale: string;
  /** Which of the five inputs the recipe holds, and how. */
  position: number;
  share: Partial<EngineeringInput>;
  amounts: string[];
  notes: string[];
};
const holding: Record<string, Held> = {
  "always takes 30 g of the oats": {
    scale: "2",
    position: 0,
    share: { scale_mode: "fixed" },
    amounts: ["30", "10", "130", "120"],
    notes: ["", "Plan: 10 g", "Plan: 130 g", UNSCALED],
  },
  "always takes 60 g of the bowl": {
    scale: "2",
    position: 3,
    share: { scale_mode: "fixed" },
    amounts: ["60", "10", "100", "60"],
    // The bowl still holds 180 g, so its shares are known.
    notes: ["Plan: 60 g", "Plan: 10 g", "Plan: 100 g", ""],
  },
  "takes the bowl by a factor of its own": {
    scale: "2",
    position: 3,
    share: { scale_mode: "custom", custom_factor: "3/2" },
    amounts: ["60", "10", "100", "90"],
    notes: ["Plan: 60 g", "Plan: 10 g", "Plan: 100 g", "Plan: 90 g"],
  },
  "doubles the nuts at its own size": {
    scale: "1",
    position: 1,
    share: { scale_mode: "custom", custom_factor: "2" },
    amounts: ["30", "10", "50", "60"],
    notes: ["", "Plan: 10 g", "", UNSCALED],
  },
};
test.each(Object.entries(holding))(
  "a recipe that %s does not say what it makes",
  async (_, { scale, position, share, amounts, notes }) => {
    const recipe = porridge(true);
    const lines = written(recipe);
    const all = recipe.document.engineering!.actions.flatMap((a) => a.inputs);
    Object.assign(all[position], share);
    const results = notes[3] === UNSCALED ? null : scale;
    saved = {
      ...porridgePlan(recipe, scale, [...amounts, null], {}, results),
      yield_scale: null,
    };
    renderPanel(page({ recipe }));
    await loaded();
    expect(inputs().slice(0, 4)).toEqual(
      lines.slice(0, 4).map((text, i) => text + notes[i]),
    );
    expect(yields()[0]).toBe("Porridge — 500 g" + UNSCALED);
  },
);

test("a draft works nothing out from a total that may disagree with its line", async () => {
  const recipe = porridge(false);
  // The line grew after its total was written, so 100 g is not what is left of 200 g.
  recipe.document.ingredients[0] = lineOf("oats", "100 g oats", ["100 g oats"]);
  saved = porridgePlan(recipe, "2", DOUBLED);
  renderPanel(page({ recipe }));
  await loaded();
  expect(inputs()[0]).toBe("100 g oats 30Plan: 60 g");
  expect(inputs()[2]).toBe("100 g oats (remainder)Plan: amount unknown");
});

test("actions follow a preview at once, and never a plan for an earlier revision", async () => {
  const recipe = porridge(true);
  const lines = written(recipe);
  saved = { ...porridgePlan(recipe, "2", DOUBLED), revision_id: "rev0" };
  const view = renderPanel(page({ recipe }));
  await screen.findByText(/^Your saved plan is for an earlier revision/);
  expect(inputs()).toEqual(lines);
  expect(yields()[0]).toBe("Porridge — 500 g");
  view.rerender(
    page({
      recipe,
      plan: porridgePlan(recipe, "3", ["90", "15", "150", "180", null]),
    }),
  );
  await waitFor(() => expect(inputs()[0]).toBe(lines[0] + "Plan: 90 g"));
  expect(yields()[0]).toBe("Porridge — 500 gPlan: 1500 g");
});
