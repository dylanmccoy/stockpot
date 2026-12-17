import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { sampleRecipe } from "../test/handlers";
import type { RecipeActionRead } from "../types";
import { MealEngineeringTable, type MealReferenceDish } from "./MealEngineeringTable";

const action = (label: string, ingredient: number): RecipeActionRead => ({
  label, ingredient_ids: [ingredient], mentions: [], allocations: [],
  input_step_ids: [], prerequisite_step_ids: [], repair_needs: [],
  output_name: null, output_quantity: null, output_unit: null,
  equipment: [], temperature: null, active_minutes: null, passive_minutes: null,
  batch_count: 1,
});

function dish(title: string, quantity: number): MealReferenceDish {
  const ingredient = { ...sampleRecipe.ingredients[0], id: 10, item: "Butter", quantity, unit: "g" };
  const recipe = { ...sampleRecipe, title, ingredients: [ingredient],
    steps: ["Melt butter"], step_ids: [20], step_actions: [action("Melt butter", 10)],
    structure_complete: true };
  return { key: title, title, portions: 4, recipe, resolved: recipe, href: "/recipes/1" };
}

describe("meal engineering reference", () => {
  it("shows a continuous table with distinct dish references and effective quantities", () => {
    render(<MealEngineeringTable name="Steak dinner" dishes={[dish("Steak", 30), dish("Potatoes", 100)]} />);
    const table = screen.getByRole("table", { name: /meal engineering table/i });
    expect(within(table).getByText(/Steak · 4 portions/)).toBeInTheDocument();
    expect(within(table).getByText(/Potatoes · 4 portions/)).toBeInTheDocument();
    expect(within(table).getByText("30 g")).toBeInTheDocument();
    expect(within(table).getByText("100 g")).toBeInTheDocument();
    expect(screen.getByText(/Common serving point/)).toBeInTheDocument();
  });

  it("groups dishes and preserves traditional instructions for unstructured dishes", async () => {
    const plain = dish("Sauce", 5);
    plain.recipe = { ...plain.recipe, structure_complete: false };
    plain.resolved = { ...plain.resolved, steps: ["Simmer sauce"] };
    render(<MealEngineeringTable name="Dinner" dishes={[dish("Steak", 30), plain]} />);
    await userEvent.click(screen.getByRole("button", { name: "Group dishes" }));
    await userEvent.click(screen.getByText("Sauce · 4 portions"));
    expect(screen.getByText("Simmer sauce")).toBeVisible();
    expect(screen.getByRole("link", { name: /traditional instructions or repair/i })).toHaveAttribute("href", "/recipes/1");
    await userEvent.click(screen.getByRole("button", { name: "Full table" }));
    expect(screen.getByRole("table", { name: /meal engineering table/i })).toBeInTheDocument();
  });
});
