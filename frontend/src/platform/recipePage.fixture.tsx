/** The recipe page for tests, with the replies it always asks for. */
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, vi } from "vitest";
import type { Recipe, Reply } from "./api";
import { VisitProvider } from "./pages/visit";
import { RecipePage } from "./RecipePage";
import type { Summary } from "./recipe/useAmounts";

/** What stock says of a recipe. Without changes everything is there. */
export const summaryOf = (over: Partial<Summary> = {}): Summary => ({
  ...{ id: "r1", revision_id: "rev1", title: "Dinner", scale: "1" },
  ...{ servings: null, total_minutes: null, status: "ready", food_count: 1 },
  ...{ missing: [], missing_count: 0, unsure: [], unsure_count: 0 },
  ...{ clean_plates_count: 0, cooked_count: 0 },
  ...{ last_cooked_at: null, last_rating: null, drawing: null },
  plan_version: null,
  tags: [],
  picture: {
    ...{ kind: null, version: 0, drawing: null, photo: null },
    updated_at: null,
  },
  ...over,
});

/** A recipe that nobody works on a diagram of, on a server without a model. */
export const noDiagrams: Reply<"ReviewList"> = {
  engineering_conversions: [],
  local: { configured: false, reason: null, worker: { alive: false } },
};

let shown: Recipe | undefined;
let planVersion = 0;
/**
 * The reply about a cooking plan, from the parts that a test is about. Version 0 is what the server
 * says when nothing is saved.
 */
export function savedPlan(
  over: { version?: number; [field: string]: unknown } | object = {},
) {
  const parts = over as {
    requirements?: Array<{ id?: string; selection?: object }>;
    revision_id?: string;
    version?: number;
  };
  const { requirements = [], revision_id = "rev1" } = parts;
  planVersion = parts.version ?? 0;
  return {
    ...{ version: 0, scale: "1", checked: [], component_choices: [] },
    // The server knows the recipe on the page, also when the plan is for an earlier one.
    current_revision: shown?.revision_id ?? revision_id,
    selections: Object.fromEntries(
      requirements.map(({ id, selection }) => [id, selection]),
    ),
    ...{ adjustments: [], steps: [], unresolved: [], uses: [], batches: [] },
    ...{ prepared_stock: [], expansion: { complete: true, problem: null } },
    ...{ checklist: { ingredients: [], steps: [] }, stock: "" },
    stock_check: { rows: [], search_limited: false },
    summary: { ...summaryOf(), lines: [] },
    ...over,
    ...{ requirements, revision_id },
  };
}
/** The page of a recipe, as `ViewRecipe` shows it. */
export function recipePage(
  over: Partial<Parameters<typeof RecipePage>[0]> & { recipe: Recipe },
) {
  shown = over.recipe;
  const does = vi.fn();
  return (
    <VisitProvider key={over.recipe.id} signOut={does}>
      <RecipePage
        kitchen={false}
        onKitchen={does}
        onFinish={does}
        onChange={does}
        onTags={does}
        onReload={does}
        onOpen={does}
        onEdit={does}
        onConvert={does}
        onCheckDiagram={does}
        onPastCooks={does}
        onHistory={does}
        onInterchange={does}
        onImport={does}
        onImage={does}
        {...over}
      />
    </VisitProvider>
  );
}

/** What the page of the last `recipePage` asks besides its plan and preferences, or undefined. */
export function pageReply(path: string, body?: unknown): unknown {
  const scale = new URLSearchParams(path.split("?")[1]).get("scale") ?? "1";
  if (path.startsWith("/recipe-summaries/"))
    return summaryOf({
      ...{ id: shown!.id, revision_id: shown!.revision_id, scale },
      plan_version: path.includes("plan=true") ? planVersion : null,
    });
  if (path.startsWith(`/recipes/${shown!.id}?scale=`))
    return { ...shown, step_details: [] };
  if (path === `/recipes/${shown!.id}/engineering-conversions`)
    return noDiagrams;
  if (path === "/components/review")
    return {
      links: (body as { components: Array<{ id: string }> }).components.map(
        ({ id }) => ({ id, flags: [], reviewed: null, current: null }),
      ),
    };
  return undefined;
}

/** Waits until the page has its amounts and its controls. */
export async function pageOpened() {
  await waitFor(() => {
    expect(screen.getByRole("article")).not.toHaveClass("controls-later");
    expect(screen.queryByText("Looking at what you have…")).toBeNull();
  });
  await act(async () => {});
}
/** Chooses something in the “…” menu of the recipe on the page, once that is open. */
export async function fromMenu(name: string, user = userEvent.setup()) {
  await user.click(await screen.findByRole("button", { name: "More actions" }));
  await user.click(await screen.findByRole("menuitem", { name }));
}
export const tab = (name: "Recipe" | "Diagram") =>
  screen.getByRole("tab", { name });

/** The routes behind `pageReply` for a test that uses `serve`, at each scale that it asks for. */
export const pageRoutes = (...scales: string[]) =>
  Object.fromEntries([
    ["GET /recipes/r1/engineering-conversions", () => noDiagrams],
    [
      "POST /components/review",
      (body: unknown) => pageReply("/components/review", body),
    ],
    ...scales
      .map((scale) => "?scale=" + encodeURIComponent(scale))
      .flatMap((at) => [
        "/recipes/r1" + at,
        "/recipe-summaries/r1" + at,
        "/recipe-summaries/r1" + at + "&plan=true",
      ])
      .map((path) => ["GET " + path, () => pageReply(path)]),
  ]) as Record<string, unknown>;
