import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { server } from "../test/server";
import { sampleRecipe } from "../test/handlers";
import { makeQueryClient } from "../test/helpers";
import { ToastProvider } from "../components";
import { AuthContext } from "../auth/context";
import type { MealCreate, MealRead, RecipeRead } from "../types";
import Meals from "./Meals";

function recipe(overrides: Partial<RecipeRead>): RecipeRead {
  return { ...sampleRecipe, ...overrides };
}

function renderMeals(userId = 1) {
  const authValue = {
    user: {
      id: userId,
      username: `cook-${userId}`,
      created_at: sampleRecipe.created_at,
    },
    status: "authenticated" as const,
    login: async () => undefined,
    register: async () => undefined,
    logout: async () => undefined,
  };
  return render(
    <QueryClientProvider client={makeQueryClient()}>
      <MemoryRouter initialEntries={["/meals"]}>
        <AuthContext.Provider value={authValue}>
          <ToastProvider>
            <Meals />
          </ToastProvider>
        </AuthContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  window.sessionStorage.clear();
});

describe("Meals", () => {
  it("keeps a one-off run local until explicitly saved and scales dishes proportionally", async () => {
    const steak = recipe({ id: 1, title: "Steaks", servings: 4 });
    const potatoes = recipe({ id: 2, title: "Potatoes", servings: 4 });
    const asparagus = recipe({ id: 3, title: "Asparagus", servings: 4 });
    let createBody: MealCreate | undefined;
    server.use(
      http.get("/api/recipes", () =>
        HttpResponse.json([steak, potatoes, asparagus]),
      ),
      http.get("/api/meals", () => HttpResponse.json([])),
      http.post("/api/meals", async ({ request }) => {
        createBody = (await request.json()) as MealCreate;
        return HttpResponse.json({} as MealRead, { status: 201 });
      }),
    );
    renderMeals();

    await userEvent.click(
      await screen.findByRole("button", { name: "Start one-off meal" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Add dish" }));
    const selectors = screen.getAllByLabelText(/^Dish /);
    await userEvent.selectOptions(selectors[0], "1");
    await userEvent.selectOptions(selectors[1], "2");
    await userEvent.click(screen.getByRole("button", { name: "Add dish" }));
    const updatedSelectors = screen.getAllByLabelText(/^Dish /);
    await userEvent.selectOptions(updatedSelectors[2], "3");

    const portions = screen.getAllByLabelText("Portions");
    await userEvent.clear(portions[0]);
    await userEvent.type(portions[0], "4");
    await userEvent.clear(portions[1]);
    await userEvent.type(portions[1], "6");
    await userEvent.click(
      screen.getAllByRole("checkbox", { name: "Include this run" })[2],
    );

    await userEvent.clear(screen.getByLabelText("Whole-meal multiplier"));
    await userEvent.type(screen.getByLabelText("Whole-meal multiplier"), "2");

    expect(screen.getByText("Effective portions: 12")).toBeInTheDocument();
    expect(
      screen.getAllByRole("link", {
        name: "Open traditional recipe at this scale",
      })[1],
    ).toHaveAttribute("href", "/recipes/2?multiplier=3");
    expect(screen.getByText("Omitted: Asparagus")).toBeInTheDocument();
    expect(createBody).toBeUndefined();

    await userEvent.click(
      screen.getByRole("button", { name: "Save as new named meal" }),
    );
    expect(await screen.findByText("Meal saved.")).toBeInTheDocument();
    expect(createBody).toEqual({
      name: "Tonight's dinner",
      dishes: [
        {
          recipe_id: 1,
          recipe_created_at: steak.created_at,
          portions: 8,
          base_servings: 4,
          base_servings_manual: false,
          included: true,
        },
        {
          recipe_id: 2,
          recipe_created_at: potatoes.created_at,
          portions: 12,
          base_servings: 4,
          base_servings_manual: false,
          included: true,
        },
        {
          recipe_id: 3,
          recipe_created_at: asparagus.created_at,
          portions: 8,
          base_servings: 4,
          base_servings_manual: false,
          included: false,
        },
      ],
    });
  });

  it("supports replacing and reordering dishes in a one-off plan", async () => {
    const steak = recipe({ id: 1, title: "Steaks", servings: 4 });
    const potatoes = recipe({ id: 2, title: "Potatoes", servings: 4 });
    const asparagus = recipe({ id: 3, title: "Asparagus", servings: 4 });
    server.use(
      http.get("/api/recipes", () =>
        HttpResponse.json([steak, potatoes, asparagus]),
      ),
      http.get("/api/meals", () => HttpResponse.json([])),
    );
    renderMeals();
    await userEvent.click(
      await screen.findByRole("button", { name: "Start one-off meal" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Add dish" }));
    let selectors = screen.getAllByLabelText(/^Dish /);
    await userEvent.selectOptions(selectors[0], "1");
    await userEvent.selectOptions(selectors[1], "2");

    await userEvent.click(
      screen.getAllByRole("button", { name: "Move up" })[1],
    );
    selectors = screen.getAllByLabelText(/^Dish /);
    expect(selectors[0]).toHaveValue("2");
    expect(selectors[1]).toHaveValue("1");

    await userEvent.selectOptions(selectors[0], "3");
    expect(selectors[0]).toHaveValue("3");
    expect(screen.getByText("Included: Asparagus")).toBeInTheDocument();
  });

  it("flags an incompatible saved reference and prevents reuse until repaired", async () => {
    const noYield = recipe({ id: 9, title: "Sauce", servings: null });
    const saved: MealRead = {
      id: 5,
      name: "Dinner",
      created_at: sampleRecipe.created_at,
      updated_at: sampleRecipe.updated_at,
      created_by: sampleRecipe.created_by,
      dishes: [
        {
          position: 0,
          recipe_id: 9,
          recipe_created_at: noYield.created_at,
          reference_title: "Sauce",
          portions: 2,
          base_servings: 4,
          base_servings_manual: false,
          included: true,
          selections: {},
          choices_incompatible: false,
          status: "incompatible",
          recipe: noYield,
        },
      ],
    };
    server.use(
      http.get("/api/recipes", () => HttpResponse.json([noYield])),
      http.get("/api/meals", () => HttpResponse.json([saved])),
    );
    renderMeals();
    await userEvent.click(
      await screen.findByRole("button", { name: "Dinner" }),
    );
    expect(
      await screen.findByText(
        "Recipe yield changed. Enter its serving basis before reuse.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
    expect(
      screen.queryByRole("link", {
        name: "Open traditional recipe at this scale",
      }),
    ).not.toBeInTheDocument();

    await userEvent.clear(screen.getByLabelText("Recipe serving basis"));
    await userEvent.type(screen.getByLabelText("Recipe serving basis"), "4");
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
    expect(
      screen.getByRole("link", {
        name: "Open traditional recipe at this scale",
      }),
    ).toHaveAttribute("href", "/recipes/9?multiplier=0.5");
  });

  it("restores this member’s draft after navigation and keeps it private to their account", async () => {
    const steak = recipe({ id: 1, title: "Steaks", servings: 4 });
    server.use(
      http.get("/api/recipes", () => HttpResponse.json([steak])),
      http.get("/api/meals", () => HttpResponse.json([])),
    );
    let view = renderMeals(41);
    await userEvent.click(
      await screen.findByRole("button", { name: "Start one-off meal" }),
    );
    await userEvent.selectOptions(screen.getByLabelText("Dish 1"), "1");
    await userEvent.clear(screen.getByLabelText("Portions"));
    await userEvent.type(screen.getByLabelText("Portions"), "6");
    await userEvent.clear(screen.getByLabelText("Whole-meal multiplier"));
    await userEvent.type(screen.getByLabelText("Whole-meal multiplier"), "2");
    expect(
      await screen.findByText("Effective portions: 12"),
    ).toBeInTheDocument();
    expect(window.sessionStorage.getItem("recipe.meals.run.41")).toContain(
      '"recipeId":1',
    );

    view.unmount();
    view = renderMeals(41);
    expect(
      await screen.findByText("Effective portions: 12"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Portions")).toHaveValue(6);

    await userEvent.click(
      screen.getByRole("button", { name: "Discard changes" }),
    );
    expect(screen.getByLabelText("Dish 1")).toHaveValue("");
    expect(screen.getByLabelText("Portions")).toHaveValue(1);
    expect(
      screen.queryByText("Effective portions: 12"),
    ).not.toBeInTheDocument();

    view.unmount();
    renderMeals(42);
    await userEvent.click(
      await screen.findByRole("button", { name: "Start one-off meal" }),
    );
    expect(screen.getByLabelText("Dish 1")).toHaveValue("");
    expect(screen.getByLabelText("Portions")).toHaveValue(1);
    expect(
      screen.queryByText("Effective portions: 12"),
    ).not.toBeInTheDocument();
  });

  it("keeps restored dish keys unique when adding, editing and removing dishes", async () => {
    const steak = recipe({ id: 1, title: "Steaks", servings: 4 });
    const potatoes = recipe({ id: 2, title: "Potatoes", servings: 4 });
    server.use(
      http.get("/api/recipes", () => HttpResponse.json([steak, potatoes])),
      http.get("/api/meals", () => HttpResponse.json([])),
    );
    const first = renderMeals();
    await userEvent.click(
      await screen.findByRole("button", { name: "Start one-off meal" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Add dish" }));
    const selectors = screen.getAllByLabelText(/^Dish /);
    await userEvent.selectOptions(selectors[0], "1");
    await userEvent.selectOptions(selectors[1], "2");
    first.unmount();

    renderMeals();
    await screen.findByRole("button", { name: "Start one-off meal" });
    await userEvent.click(screen.getByRole("button", { name: "Add dish" }));
    const restoredSelectors = screen.getAllByLabelText(/^Dish /);
    expect(restoredSelectors).toHaveLength(3);
    await userEvent.clear(screen.getAllByLabelText("Portions")[1]);
    await userEvent.type(screen.getAllByLabelText("Portions")[1], "7");
    expect(screen.getAllByLabelText("Portions")[0]).toHaveValue(4);
    expect(screen.getAllByLabelText("Portions")[1]).toHaveValue(7);
    expect(screen.getAllByLabelText("Portions")[2]).toHaveValue(1);
    await userEvent.click(screen.getAllByRole("button", { name: "Remove" })[0]);
    expect(screen.getAllByLabelText(/^Dish /)).toHaveLength(2);
    expect(screen.getAllByLabelText("Portions")[0]).toHaveValue(7);
    expect(screen.getAllByLabelText("Portions")[1]).toHaveValue(1);
  });

  it("offers the current recipe with a placeholder when a saved ID was reused", async () => {
    const replacement = recipe({
      id: 9,
      title: "Replacement sauce",
      created_at: "2026-01-02T00:00:00+00:00",
    });
    const saved: MealRead = {
      id: 5,
      name: "Dinner",
      created_at: sampleRecipe.created_at,
      updated_at: sampleRecipe.updated_at,
      created_by: sampleRecipe.created_by,
      dishes: [
        {
          position: 0,
          recipe_id: 9,
          recipe_created_at: "2026-01-01T00:00:00+00:00",
          reference_title: "Original sauce",
          portions: 2,
          base_servings: 2,
          base_servings_manual: false,
          included: true,
          selections: {},
          choices_incompatible: false,
          status: "missing",
          recipe: null,
        },
      ],
    };
    server.use(
      http.get("/api/recipes", () => HttpResponse.json([replacement])),
      http.get("/api/meals", () => HttpResponse.json([saved])),
    );
    renderMeals();
    await userEvent.click(
      await screen.findByRole("button", { name: "Dinner" }),
    );
    const selector = screen.getByLabelText("Dish 1");
    expect(selector).toHaveValue("");
    expect(
      screen.getByRole("option", {
        name: "Saved recipe was replaced; choose the current recipe",
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("link", {
        name: "Open traditional recipe at this scale",
      }),
    ).not.toBeInTheDocument();

    await userEvent.selectOptions(selector, "9");
    expect(selector).toHaveValue("9");
    expect(screen.getByText("Included: Replacement sauce")).toBeInTheDocument();
    expect(
      screen.getByRole("link", {
        name: "Open traditional recipe at this scale",
      }),
    ).toBeInTheDocument();
  });

  it("preserves manual yield repairs by occurrence when a saved meal is renamed", async () => {
    const noYield = recipe({ id: 9, title: "Sauce", servings: null });
    const saved: MealRead = {
      id: 5,
      name: "Dinner",
      created_at: sampleRecipe.created_at,
      updated_at: sampleRecipe.updated_at,
      created_by: sampleRecipe.created_by,
      dishes: [
        {
          position: 0,
          recipe_id: 9,
          recipe_created_at: noYield.created_at,
          reference_title: "Sauce",
          portions: 2,
          base_servings: 4,
          base_servings_manual: true,
          included: true,
          selections: {},
          choices_incompatible: false,
          status: "ready",
          recipe: noYield,
        },
        {
          position: 1,
          recipe_id: 9,
          recipe_created_at: noYield.created_at,
          reference_title: "Sauce",
          portions: 3,
          base_servings: 4,
          base_servings_manual: false,
          included: true,
          selections: {},
          choices_incompatible: false,
          status: "incompatible",
          recipe: noYield,
        },
      ],
    };
    let updateBody: MealCreate | undefined;
    server.use(
      http.get("/api/recipes", () => HttpResponse.json([noYield])),
      http.get("/api/meals", () => HttpResponse.json([saved])),
      http.put("/api/meals/:id", async ({ request }) => {
        updateBody = (await request.json()) as MealCreate;
        return HttpResponse.json(saved);
      }),
    );
    renderMeals();
    await userEvent.click(
      await screen.findByRole("button", { name: "Dinner" }),
    );
    expect(
      screen.getByText(
        "Recipe yield changed. Enter its serving basis before reuse.",
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByLabelText("Recipe serving basis")).toHaveLength(1);
    await userEvent.clear(screen.getByLabelText("Recipe serving basis"));
    await userEvent.type(screen.getByLabelText("Recipe serving basis"), "5");
    await userEvent.clear(screen.getByLabelText("Meal name"));
    await userEvent.type(screen.getByLabelText("Meal name"), "Renamed");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(updateBody).toBeDefined());
    expect(updateBody!.dishes.map((dish) => dish.base_servings_manual)).toEqual(
      [true, true],
    );
    expect(updateBody!.dishes.map((dish) => dish.base_servings)).toEqual([
      4, 5,
    ]);
  });

  it("hides cooking links for omitted dishes, all-omitted runs, and invalid scales", async () => {
    const steak = recipe({ id: 1, title: "Steaks", servings: 4 });
    server.use(
      http.get("/api/recipes", () => HttpResponse.json([steak])),
      http.get("/api/meals", () => HttpResponse.json([])),
    );
    renderMeals();
    await userEvent.click(
      await screen.findByRole("button", { name: "Start one-off meal" }),
    );
    await userEvent.selectOptions(screen.getByLabelText("Dish 1"), "1");
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Include this run" }),
    );
    expect(
      screen.queryByRole("link", {
        name: "Open traditional recipe at this scale",
      }),
    ).not.toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("checkbox", { name: "Include this run" }),
    );
    await userEvent.clear(screen.getByLabelText("Whole-meal multiplier"));
    await userEvent.type(screen.getByLabelText("Whole-meal multiplier"), "0");
    expect(
      screen.queryByRole("link", {
        name: "Open traditional recipe at this scale",
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Save as new named meal" }),
    ).toBeDisabled();
  });
});

it("checks the current meal on demand and creates a grocery list without saving the meal", async () => {
  const steak = recipe({ id: 11, title: "Steak", servings: 4 });
  let checked: unknown;
  let grocery: unknown;
  server.use(
    http.get("/api/recipes", () => HttpResponse.json([steak])),
    http.get("/api/meals", () => HttpResponse.json([])),
    http.post("/api/meals/requirements", async ({ request }) => {
      checked = await request.json();
      return HttpResponse.json({
        requirements: [
          {
            normalized_name: "butter",
            item: "Butter",
            unit: "g",
            need: 130,
            have: 100,
            short: 30,
            status: "short",
            nettable: true,
            display_unit: "g",
            display_need: 130,
            display_have: 100,
            display_short: 30,
            sources: [
              {
                dish_position: 0,
                dish_title: "Steak",
                ingredient_id: 1,
                quantity: 130,
                unit: "g",
              },
            ],
          },
        ],
      });
    }),
    http.post("/api/meals/grocery", async ({ request }) => {
      grocery = await request.json();
      return HttpResponse.json({ id: 7 }, { status: 201 });
    }),
  );
  renderMeals();
  await userEvent.click(
    await screen.findByRole("button", { name: "Start one-off meal" }),
  );
  await userEvent.selectOptions(screen.getByLabelText("Dish 1"), "11");
  expect(checked).toBeUndefined();
  await userEvent.click(
    screen.getByRole("button", { name: "Check availability" }),
  );
  expect(await screen.findByText(/Short 30 g/)).toBeInTheDocument();
  expect(screen.getByLabelText("Sources for Butter")).toHaveTextContent(
    "Steak",
  );
  expect(checked).toMatchObject({ dishes: [{ recipe_id: 11, portions: 4 }] });
  await userEvent.click(
    screen.getByRole("button", { name: "Create grocery list" }),
  );
  expect(
    await screen.findByRole("link", { name: "Open created grocery list" }),
  ).toHaveAttribute("href", "/groceries/7");
  expect(grocery).toMatchObject({ dishes: [{ recipe_id: 11, portions: 4 }] });
  await userEvent.click(
    screen.getByRole("button", { name: "Start one-off meal" }),
  );
  expect(
    screen.queryByRole("link", { name: "Open created grocery list" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Check availability" }),
  ).toBeInTheDocument();
});

it("checks included dishes when an omitted saved recipe is missing", async () => {
  const steak = recipe({ id: 1, title: "Steak", servings: 4 });
  const saved: MealRead = {
    id: 8,
    name: "Dinner",
    created_at: steak.created_at,
    updated_at: steak.created_at,
    created_by: steak.created_by,
    dishes: [
      {
        position: 0,
        recipe_id: 1,
        recipe_created_at: steak.created_at,
        reference_title: "Steak",
        portions: 4,
        base_servings: 4,
        base_servings_manual: false,
        included: true,
        selections: {},
        choices_incompatible: false,
        status: "ready",
        recipe: steak,
      },
      {
        position: 1,
        recipe_id: 99,
        recipe_created_at: steak.created_at,
        reference_title: "Missing sauce",
        portions: 2,
        base_servings: 2,
        base_servings_manual: false,
        included: true,
        selections: {},
        choices_incompatible: false,
        status: "missing",
        recipe: null,
      },
    ],
  };
  let plan: unknown;
  server.use(
    http.get("/api/recipes", () => HttpResponse.json([steak])),
    http.get("/api/meals", () => HttpResponse.json([saved])),
    http.post("/api/meals/requirements", async ({ request }) => {
      plan = await request.json();
      return HttpResponse.json({ requirements: [] });
    }),
  );
  renderMeals();
  await userEvent.click(await screen.findByRole("button", { name: "Dinner" }));
  expect(
    screen.getByRole("button", { name: "Check availability" }),
  ).toBeDisabled();
  await userEvent.click(
    screen.getAllByRole("checkbox", { name: "Include this run" })[1],
  );
  expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await userEvent.click(
    screen.getByRole("button", { name: "Check availability" }),
  );
  expect(
    await screen.findByText("No ingredients in the included dishes."),
  ).toBeInTheDocument();
  expect(plan).toMatchObject({
    dishes: [
      { recipe_id: 1, included: true },
      { recipe_id: 99, included: false, portions: null },
    ],
  });
});

it("clears invalid serving repairs from omitted dishes in stock checks", async () => {
  const steak = recipe({ id: 1, title: "Steak", servings: 4 });
  const sauce = recipe({ id: 2, title: "Sauce", servings: null });
  const saved: MealRead = {
    id: 8,
    name: "Dinner",
    created_at: steak.created_at,
    updated_at: steak.created_at,
    created_by: steak.created_by,
    dishes: [
      {
        position: 0,
        recipe_id: 1,
        recipe_created_at: steak.created_at,
        reference_title: "Steak",
        portions: 4,
        base_servings: 4,
        base_servings_manual: false,
        included: true,
        selections: {},
        choices_incompatible: false,
        status: "ready",
        recipe: steak,
      },
      {
        position: 1,
        recipe_id: 2,
        recipe_created_at: sauce.created_at,
        reference_title: "Sauce",
        portions: 2,
        base_servings: 4,
        base_servings_manual: false,
        included: true,
        selections: {},
        choices_incompatible: false,
        status: "incompatible",
        recipe: sauce,
      },
    ],
  };
  let plan: unknown;
  server.use(
    http.get("/api/recipes", () => HttpResponse.json([steak, sauce])),
    http.get("/api/meals", () => HttpResponse.json([saved])),
    http.post("/api/meals/requirements", async ({ request }) => {
      plan = await request.json();
      return HttpResponse.json({ requirements: [] });
    }),
  );
  renderMeals();
  await userEvent.click(await screen.findByRole("button", { name: "Dinner" }));
  await userEvent.clear(screen.getByLabelText("Recipe serving basis"));
  await userEvent.click(
    screen.getAllByRole("checkbox", { name: "Include this run" })[1],
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Check availability" }),
  );
  expect(
    await screen.findByText("No ingredients in the included dishes."),
  ).toBeInTheDocument();
  expect(plan).toMatchObject({
    dishes: [
      { recipe_id: 1, included: true },
      {
        recipe_id: 2,
        included: false,
        portions: null,
        base_servings: null,
        base_servings_manual: false,
      },
    ],
  });
});

it("associates invalid guided serving dates with the date field", async () => {
  server.use(
    http.get("/api/recipes", () =>
      HttpResponse.json([recipe({ id: 1, title: "Steak", servings: 4 })]),
    ),
    http.get("/api/meals", () => HttpResponse.json([])),
  );
  renderMeals();
  await userEvent.click(
    await screen.findByRole("button", { name: "Start one-off meal" }),
  );
  await userEvent.selectOptions(screen.getByLabelText(/^Dish /), "1");
  await userEvent.click(
    screen.getByRole("button", { name: "Plan guided meal" }),
  );
  await userEvent.selectOptions(
    screen.getByLabelText("Schedule meal from"),
    "ready_by",
  );
  const date = screen.getByLabelText("Meal ready by date and time");
  fireEvent.change(date, { target: { value: "2099-01-01T18:30" } });
  await userEvent.click(
    screen.getByRole("button", { name: "Start guided meal" }),
  );
  expect(
    await screen.findByText("Choose a valid serving date within a year."),
  ).toBeInTheDocument();
  expect(date).toHaveAttribute("aria-invalid", "true");
  expect(date).toHaveAttribute("aria-describedby");
});
