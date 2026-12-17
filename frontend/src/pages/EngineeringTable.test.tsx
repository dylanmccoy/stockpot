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
