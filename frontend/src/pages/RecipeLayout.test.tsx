import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecipeLayout } from "./RecipeLayout";
import { sampleRecipe } from "../test/handlers";
import { scaledQuantityLabel } from "./RecipeDetail";
import type { RecipeActionRead } from "../types";

const action = (
  label: string,
  fields: Partial<RecipeActionRead> = {},
): RecipeActionRead => ({
  label,
  mentions: [],
  allocations: [],
  repair_needs: [],
  batch_count: 1,
  output_quantity: null,
  output_unit: null,
  output_name: null,
  input_step_ids: [],
  prerequisite_step_ids: [],
  ingredient_ids: [],
  equipment: [],
  temperature: null,
  active_minutes: null,
  passive_minutes: null,
  ...fields,
});
const recipe = {
  ...sampleRecipe,
  title: "Pancakes",
  ingredients: [
    {
      ...sampleRecipe.ingredients[0],
      id: 10,
      item: "Flour",
      quantity: 100,
      unit: "g",
    },
  ],
  steps: ["Whisk the flour thoroughly.", "Rest the batter for ten minutes."],
  step_ids: [20, 30],
  step_actions: [
    action("Whisk", { ingredient_ids: [10], output_name: "Batter" }),
    action("Rest", {
      input_step_ids: [20],
      passive_minutes: 10,
      equipment: ["Bowl"],
    }),
  ],
};

function viewport(narrow: boolean) {
  const listeners = new Set<() => void>();
  const media = {
    matches: narrow,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  };
  vi.stubGlobal("matchMedia", () => media);
  return (value: boolean) => {
    act(() => {
      media.matches = value;
      listeners.forEach((fn) => fn());
    });
  };
}
afterEach(() => vi.unstubAllGlobals());

describe("recipe layout", () => {
  it("adapts to resizing and respects a manual layout while retaining the selection", async () => {
    const resize = viewport(false);
    const user = userEvent.setup();
    render(
      <RecipeLayout
        recipe={recipe}
        multiplier={2}
        quantityLabel={scaledQuantityLabel}
      />,
    );
    expect(
      screen.getByRole("table", { name: /engineering table/i }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Trace Flour" }));
    resize(true);
    const stages = screen.getByRole("region", { name: "Vertical stages" });
    expect(within(stages).getAllByText(/200 g/).length).toBeGreaterThan(0);
    expect(within(stages).getAllByText(/Batter/).length).toBeGreaterThan(0);
    expect(within(stages).getByText(/10 min/)).toBeVisible();
    expect(within(stages).getByText(/Bowl/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Table" }));
    resize(false);
    resize(true);
    expect(
      screen.getByRole("table", { name: /engineering table/i }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Trace Flour" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(screen.getByRole("button", { name: "Auto" }));
    expect(
      screen.getByRole("region", { name: "Vertical stages" }),
    ).toBeVisible();
    await user.click(screen.getAllByText("Full instruction")[1]);
    expect(screen.getByText("Rest the batter for ten minutes.")).toBeVisible();
  });

  it("shows allocated inputs and restores keyboard focus after tracing a result", async () => {
    viewport(true);
    const user = userEvent.setup();
    const divided = {
      ...recipe,
      step_actions: [
        action("Whisk", {
          ingredient_ids: [10],
          output_name: "Batter",
          allocations: [
            {
              source: "ingredient",
              source_id: 10,
              mode: "amount",
              amount: 25,
              unit: "g",
            },
          ],
        }),
        recipe.step_actions[1],
      ],
    };
    render(
      <RecipeLayout
        recipe={divided}
        multiplier={2}
        quantityLabel={scaledQuantityLabel}
      />,
    );
    const stage = screen
      .getByRole("button", { name: "Details for Whisk" })
      .closest("li")!;
    expect(stage).toHaveTextContent("Flour 50 g");
    expect(stage).not.toHaveTextContent("Flour 200 g");
    const result = screen.getAllByRole("button", { name: "Batter" })[0];
    await user.click(result);
    const panel = screen.getByRole("region", { name: "Action details" });
    expect(
      within(panel).getByRole("heading", { name: "Batter" }),
    ).toHaveFocus();
    await user.click(
      within(panel).getByRole("button", { name: "Clear selection" }),
    );
    expect(result).toHaveFocus();
  });
});
