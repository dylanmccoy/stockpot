import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { RecipeActionRead, RecipeRead } from "../types";
import { EngineeringTable } from "./EngineeringTable";
import { scaledQuantityLabel } from "./RecipeDetail";

const action = (
  label: string,
  fields: Partial<RecipeActionRead> = {},
): RecipeActionRead => ({
  label,
  mentions: [],
  batch_count: 1,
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
const recipe = {
  ingredients: [
    {
      id: 1,
      position: 0,
      item: "Flour",
      quantity: 100,
      unit: "g",
      note: null,
      raw_text: null,
      normalized_name: "flour",
    },
    {
      id: 2,
      position: 1,
      item: "Egg",
      quantity: 2,
      unit: null,
      note: null,
      raw_text: null,
      normalized_name: "egg",
    },
    {
      id: 3,
      position: 2,
      item: "Milk",
      quantity: 150,
      unit: "ml",
      note: null,
      raw_text: null,
      normalized_name: "milk",
    },
  ],
  steps: [
    "Mix flour.",
    "Beat eggs and milk.",
    "Fold mixtures.",
    "Rest batter.",
  ],
  step_ids: [11, 12, 13, 14],
  step_actions: [
    action("Mix dry", { ingredient_ids: [1], output_name: "Dry mixture" }),
    action("Beat wet", { ingredient_ids: [2, 3], output_name: "Wet mixture" }),
    action("Fold", {
      input_step_ids: [11, 12],
      output_name: "Batter",
      active_minutes: 2,
    }),
    action("Rest", { input_step_ids: [13], passive_minutes: 10 }),
  ],
} as RecipeRead;

describe("engineering table", () => {
  it("shows parallel preparation, contiguous merged actions and explicit rests", () => {
    render(
      <EngineeringTable
        recipe={recipe}
        multiplier={2}
        quantityLabel={scaledQuantityLabel}
      />,
    );
    const table = screen.getByRole("table", { name: /engineering table/i });
    expect(within(table).getByText("200 g")).toBeInTheDocument();
    expect(within(table).getByText("Mix dry")).toBeInTheDocument();
    expect(within(table).getByText("Beat wet")).toBeInTheDocument();
    expect(within(table).getByText("Fold")).toBeInTheDocument();
    expect(within(table).getByText("Rest")).toBeInTheDocument();
    expect(within(table).getByText(/10 min/)).toBeInTheDocument();
    expect(within(table).getAllByText(/Rest/).length).toBeGreaterThan(0);
    expect(within(table).getByText("Fold").closest("td")).toHaveAttribute(
      "rowspan",
      "3",
    );
  });

  it("arranges inputs and uses references for unavoidable split merges", () => {
    const separated = {
      ...recipe,
      steps: [
        "Mix flour and egg.",
        "Mix egg and milk.",
        "Combine flour and milk.",
      ],
      step_ids: [11, 12, 13],
      step_actions: [
        action("Mix flour and egg", { ingredient_ids: [1, 2] }),
        action("Mix egg and milk", { ingredient_ids: [2, 3] }),
        action("Combine flour and milk", { ingredient_ids: [1, 3] }),
      ],
    };
    render(
      <EngineeringTable
        recipe={separated}
        multiplier={1}
        quantityLabel={scaledQuantityLabel}
      />,
    );
    expect(screen.getByText("See [3]")).toBeInTheDocument();
    expect(screen.getByText("Combine flour and milk [3]")).toBeInTheDocument();
  });

  it("scales measured and proportional portions and labels remainders", () => {
    const divided = {
      ...recipe,
      step_actions: [
        action("Mix dry", {
          ingredient_ids: [1],
          output_name: "Dry",
          output_quantity: 100,
          output_unit: "g",
          allocations: [
            {
              source: "ingredient",
              source_id: 1,
              mode: "amount",
              amount: 40,
              unit: "g",
            },
          ],
        }),
        action("Beat wet", {
          ingredient_ids: [2, 3],
          allocations: [
            {
              source: "ingredient",
              source_id: 3,
              mode: "proportion",
              amount: 0.5,
              unit: null,
            },
          ],
        }),
        action("Fold", {
          input_step_ids: [11],
          allocations: [
            {
              source: "result",
              source_id: 11,
              mode: "remainder",
              amount: null,
              unit: null,
            },
          ],
        }),
        null,
      ],
    } as RecipeRead;
    render(
      <EngineeringTable
        recipe={divided}
        multiplier={2}
        quantityLabel={scaledQuantityLabel}
      />,
    );
    expect(screen.getByText("Flour: 80 g")).toBeInTheDocument();
    expect(screen.getByText("Milk: 150 ml")).toBeInTheDocument();
    expect(screen.getByText("Dry: Remainder")).toBeInTheDocument();
  });

  it("keeps explicitly divided ingredients parallel and shows scaled balances", () => {
    const divided = {
      ...recipe,
      steps: ["Use some flour.", "Use remaining flour."],
      step_ids: [11, 12],
      step_actions: [
        action("Mix first portion", {
          ingredient_ids: [1],
          allocations: [
            {
              source: "ingredient",
              source_id: 1,
              mode: "amount",
              amount: 40,
              unit: "",
            },
          ],
        }),
        action("Mix remainder", {
          ingredient_ids: [1],
          allocations: [
            {
              source: "ingredient",
              source_id: 1,
              mode: "remainder",
              amount: null,
              unit: null,
            },
          ],
        }),
      ],
      allocation_balances: [
        {
          step_id: 11,
          source: "ingredient",
          source_id: 1,
          remaining: 60,
          unit: "g",
        },
        {
          step_id: 12,
          source: "ingredient",
          source_id: 1,
          remaining: 0,
          unit: "g",
        },
      ],
    } as RecipeRead;
    render(
      <EngineeringTable
        recipe={divided}
        multiplier={2}
        quantityLabel={scaledQuantityLabel}
      />,
    );
    expect(
      screen.getByRole("columnheader", { name: "Stage 1" }),
    ).toHaveAttribute("colspan", "2");
    expect(screen.getByText("Flour: 80 g")).toBeInTheDocument();
    expect(screen.getByText("Flour: 120 g remaining")).toBeInTheDocument();
  });

  it("formats draft percentages and classifies the action before ingredient descriptions", () => {
    const draft = {
      ...recipe,
      ingredients: recipe.ingredients.map((row) =>
        row.id === 1 ? { ...row, quantity: null } : row,
      ),
      steps: ["Fold in cooled butter."],
      step_ids: [11],
      step_actions: [
        action("Fold in cooled butter", {
          ingredient_ids: [1],
          allocations: [
            {
              source: "ingredient",
              source_id: 1,
              mode: "proportion",
              amount: 0.287,
              unit: null,
            },
          ],
        }),
      ],
    } as RecipeRead;
    render(
      <EngineeringTable
        recipe={draft}
        multiplier={1}
        quantityLabel={scaledQuantityLabel}
      />,
    );
    expect(screen.getByText("Flour: 28.7%")).toBeInTheDocument();
    const cell = screen.getByText("Fold in cooled butter").closest("td")!;
    expect(within(cell).getByText("Combining")).toBeInTheDocument();
  });

  it("groups feasible merges into contiguous rows", () => {
    const grouped = {
      ...recipe,
      steps: ["Mix all.", "Use flour and milk."],
      step_ids: [11, 12],
      step_actions: [
        action("Mix all", { ingredient_ids: [1, 2, 3] }),
        action("Use flour and milk", { ingredient_ids: [1, 3] }),
      ],
    } as RecipeRead;
    render(
      <EngineeringTable
        recipe={grouped}
        multiplier={1}
        quantityLabel={scaledQuantityLabel}
      />,
    );
    expect(
      screen.getByText("Use flour and milk").closest("td"),
    ).toHaveAttribute("rowspan", "2");
    expect(screen.queryByText(/See \[/)).not.toBeInTheDocument();
  });

  it("renders repeated branching and merging without revisiting every path", () => {
    const count = 38;
    const ids = Array.from({ length: count }, (_, i) => i + 1);
    const branching = {
      ...recipe,
      steps: ids.map((id) => `Mix ${id}.`),
      step_ids: ids,
      step_actions: ids.map((id, i) =>
        action(`Mix ${id}`, {
          ingredient_ids: i === 0 ? [1] : [],
          input_step_ids: i === 0 ? [] : ids.slice(Math.max(0, i - 2), i),
          output_name: `Mixture ${id}`,
        }),
      ),
    } as RecipeRead;
    render(
      <EngineeringTable
        recipe={branching}
        multiplier={1}
        quantityLabel={scaledQuantityLabel}
      />,
    );
    expect(screen.getByText("Mix 38")).toBeInTheDocument();
  });

  it("keeps independent consumers of the same result in one stage", () => {
    const branched = {
      ...recipe,
      steps: ["Mix flour.", "Cook half.", "Rest half."],
      step_ids: [11, 12, 13],
      step_actions: [
        action("Mix", { ingredient_ids: [1], output_name: "Batter" }),
        action("Cook", { input_step_ids: [11] }),
        action("Let batter stand", {
          input_step_ids: [11],
          passive_minutes: 10,
        }),
      ],
    };
    render(
      <EngineeringTable
        recipe={branched}
        multiplier={1}
        quantityLabel={scaledQuantityLabel}
      />,
    );
    expect(
      screen.getByRole("columnheader", { name: "Stage 2" }),
    ).toHaveAttribute("colspan", "2");
    expect(screen.getByText("Resting")).toBeInTheDocument();
  });
});
