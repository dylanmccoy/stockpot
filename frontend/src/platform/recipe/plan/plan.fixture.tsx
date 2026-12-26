/** Pasta and its cooking plan on a small server, for tests of “Change what I use”. */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { vi } from "vitest";
import type { Recipe } from "../../api";
import { refuse, renderPanel, serve } from "../../fakeServer";
import type { Mode } from "../../mode";
import type { PlanSelection } from "../../PlanBatches";
import type { AmountsOnPage } from "../useAmounts";
import { ChangeWhatIUse } from "./ChangeWhatIUse";
import type { Work } from "./choices";
import { useChoices } from "./useChoices";

export const pasta: Recipe = {
  ...{ id: "pasta", revision_id: "rev1", number: 1 },
  document: {
    ...{ version: 1, title: "Pasta", servings: 4 },
    ingredients: [],
    steps: [],
  },
};
export const picked = (choice_id: string): PlanSelection => ({
  ...{ choice_id, included: true, inclusion_explicit: false, explicit: false },
  ...{ substitute: null, substitution_factor: "1" },
  ...{ scale_mode: "normal", custom_factor: "1" },
  ...{ stock_food_id: null, measurement_context: "" },
});
const STOCK = [
  { food_id: "food:olive-oil", food: "olive oil", choice_id: "oil" },
  { food_id: "food:margarine", food: "margarine", choice_id: "butter" },
];

/** What the server makes of these choices: butter is out, and the rest is there. */
export function planOfWork(
  work: Partial<Work> & { component_choices?: unknown[] } = {},
  over: Record<string, unknown> = {},
) {
  const { scale = "1", checked = [] } = work;
  const selections = work.selections ?? {
    fat: picked("butter"),
    parsley: picked("parsley"),
  };
  const { fat, parsley } = selections;
  const by = Number(scale.split("/")[0]) / Number(scale.split("/")[1] ?? 1);
  const food =
    fat.substitute ??
    STOCK.find((each) => each.food_id === fat.stock_food_id)?.food ??
    // Stock picks oil, because there is no butter.
    (!fat.explicit || fat.choice_id === "oil" ? "olive oil" : "butter");
  const status = fat.substitute
    ? "unsure"
    : food === "butter"
      ? "missing"
      : "had";
  const amount = fat.scale_mode === "fixed" ? 100 : 100 * by;
  const line = (id: string, over: Record<string, unknown>) => ({
    ...{ batch_id: null, requirement_id: id, picked: false },
    ...over,
  });
  const need = (
    id: string,
    foods: Array<[id: string, food: string]>,
    display: string,
  ) => ({
    ...{ id, ingredient_id: "line-" + id, original: display + " " + id },
    choices: foods.map(([id, food]) => ({ id, food, food_id: "food:" + food })),
    ...{ food: foods[0][1], display, optional: id === "parsley" },
    ...{ included: selections[id].included, explicit: false },
    ...{ estimated: false, practical: null, details: [] },
    ...{ selection: selections[id], recipe_scaling: false },
  });
  const named = [{ name: food, text: food, remarks: [] }];
  const missing = status === "missing" ? named : [];
  const unsure = status === "unsure" ? named : [];
  return {
    ...{ version: 0, revision_id: "rev1", current_revision: "rev1" },
    ...{ scale, yield_scale: scale, selections, checked },
    component_choices: work.component_choices ?? [],
    requirements: [
      need(
        "fat",
        [
          ["butter", "butter"],
          ["oil", "olive oil"],
        ],
        amount + " g",
      ),
      need("parsley", [["parsley", "parsley"]], by + " tbsp"),
    ],
    ...{ adjustments: [], steps: [], unresolved: [], uses: [], batches: [] },
    ...{ prepared_stock: [], expansion: { complete: true, problem: null } },
    checklist: {
      ingredients: [{ id: "line-fat", text: "100 g butter or olive oil" }],
      steps: [{ id: "fry", text: "Fry it" }],
    },
    stock: "",
    stock_check: {
      rows: [
        {
          ...{ requirement_id: "fat", food, food_id: null, unit: "g" },
          ...{ needed: null, allocated: null, shortfall: null },
          ...{ approximate: false, stock_detail: [] },
          options: [
            ...STOCK.map((each) => ({
              ...each,
              ...{ status: "available", available: true },
            })),
            {
              ...{ choice_id: "butter", food_id: "food:butter" },
              ...{ food: "butter", status: "out", available: false },
            },
          ],
        },
      ],
      search_limited: false,
    },
    summary: {
      status: missing.length ? "missing" : unsure.length ? "unsure" : "ready",
      ...{ missing, missing_count: missing.length },
      ...{ unsure, unsure_count: unsure.length, food_count: 2 },
      lines: [
        line("fat", { food, status, display: amount + " g" }),
        line("parsley", {
          food: "parsley",
          status: parsley.included ? "had" : "left_out",
          display: by + " tbsp",
        }),
      ],
    },
    ...over,
  };
}
export type FakePlan = ReturnType<typeof planOfWork>;

export const PLAN = "/recipes/pasta/cooking-plan";
type Handler = (body: Record<string, unknown>) => unknown;
/**
 * The plan of one person on the server. `now` is what is saved. Set it to act as another device.
 * `over` adds to every reply, such as linked recipes, and `routes` replaces an answer.
 */
export function planServer({
  now = planOfWork(),
  over = {},
  routes = {},
}: {
  now?: FakePlan;
  over?: Record<string, unknown>;
  routes?: Record<string, Handler>;
} = {}) {
  const server = { now: { ...now, ...over } as FakePlan };
  const stale = (body: Record<string, unknown>) =>
    body.version !== server.now.version &&
    refuse(409, { code: "cooking_plan_changed", message: "It changed." });
  const calls = serve({
    ["GET " + PLAN]: () => server.now,
    ["POST " + PLAN + "/preview"]: (body: Record<string, unknown>) =>
      stale(body) ||
      planOfWork(body as Partial<Work>, {
        ...over,
        version: server.now.version,
      }),
    ["PUT " + PLAN]: (body: Record<string, unknown>) =>
      stale(body) ||
      (server.now = planOfWork(body as Partial<Work>, {
        ...over,
        version: server.now.version + 1,
      })),
    ["DELETE " + PLAN]: (body: Record<string, unknown>) =>
      stale(body) || ((server.now = planOfWork({}, over)), {}),
    ...routes,
  });
  return Object.assign(server, { calls });
}

function Section({
  recipe,
  cooking,
  at,
  onReload,
}: {
  recipe: Recipe;
  cooking: boolean;
  at: string;
  onReload: () => void;
}) {
  const choices = useChoices(recipe, onReload);
  const [asked, change] = useState(at);
  return (
    <>
      <output aria-label="Servings on the page">{asked}</output>
      <button onClick={() => change("2")}>Twice as much</button>
      <ChangeWhatIUse
        {...{ recipe, choices, cooking, open: true }}
        amounts={{ asked, change } as unknown as AmountsOnPage}
      />
    </>
  );
}
/** Shows the section for Pasta, in chef mode unless told otherwise. */
export async function openSection({
  recipe = pasta,
  cooking = false,
  at = "1",
  mode = "chef" as Mode,
} = {}) {
  const onReload = vi.fn();
  const view = renderPanel(
    <Section {...{ recipe, cooking, at, onReload }} />,
    vi.fn(),
    mode,
  );
  await waitFor(() =>
    screen.getByRole("region", { name: "Ingredients to use" }),
  );
  return { ...view, onReload, user: userEvent.setup() };
}
export const row = (name: string | RegExp) =>
  screen.getByRole("button", { name });
export const save = () => screen.getByRole("button", { name: "Save" });
export const answer = () =>
  within(screen.getByRole("status", { name: "With these choices" }));
