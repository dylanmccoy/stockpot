import { act, render, screen, within } from "@testing-library/react";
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

it("keeps the layout override and effective dish amounts when switching formats", async () => {
  renderReference(
    <MealEngineeringTable
      name="Dinner"
      dishes={[dish("Steak", 30), dish("Potatoes", 150)]}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Vertical" }));
  expect(
    screen.getAllByRole("heading", { name: "Vertical stages" }),
  ).toHaveLength(2);
  expect(screen.getByText("150 g · Butter")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Trace [D1-1]" }));
  await userEvent.click(screen.getByRole("button", { name: "Traditional" }));
  expect(screen.getAllByRole("heading", { name: "Instructions" })).toHaveLength(
    2,
  );
  expect(screen.getByText("[D2-1] · Melt butter")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Engineering" }));
  expect(screen.getByRole("button", { name: "Trace [D1-1]" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.getByRole("button", { name: "Vertical" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.getByText("150 g · Butter")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Table" }));
  expect(
    screen.getByRole("table", { name: /meal engineering table/i }),
  ).toBeInTheDocument();
});

it("provides kitchen controls for the whole meal and prints collapsed dishes", async () => {
  renderReference(
    <MealEngineeringTable
      name="Dinner"
      dishes={[dish("Steak", 30), { ...dish("Sauce", 10), number: 4 }]}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Group dishes" }));
  await userEvent.click(
    screen.getByRole("button", { name: "Kitchen reference" }),
  );
  const dialog = screen.getByRole("dialog", { name: "Dinner" });
  await userEvent.selectOptions(
    within(dialog).getByLabelText("Text size"),
    "large",
  );
  await userEvent.selectOptions(
    within(dialog).getByLabelText("Appearance"),
    "dark",
  );
  await userEvent.click(within(dialog).getByLabelText("Monochrome"));
  await userEvent.click(
    within(dialog).getByRole("button", { name: "Vertical" }),
  );
  expect(
    within(dialog).getAllByRole("heading", { name: "Vertical stages" }),
  ).toHaveLength(2);
  await userEvent.click(
    within(dialog).getByRole("button", { name: "Exit kitchen reference" }),
  );
  expect(screen.getByRole("button", { name: "Vertical" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

it("keeps whole ingredients beside allocated inputs and displays batches", async () => {
  const steak = dish("Steak", 30);
  const extra = {
    ...steak.resolved.ingredients[0],
    id: 11,
    item: "Salt",
    quantity: 5,
  };
  const mixed = {
    ...action("Season steak", 10),
    ingredient_ids: [10, 11],
    batch_count: 2,
    allocations: [
      {
        source: "ingredient" as const,
        source_id: 10,
        mode: "amount" as const,
        amount: 15,
        unit: "g",
      },
    ],
  };
  const recipe = {
    ...steak.recipe,
    ingredients: [...steak.resolved.ingredients, extra],
    step_actions: [mixed],
  };
  renderReference(
    <MealEngineeringTable
      name="Dinner"
      dishes={[{ ...steak, recipe, resolved: recipe }]}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Vertical" }));
  expect(
    within(screen.getByRole("list", { name: "Inputs" })).getByText(
      "Butter · 15 g",
    ),
  ).toBeInTheDocument();
  expect(
    within(screen.getByRole("list", { name: "Inputs" })).getByText(
      "Salt · 5 g",
    ),
  ).toBeInTheDocument();
  expect(screen.getByText("2 batches")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Traditional" }));
  expect(screen.getByText("Salt · 5 g")).toBeInTheDocument();
});

it("navigates handoffs within the kitchen table rather than the background", async () => {
  const steak = dish("Steak", 30);
  const recipe = {
    ...steak.recipe,
    steps: ["Reserve butter", "Finish sauce"],
    step_ids: [20, 21],
    step_actions: [
      { ...action("Reserve butter", 10), output_name: "Reserved butter" },
      {
        ...action("Finish sauce", 10),
        ingredient_ids: [],
        input_step_ids: [20],
      },
    ],
  };
  renderReference(
    <MealEngineeringTable
      name="Dinner"
      dishes={[{ ...steak, recipe, resolved: recipe }]}
    />,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Kitchen reference" }),
  );
  const dialog = screen.getByRole("dialog", { name: "Dinner" });
  await userEvent.click(within(dialog).getByLabelText("Monochrome"));
  await userEvent.click(
    within(dialog).getByRole("button", {
      name: "Uses [D1-1] · Reserve butter",
    }),
  );
  expect(within(dialog).getByRole("button", { name: "[D1-1]" })).toHaveFocus();
  expect(
    within(dialog).getAllByText("Full instruction").length,
  ).toBeGreaterThan(0);
});

it("restores the saved dish layout after switching formats", async () => {
  const steak = dish("Steak", 30);
  const recipe = {
    ...steak.recipe,
    ingredients: [
      ...steak.recipe.ingredients,
      { ...steak.recipe.ingredients[0], id: 11, item: "Salt", position: 1 },
    ],
  };
  const key = "recipe.diagram-layout." + recipe.id;
  localStorage.setItem(
    key,
    JSON.stringify({ rows: [11, 10], branches: [], widths: { 20: "wide" } }),
  );
  try {
    renderReference(
      <MealEngineeringTable
        name="Dinner"
        dishes={[{ ...steak, recipe, resolved: recipe }]}
      />,
    );
    const rows = screen
      .getAllByRole("rowheader")
      .filter((row) => row.getAttribute("scope") === "row");
    expect(rows[0]).toHaveTextContent("Salt");
    await userEvent.click(screen.getByRole("button", { name: "Traditional" }));
    await userEvent.click(screen.getByRole("button", { name: "Engineering" }));
    expect(
      screen
        .getAllByRole("rowheader")
        .filter((row) => row.getAttribute("scope") === "row")[0],
    ).toHaveTextContent("Salt");
  } finally {
    localStorage.removeItem(key);
  }
});

it("selects and follows handoffs in either direction in vertical view", async () => {
  const steak = dish("Steak", 30);
  const recipe = {
    ...steak.recipe,
    steps: ["Reserve butter", "Finish sauce"],
    step_ids: [20, 21],
    step_actions: [
      { ...action("Reserve butter", 10), output_name: "Reserved butter" },
      {
        ...action("Finish sauce", 10),
        ingredient_ids: [],
        input_step_ids: [20],
      },
    ],
  };
  renderReference(
    <MealEngineeringTable
      name="Dinner"
      dishes={[{ ...steak, recipe, resolved: recipe }]}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Vertical" }));
  await userEvent.click(
    screen.getByRole("link", { name: /\[D1-1\] · Reserved butter/ }),
  );
  expect(screen.getByRole("button", { name: "Trace [D1-1]" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await userEvent.click(screen.getByRole("link", { name: "[D1-2]" }));
  expect(screen.getByRole("button", { name: "Trace [D1-2]" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.getAllByText("In selected trace")).toHaveLength(2);
});

it("prints every dish, including ones grouped away on screen", async () => {
  renderReference(
    <MealEngineeringTable
      name="Dinner"
      dishes={[dish("Steak", 30), { ...dish("Sauce", 10), number: 4 }]}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Group dishes" }));
  act(() => {
    window.dispatchEvent(new Event("beforeprint"));
  });
  const sheet = document.querySelector("[data-print-sheet]")!;
  expect(sheet).toHaveTextContent("Steak");
  expect(sheet).toHaveTextContent("Sauce");
});
