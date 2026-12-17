import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { makeQueryClient } from "../test/helpers";
import { server } from "../test/server";
import { describe, expect, it } from "vitest";
import { sampleRecipe } from "../test/handlers";
import type { RecipeActionRead } from "../types";
import {
  MealEngineeringReference,
  MealEngineeringTable,
  type MealReferenceDish,
} from "./MealEngineeringTable";

const action = (label: string, ingredient: number): RecipeActionRead => ({
  label,
  ingredient_ids: [ingredient],
  mentions: [],
  allocations: [],
  input_step_ids: [],
  prerequisite_step_ids: [],
  repair_needs: [],
  output_name: null,
  output_quantity: null,
  output_unit: null,
  equipment: [],
  temperature: null,
  active_minutes: null,
  passive_minutes: null,
  batch_count: 1,
});

function dish(title: string, quantity: number): MealReferenceDish {
  const ingredient = {
    ...sampleRecipe.ingredients[0],
    id: 10,
    item: "Butter",
    quantity,
    unit: "g",
  };
  const recipe = {
    ...sampleRecipe,
    title,
    ingredients: [ingredient],
    steps: ["Melt butter"],
    step_ids: [20],
    step_actions: [action("Melt butter", 10)],
    structure_complete: true,
  };
  return {
    key: title,
    title,
    portions: 4,
    recipe,
    resolved: recipe,
    href: "/recipes/1",
  };
}

function renderReference(element: React.ReactElement) {
  return render(element, { wrapper: MemoryRouter });
}

describe("meal engineering reference", () => {
  it("shows a continuous table with distinct dish references and effective quantities", () => {
    renderReference(
      <MealEngineeringTable
        name="Steak dinner"
        dishes={[dish("Steak", 30), dish("Potatoes", 100)]}
      />,
    );
    const table = screen.getByRole("table", {
      name: /meal engineering table/i,
    });
    expect(within(table).getByText(/Steak · 4 portions/)).toBeInTheDocument();
    expect(
      within(table).getByText(/Potatoes · 4 portions/),
    ).toBeInTheDocument();
    expect(within(table).getByText("30 g")).toBeInTheDocument();
    expect(within(table).getByText("100 g")).toBeInTheDocument();
    expect(screen.getByText(/Common serving point/)).toBeInTheDocument();
  });

  it("groups dishes and preserves traditional instructions for unstructured dishes", async () => {
    const plain = dish("Sauce", 5);
    plain.recipe = { ...plain.recipe, structure_complete: false };
    plain.resolved = { ...plain.resolved, steps: ["Simmer sauce"] };
    renderReference(
      <MealEngineeringTable
        name="Dinner"
        dishes={[dish("Steak", 30), plain]}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Group dishes" }));
    await userEvent.click(screen.getByText("Sauce · 4 portions"));
    expect(screen.getByText("Simmer sauce")).toBeVisible();
    expect(
      screen.getByRole("link", { name: /traditional instructions or repair/i }),
    ).toHaveAttribute("href", "/recipes/1");
    await userEvent.click(screen.getByRole("button", { name: "Full table" }));
    expect(
      screen.getByRole("table", { name: /meal engineering table/i }),
    ).toBeInTheDocument();
  });
});

describe("dish references", () => {
  it("navigates between a scaled reserve and its use without mixing dishes", async () => {
    const steak = dish("Steak", 30);
    const reserve = {
      ...action("Reserve butter", 10),
      output_name: "Reserved butter",
      output_quantity: 150,
      output_unit: "g",
    };
    const use = {
      ...action("Finish sauce", 10),
      ingredient_ids: [],
      input_step_ids: [20],
      allocations: [
        {
          source: "result" as const,
          source_id: 20,
          mode: "amount" as const,
          amount: 150,
          unit: "g",
        },
      ],
    };
    steak.resolved = {
      ...steak.resolved,
      steps: ["Reserve butter", "Finish sauce"],
      step_ids: [20, 21],
      step_actions: [reserve, use],
    };
    renderReference(
      <MealEngineeringTable
        name="Dinner"
        dishes={[steak, dish("Potatoes", 100)]}
      />,
    );
    expect(
      screen.getByText("Produces Reserved butter · 150 g"),
    ).toBeInTheDocument();
    expect(screen.getByText("Reserved butter · 150 g")).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Uses [D1-1] · Reserve butter" }),
    );
    expect(screen.getByRole("button", { name: "[D1-1]" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "[D1-2] · Finish sauce" }),
    );
    expect(screen.getByRole("button", { name: "[D1-2]" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Clear reference" }),
    );
  });
});

it("keeps other dishes and the grouped view available while one dish resolves", async () => {
  const first = dish("Steak", 30);
  const second = dish("Potatoes", 100);
  second.recipe = { ...second.recipe, id: 2 };
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.post("/api/recipes/1/resolve", () =>
      HttpResponse.json(first.resolved),
    ),
    http.post("/api/recipes/2/resolve", async () => {
      await waiting;
      return HttpResponse.json(second.resolved);
    }),
  );
  const input = (value: MealReferenceDish) => ({
    ...value,
    multiplier: 1,
    selections: {},
  });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <MemoryRouter>
        <MealEngineeringReference
          name="Dinner"
          dishes={[input(first), input(second)]}
          servingTime=""
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByText("Loading Potatoes…")).toBeInTheDocument();
  expect(await screen.findByText("30 g")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Group dishes" }));
  await userEvent.click(
    screen.getByText("Steak · 4 portions", { exact: true }),
  );
  release();
  expect(await screen.findByText("100 g")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Group dishes" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});
