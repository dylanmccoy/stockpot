import { act, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { sampleRecipe } from "../test/handlers";
import type { RecipeActionRead } from "../types";
import { RecipePrintSheet, printResolvedRecipe } from "./RecipePrintSheet";

const mix: RecipeActionRead = {
  label: "Mix",
  ingredient_ids: [10],
  input_step_ids: [],
  prerequisite_step_ids: [],
  mentions: [],
  allocations: [],
  repair_needs: [],
  output_name: "Batter",
  output_quantity: null,
  output_unit: null,
  equipment: ["Bowl"],
  temperature: null,
  active_minutes: 5,
  passive_minutes: null,
  batch_count: 1,
};
const recipe = {
  ...sampleRecipe,
  title: "Pancakes",
  notes: "Serve warm",
  ingredients: [
    {
      ...sampleRecipe.ingredients[0],
      id: 10,
      item: "Flour",
      quantity: 100,
      unit: "g",
    },
  ],
  steps: ["Mix the flour thoroughly", "Cook the batter"],
  step_ids: [20, 21],
  step_actions: [
    mix,
    { ...mix, label: "Cook", ingredient_ids: [], input_step_ids: [20] },
  ],
};

describe("print orientation", () => {
  const printed = (sheetRecipe: typeof recipe) => {
    render(
      <RecipePrintSheet
        sheets={[{ recipe: sheetRecipe, multiplier: 1, format: "engineering" }]}
      />,
    );
    act(() => {
      window.dispatchEvent(new Event("beforeprint"));
    });
    return document.querySelector("[data-print-sheet]")!;
  };

  it("prints a wide engineering table in landscape", () => {
    const wide = { ...recipe, step_actions: [mix, mix, mix] };
    expect(printed(wide)).toHaveAttribute("data-orientation", "landscape");
  });

  it("keeps a short engineering table portrait", () => {
    expect(printed(recipe)).toHaveAttribute("data-orientation", "portrait");
  });
});

describe("print sheets", () => {
  it("includes scaled quantities and full traditional instructions", () => {
    render(
      <RecipePrintSheet
        sheets={[{ recipe, multiplier: 2, format: "traditional" }]}
      />,
    );
    act(() => {
      window.dispatchEvent(new Event("beforeprint"));
    });
    const sheet = document.querySelector("[data-print-sheet]")!;
    expect(sheet).toHaveTextContent("200 g");
    expect(sheet).toHaveTextContent("Mix the flour thoroughly");
    expect(sheet).toHaveTextContent("Serve warm");
    expect(sheet.querySelector("button")).toBeNull();
  });

  it("includes engineering references, metadata and all meal dishes", () => {
    render(
      <RecipePrintSheet
        title="Breakfast"
        sheets={[
          { recipe, multiplier: 2, format: "engineering" },
          {
            recipe: { ...recipe, title: "Second dish" },
            multiplier: 1,
            format: "engineering",
            dishNumber: 3,
            servings: 6,
          },
        ]}
      />,
    );
    act(() => {
      window.dispatchEvent(new Event("beforeprint"));
    });
    const sheet = document.querySelector("[data-print-sheet]")!;
    expect(sheet).toHaveTextContent("[D1-1]");
    expect(sheet).toHaveTextContent("[D3-1]");
    expect(sheet).toHaveTextContent("Uses Batter");
    expect(sheet).toHaveTextContent("5 min active");
    expect(sheet).toHaveTextContent("Second dish");
    expect(sheet).toHaveTextContent("Servings 6");
    expect(sheet.querySelectorAll("thead")).toHaveLength(2);
    expect(sheet.querySelector("button")).toBeNull();
  });
});

it("scales remaining balances with the resolved source quantity", () => {
  const original = {
    ...recipe,
    allocation_balances: [
      {
        step_id: 20,
        source: "ingredient" as const,
        source_id: 10,
        remaining: 25,
        unit: "g",
      },
      {
        step_id: 99,
        source: "ingredient" as const,
        source_id: 10,
        remaining: 10,
        unit: "g",
      },
    ],
  };
  const resolved = {
    ...recipe,
    ingredients: [{ ...recipe.ingredients[0], quantity: 150 }],
  };
  expect(printResolvedRecipe(original, resolved).allocation_balances).toEqual([
    {
      step_id: 20,
      source: "ingredient",
      source_id: 10,
      remaining: 37.5,
      unit: "g",
    },
  ]);
});

it("keeps the resolved unit on a substituted ingredient balance", () => {
  const original = {
    ...recipe,
    allocation_balances: [
      {
        step_id: 20,
        source: "ingredient" as const,
        source_id: 10,
        remaining: 25,
        unit: "g",
      },
    ],
  };
  const resolved = {
    ...recipe,
    ingredients: [{ ...recipe.ingredients[0], quantity: 1.5, unit: "cup" }],
  };
  expect(printResolvedRecipe(original, resolved).allocation_balances).toEqual([
    {
      step_id: 20,
      source: "ingredient",
      source_id: 10,
      remaining: 0.375,
      unit: "cup",
    },
  ]);
});
