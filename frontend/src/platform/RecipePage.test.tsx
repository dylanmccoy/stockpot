import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { EngineeringInput, Recipe } from "./api";
import { renderPanel, serve } from "./fakeServer";
import { linkOf, recipeOf } from "./mealGraph.fixture";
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
const plan = (over: Partial<CookPlanView> = {}): CookPlanView => ({
  revision_id: "rev1",
  scale: "2",
  uses: planned,
  ...over,
});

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
  const act = vi.fn();
  return (
    <RecipePage
      recipe={dinner()}
      kitchen={false}
      plan={null}
      onPlan={act}
      onCook={act}
      onChange={act}
      onReload={act}
      onOpen={act}
      onEdit={act}
      onConvert={act}
      onHistory={act}
      onInterchange={act}
      onImport={act}
      onImage={act}
      onLibrary={act}
      {...over}
    />
  );
}
const linked = () =>
  within(screen.getByRole("region", { name: "Outputs and linked recipes" }));
/** The plan has loaded once Print stops waiting for it. */
const loaded = () =>
  waitFor(() =>
    expect(screen.getByRole("button", { name: "Print" })).toBeEnabled(),
  );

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

/** A line's foods. Each lists the author's choices, as "80 g oats" or "80 g oats or 60 g rye". */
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
/** Oats go in twice, by amount and as the rest. A mix of nuts goes in by halves. */
function porridge(complete = true): Recipe {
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
        lineOf("oats", "80 g oats", ["80 g oats or 60 g rye or 80 g barley"]),
        lineOf("nuts", "5 g walnuts and 5 g pecans", [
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
/** The server's plan for the porridge. `amounts` are its five inputs in order. */
function porridgePlan(
  scale: string,
  amounts: Array<string | null | "omitted">,
  changes: Record<string, Change> = {},
): CookPlanView {
  const { ingredients, engineering } = porridge().document;
  return {
    revision_id: "rev1",
    scale,
    uses: [],
    engineering_inputs: engineering!.actions
      .flatMap((a) => a.inputs.map((input) => ({ action_id: a.id, ...input })))
      .map((input, i) => ({
        ...input,
        resolved_quantity: amounts[i] === "omitted" ? null : amounts[i],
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
const WRITTEN = [
  "80 g oats 30",
  "5 g walnuts and 5 g pecans 1/2 of total",
  "80 g oats (remainder)",
  "Soak bowl 60",
  "Soak bowl ",
];

test.each([true, false])(
  "actions and the yield follow the plan's scale beside what was written (complete: %s)",
  async (complete) => {
    const recipe = porridge(complete);
    saved = porridgePlan("2", ["60", "10", "100", "120", null]);
    const view = renderPanel(page({ recipe }));
    await loaded();
    for (const kitchen of [false, true]) {
      view.rerender(page({ recipe, kitchen }));
      expect(inputs()).toEqual([
        WRITTEN[0] + "Plan: 60 g",
        WRITTEN[1] + "Plan: 10 g",
        WRITTEN[2] + "Plan: 100 g",
        WRITTEN[3] + "Plan: 120 g",
        WRITTEN[4],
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

const OWN =
  "Porridge — 500 gPlan: Not worked out, because its amounts do not all change alike";
const plain = ["30", "5", "50", "60", null];
test.each<[string, CookPlanView, Array<string | null>, string]>([
  [
    "at the recipe's own size",
    porridgePlan("1", plain),
    ["", "", "", ""],
    "Porridge — 500 g",
  ],
  [
    "with the cook's own factor for the oats",
    porridgePlan("2", ["90", "10", "150", "120", null], {
      oats0: {
        scale_factor: "3",
        display: "240 g",
      },
    }),
    ["Plan: 90 g", "Plan: 10 g", "Plan: 150 g", "Plan: 120 g"],
    OWN,
  ],
  [
    "with oats that stay as written, by the cook or the recipe",
    porridgePlan("2", ["30", "10", "50", "120", null], {
      oats0: {
        scale_factor: "1",
        display: "80 g",
      },
    }),
    ["", "Plan: 10 g", "Plan: 50 g", "Plan: 120 g"],
    OWN,
  ],
  [
    "without the oats",
    porridgePlan("1", ["omitted", "5", "omitted", "60", null], {
      oats0: { included: false },
    }),
    ["Plan: Omitted", "", "Plan: Omitted", ""],
    OWN,
  ],
  [
    "without one of two foods",
    porridgePlan("1", ["30", null, "50", "60", null], {
      nuts0: { included: false },
    }),
    ["", "Plan: amount unknown", "", ""],
    OWN,
  ],
  [
    "with a substitute of another strength",
    porridgePlan("1", plain, {
      oats0: {
        food: "millet",
        display: "120 g",
        scale_factor: "3/2",
        selection: { substitute: "millet", substitution_factor: "3/2" },
      },
    }),
    [
      "Plan: 45 g millet (substitute)",
      "",
      "Plan: 75 g millet (substitute)",
      "",
    ],
    OWN,
  ],
  [
    "with a like-for-like substitute",
    porridgePlan("2", ["60", "10", "100", "120", null], {
      oats0: { food: "millet", selection: { substitute: "millet" } },
    }),
    [
      "Plan: 60 g millet (substitute)",
      "Plan: 10 g",
      "Plan: 100 g millet (substitute)",
      "Plan: 120 g",
    ],
    "Porridge — 500 gPlan: 1000 g",
  ],
  [
    "with an alternative that has its own amount",
    porridgePlan("1", plain, {
      oats0: {
        food: "rye",
        display: "60 g",
        selection: { choice_id: "oats01" },
      },
    }),
    ["Plan: rye, amount unknown", "", "Plan: rye, amount unknown", ""],
    OWN,
  ],
  [
    "with an alternative of the same amount",
    porridgePlan("1", plain, {
      oats0: {
        food: "barley",
        display: "80 g",
        selection: { choice_id: "oats02" },
      },
    }),
    ["Plan: 30 g barley", "", "Plan: 50 g barley", ""],
    "Porridge — 500 g",
  ],
  [
    "with a substitute for one of two foods",
    porridgePlan("1", plain, {
      nuts1: { food: "almonds", selection: { substitute: "almonds" } },
    }),
    ["", "Plan: 5 g, with almonds (substitute)", "", ""],
    "Porridge — 500 g",
  ],
  [
    "with a stronger substitute for one of two foods",
    porridgePlan("1", plain, {
      nuts1: {
        food: "almonds",
        scale_factor: "2",
        selection: { substitute: "almonds", substitution_factor: "2" },
      },
    }),
    ["", "Plan: amount unknown, with almonds (substitute)", "", ""],
    OWN,
  ],
])(
  "a plan %s reads true at every action and yield",
  async (_, next, notes, made) => {
    saved = next;
    renderPanel(page({ recipe: porridge() }));
    await loaded();
    expect(inputs()).toEqual(WRITTEN.map((text, i) => text + (notes[i] ?? "")));
    expect(yields()[0]).toBe(made);
  },
);

test("a yield is not scaled past a result the recipe always takes the same of", async () => {
  const recipe = porridge();
  const share = recipe.document.engineering!.actions[1].inputs[1];
  share.scale_mode = "fixed";
  saved = porridgePlan("2", ["60", "10", "100", "60", null]);
  renderPanel(page({ recipe }));
  await loaded();
  expect(inputs()[3]).toBe(WRITTEN[3]);
  expect(yields()[0]).toBe(OWN);
});

test("actions follow a preview at once, and never a plan for an earlier revision", async () => {
  const recipe = porridge();
  saved = {
    ...porridgePlan("2", ["60", "10", "100", "120", null]),
    revision_id: "rev0",
  };
  const view = renderPanel(page({ recipe }));
  await screen.findByText(/^Your saved plan is for an earlier revision/);
  expect(inputs()).toEqual(WRITTEN);
  expect(yields()[0]).toBe("Porridge — 500 g");
  view.rerender(
    page({ recipe, plan: porridgePlan("3", ["90", "15", "150", "180", null]) }),
  );
  await waitFor(() => expect(inputs()[0]).toBe(WRITTEN[0] + "Plan: 90 g"));
  expect(yields()[0]).toBe("Porridge — 500 gPlan: 1500 g");
});
