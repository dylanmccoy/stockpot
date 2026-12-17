import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { RecipeActionRead, RecipeRead } from "../types";
import { EngineeringTable } from "./EngineeringTable";
import { scaledQuantityLabel } from "./RecipeDetail";

const action = (
  label: string,
  fields: Partial<RecipeActionRead> = {},
): RecipeActionRead => ({
  label,
  batch_count: 1,
  mentions: [],
  repair_needs: [],
  allocations: [],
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
const ingredient = (id: number, item: string) => ({
  id,
  item,
  position: id - 1,
  quantity: 150,
  unit: "ml",
  note: null,
  raw_text: null,
  normalized_name: item.toLowerCase(),
});
const recipe = {
  ingredients: [ingredient(1, "Pasta water"), ingredient(2, "Stock")],
  steps: [
    "Reserve pasta water.",
    "Reserve stock.",
    "Emulsify sauce.",
    "Finish sauce.",
    "Make gravy.",
    "Serve gravy.",
    "Plate pasta.",
  ],
  step_ids: [10, 20, 30, 40, 50, 60, 70],
  step_actions: [
    action("Reserve water", {
      ingredient_ids: [1],
      output_name: "Reserved water",
      output_quantity: 150,
      output_unit: "ml",
    }),
    action("Reserve stock", {
      ingredient_ids: [2],
      output_name: "Reserved stock",
    }),
    action("Emulsify", { input_step_ids: [10], output_name: "Sauce" }),
    action("Finish sauce", { input_step_ids: [30] }),
    action("Make gravy", { input_step_ids: [20], output_name: "Gravy" }),
    action("Serve gravy", { input_step_ids: [50] }),
    action("Plate pasta", { input_step_ids: [30] }),
  ],
} as RecipeRead;

describe("ingredient tracing", () => {
  it("highlights every downstream branch and clears when an unrelated action is selected", async () => {
    const user = userEvent.setup();
    render(
      <EngineeringTable
        recipe={recipe}
        multiplier={2}
        quantityLabel={scaledQuantityLabel}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Trace Pasta water" }));
    expect(
      screen.getByRole("button", { name: "Trace Pasta water" }),
    ).toHaveAttribute("aria-pressed", "true");
    for (const label of [
      "Reserve water",
      "Emulsify",
      "Finish sauce",
      "Plate pasta",
    ]) {
      expect(
        screen
          .getByRole("button", { name: "Details for " + label })
          .closest("td"),
      ).toHaveAttribute("data-traced", "true");
    }
    expect(
      screen
        .getByRole("button", { name: "Details for Make gravy" })
        .closest("td"),
    ).not.toHaveAttribute("data-traced", "true");
    await user.click(
      screen.getByRole("button", { name: "Details for Make gravy" }),
    );
    expect(
      screen.getByRole("button", { name: "Trace Pasta water" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(
      within(screen.getByRole("region", { name: "Action details" })).getByText(
        "Make gravy.",
      ),
    ).toBeInTheDocument();
  });

  it("pairs independent reserves and supports keyboard navigation at scaled amounts", async () => {
    const user = userEvent.setup();
    render(
      <EngineeringTable
        recipe={recipe}
        multiplier={2}
        quantityLabel={scaledQuantityLabel}
      />,
    );
    const water = screen.getByRole("button", {
      name: /^Reserved water \[A\]$/,
    });
    const stock = screen.getByRole("button", {
      name: /^Reserved stock \[B\]$/,
    });
    water.focus();
    await user.keyboard("{Enter}");
    expect(water).toHaveAttribute("aria-pressed", "true");
    expect(stock).toHaveAttribute("aria-pressed", "false");
    const panel = screen.getByRole("region", { name: "Action details" });
    await user.click(within(panel).getByRole("button", { name: /Emulsify/ }));
    expect(within(panel).getByText("Emulsify sauce.")).toBeInTheDocument();
    expect(screen.getAllByText(/300 ml/).length).toBeGreaterThan(0);
    await user.click(
      within(panel).getByRole("button", { name: "Clear selection" }),
    );
    expect(
      screen.queryByRole("region", { name: "Action details" }),
    ).not.toBeInTheDocument();
  });
  it("keeps the same pair at both scales and restores the initiating control", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <EngineeringTable
        recipe={recipe}
        multiplier={1}
        quantityLabel={scaledQuantityLabel}
      />,
    );
    const source = screen.getByRole("button", { name: "Reserved water [A]" });
    const use = screen.getByRole("button", {
      name: "Trace use of Reserved water [A]",
    });
    expect(source.closest("td")).toHaveTextContent("150 ml");
    await user.click(use);
    expect(source).toHaveAttribute("aria-pressed", "true");
    expect(use).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("heading", { name: "Reserve water" }),
    ).toHaveFocus();
    rerender(
      <EngineeringTable
        recipe={recipe}
        multiplier={2}
        quantityLabel={scaledQuantityLabel}
      />,
    );
    expect(source.closest("td")).toHaveTextContent("300 ml");
    expect(source).toHaveAttribute("aria-pressed", "true");
    expect(use).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(use).toHaveFocus();
  });

  it("distinguishes references in separate dishes", () => {
    render(
      <EngineeringTable
        recipe={recipe}
        multiplier={1}
        quantityLabel={scaledQuantityLabel}
        referenceScope="2"
      />,
    );
    expect(
      screen.getByRole("button", { name: "Reserved water [2-A]" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Trace use of Reserved water [2-A]" }),
    ).toBeInTheDocument();
  });
  it("marks a single-use reserved result named by the author", () => {
    const named = {
      ...recipe,
      step_actions: recipe.step_actions.map((step, index) =>
        index === 0 && step
          ? {
              ...step,
              label: "Set aside water",
              output_name: "Reserved pasta water",
            }
          : step,
      ),
    };
    render(
      <EngineeringTable
        recipe={named}
        multiplier={1}
        quantityLabel={scaledQuantityLabel}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Reserved pasta water [A]" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Trace use of Reserved pasta water [A]",
      }),
    ).toBeInTheDocument();
  });
});
