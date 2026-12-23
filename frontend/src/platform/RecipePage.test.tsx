import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { Recipe } from "./api";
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
      expect(linked().getAllByText(/^Plan:/)).toHaveLength(2);
      // The plan has no yield for the recipe itself.
      expect(linked().getByText("Tray — 500 g")).toBeVisible();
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
