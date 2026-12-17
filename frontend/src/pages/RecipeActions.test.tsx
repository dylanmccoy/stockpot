import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { server } from "../test/server";
import { makeQueryClient } from "../test/helpers";
import { ToastProvider } from "../components";
import { sampleRecipe } from "../test/handlers";
import RecipeForm from "./RecipeForm";

describe("structured recipe actions", () => {
  it("keeps ingredient options when remapping a structured link", async () => {
    const user = userEvent.setup();
    let body: unknown;
    server.use(
      http.post("/api/recipes", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(sampleRecipe, { status: 201 });
      }),
    );
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter>
          <ToastProvider>
            <RecipeForm mode="create" />
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await user.type(screen.getByLabelText(/^Title/), "Bread");
    await user.type(screen.getByLabelText("Item for ingredient 1"), "flour");
    await user.click(screen.getByRole("button", { name: "Add ingredient" }));
    await user.type(screen.getByLabelText("Item for ingredient 2"), "rye");
    const summary = screen.getByText(/Options for ingredient 2/);
    await user.click(summary);
    const options = within(summary.closest("details")!);
    await user.click(options.getByLabelText("Optional ingredient"));
    await user.click(options.getByRole("button", { name: "Add alternative" }));
    await user.type(
      options.getByLabelText("Alternative 1 item for ingredient 2"),
      "oat flour",
    );
    await user.click(screen.getByRole("button", { name: "Add step" }));
    await user.type(screen.getByLabelText("Step 1"), "Mix flour.");
    await user.click(screen.getByLabelText("Structure step 1"));
    await user.type(screen.getByLabelText("Action label for step 1"), "Mix");
    await user.click(
      screen.getByLabelText("Use flour (ingredient 1) for step 1"),
    );
    await user.click(
      screen.getByRole("button", { name: "Remove ingredient 1" }),
    );
    await user.selectOptions(
      screen.getByLabelText("Replacement for affected links"),
      screen.getByRole("option", { name: "rye (ingredient 2)" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Remap affected links" }),
    );
    await user.click(screen.getByRole("button", { name: "Save recipe" }));
    expect(body).toMatchObject({
      ingredients: [
        {
          item: "rye",
          optional: true,
          alternatives: [{ item: "oat flour" }],
        },
      ],
      steps: [{ action: { ingredient_positions: [0] } }],
    });
  });

  it("preserves measured portions when remapping a deleted result", async () => {
    const user = userEvent.setup();
    let body: unknown;
    server.use(
      http.post("/api/recipes", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(sampleRecipe, { status: 201 });
      }),
    );
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter>
          <ToastProvider>
            <RecipeForm mode="create" />
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await user.type(screen.getByLabelText(/^Title/), "Sauce");
    for (const n of [1, 2, 3]) {
      await user.click(screen.getByRole("button", { name: "Add step" }));
      await user.type(
        screen.getByLabelText(`Step ${n}`, { exact: true }),
        `Step ${n} instruction`,
      );
      await user.click(screen.getByLabelText(`Structure step ${n}`));
      await user.type(
        screen.getByLabelText(`Action label for step ${n}`),
        "Use",
      );
    }
    await user.type(
      screen.getByLabelText("Result name for step 1"),
      "First sauce",
    );
    await user.type(
      screen.getByLabelText("Result name for step 2"),
      "Second sauce",
    );
    await user.click(
      screen.getByLabelText("Use result First sauce from step 1 in step 3"),
    );
    await user.selectOptions(
      screen.getByLabelText("Portion of First sauce for step 3"),
      "amount",
    );
    await user.type(
      screen.getByLabelText("Portion amount of First sauce for step 3"),
      "25",
    );
    await user.type(
      screen.getByLabelText("Portion unit of First sauce for step 3"),
      "g",
    );
    await user.click(screen.getByRole("button", { name: "Remove step 1" }));
    await user.selectOptions(
      screen.getByLabelText("Replacement for affected links"),
      screen.getByRole("option", { name: /Second sauce/ }),
    );
    await user.click(
      screen.getByRole("button", { name: "Remap affected links" }),
    );
    await user.click(screen.getByRole("button", { name: "Save recipe" }));
    expect(body).toMatchObject({
      steps: [
        { text: "Step 2 instruction" },
        {
          text: "Step 3 instruction",
          action: {
            input_step_positions: [0],
            allocations: [
              {
                source: "result",
                source_position: 0,
                mode: "amount",
                amount: 25,
                unit: "g",
              },
            ],
          },
        },
      ],
    });
  });

  it("remaps shared ingredients by occurrence and saves unresolved links for repair", async () => {
    const user = userEvent.setup();
    let body: unknown;
    server.use(
      http.post("/api/recipes", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(sampleRecipe, { status: 201 });
      }),
    );
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter>
          <ToastProvider>
            <RecipeForm mode="create" />
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await user.type(screen.getByLabelText(/^Title/), "Bread");
    await user.type(screen.getByLabelText("Item for ingredient 1"), "flour");
    await user.click(screen.getByRole("button", { name: "Add ingredient" }));
    await user.type(screen.getByLabelText("Item for ingredient 2"), "rye");
    await user.click(screen.getByRole("button", { name: "Add step" }));
    await user.type(screen.getByLabelText("Step 1"), "Mix flour.");
    await user.click(screen.getByLabelText("Structure step 1"));
    await user.type(screen.getByLabelText("Action label for step 1"), "Mix");
    await user.click(
      screen.getByLabelText("Use flour (ingredient 1) for step 1"),
    );
    await user.selectOptions(
      screen.getByLabelText("Portion of flour for step 1"),
      "amount",
    );
    await user.type(
      screen.getByLabelText("Portion amount of flour for step 1"),
      "25",
    );
    await user.type(
      screen.getByLabelText("Portion unit of flour for step 1"),
      "g",
    );
    await user.click(
      screen.getByRole("button", { name: "Remove ingredient 1" }),
    );
    await user.selectOptions(
      screen.getByLabelText("Replacement for affected links"),
      screen.getByRole("option", { name: "rye (ingredient 2)" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Remap affected links" }),
    );
    expect(
      screen.getByLabelText("Use rye (ingredient 1) for step 1"),
    ).toBeChecked();
    expect(
      screen.getByLabelText("Portion amount of rye for step 1"),
    ).toHaveValue("25");
    expect(screen.getByLabelText("Portion unit of rye for step 1")).toHaveValue(
      "g",
    );
    await user.click(
      screen.getByRole("button", { name: "Remove ingredient 1" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Remove and mark for repair" }),
    );
    await user.click(screen.getByRole("button", { name: "Save recipe" }));
    expect(body).toMatchObject({
      steps: [
        {
          text: "Mix flour.",
          action: {
            ingredient_positions: [],
            repair_needs: ["Replace ingredient: rye"],
          },
        },
      ],
    });
  });

  it("lists consumers before deleting a named result and keeps repair needs after reload", async () => {
    const user = userEvent.setup();
    let body: unknown;
    server.use(
      http.post("/api/recipes", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(sampleRecipe, { status: 201 });
      }),
    );
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter>
          <ToastProvider>
            <RecipeForm mode="create" />
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await user.type(screen.getByLabelText(/^Title/), "Pancakes");
    await user.click(screen.getByRole("button", { name: "Add step" }));
    await user.type(screen.getByLabelText("Step 1"), "Mix dry.");
    await user.click(screen.getByLabelText("Structure step 1"));
    await user.type(screen.getByLabelText("Action label for step 1"), "Mix");
    await user.type(screen.getByLabelText("Result name for step 1"), "Dry mix");
    await user.click(screen.getByRole("button", { name: "Add step" }));
    await user.type(screen.getByLabelText("Step 2"), "Fold in dry mix.");
    await user.click(screen.getByLabelText("Structure step 2"));
    await user.type(screen.getByLabelText("Action label for step 2"), "Fold");
    await user.click(
      screen.getByLabelText("Use result Dry mix from step 1 in step 2"),
    );
    await user.click(screen.getByRole("button", { name: "Remove step 1" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "Step 2 — Fold in dry mix.",
    );
    await user.click(screen.getByRole("button", { name: "Cancel removal" }));
    await user.click(screen.getByRole("button", { name: "Remove step 1" }));
    await user.click(
      screen.getByRole("button", { name: "Remove and mark for repair" }),
    );
    expect(screen.getByText(/Repair needed/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save recipe" }));
    expect(body).toMatchObject({
      steps: [
        {
          text: "Fold in dry mix.",
          action: {
            input_step_positions: [],
            repair_needs: ["Replace result: Dry mix"],
          },
        },
      ],
    });
  });
  it("saves selected ingredients and timing separately from the full instruction", async () => {
    const user = userEvent.setup();
    let body: unknown;
    server.use(
      http.post("/api/recipes", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(sampleRecipe, { status: 201 });
      }),
    );
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter>
          <ToastProvider>
            <RecipeForm mode="create" />
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await user.type(screen.getByLabelText(/^Title/), "Bread");
    await user.type(screen.getByLabelText("Item for ingredient 1"), "flour");
    await user.click(screen.getByRole("button", { name: "Add ingredient" }));
    await user.type(screen.getByLabelText("Item for ingredient 2"), "water");
    await user.click(screen.getByRole("button", { name: "Add step" }));
    await user.type(screen.getByLabelText("Step 1"), "Mix until smooth.");
    await user.click(screen.getByLabelText("Structure step 1"));
    await user.type(screen.getByLabelText("Action label for step 1"), "Mix");
    await user.click(
      screen.getByLabelText("Use flour (ingredient 1) for step 1"),
    );
    await user.click(
      screen.getByLabelText("Use water (ingredient 2) for step 1"),
    );
    await user.type(screen.getByLabelText("Active minutes for step 1"), "0");
    await user.click(screen.getByRole("button", { name: "Save recipe" }));
    expect(body).toMatchObject({
      steps: [
        {
          text: "Mix until smooth.",
          action: {
            label: "Mix",
            ingredient_positions: [0, 1],
            active_minutes: 0,
            passive_minutes: null,
          },
        },
      ],
    });
  });
  it("saves measured portions and a remainder against one ingredient", async () => {
    const user = userEvent.setup();
    let body: unknown;
    server.use(
      http.post("/api/recipes", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(sampleRecipe, { status: 201 });
      }),
    );
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter>
          <ToastProvider>
            <RecipeForm mode="create" />
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await user.type(screen.getByLabelText(/^Title/), "Butter sauce");
    await user.type(screen.getByLabelText("Item for ingredient 1"), "butter");
    await user.type(screen.getByLabelText("Quantity for ingredient 1"), "100");
    await user.type(screen.getByLabelText("Unit for ingredient 1"), "g");
    for (const n of [1, 2]) {
      await user.click(screen.getByRole("button", { name: "Add step" }));
      await user.type(
        screen.getByLabelText(`Step ${n}`, { exact: true }),
        "Use butter",
      );
      await user.click(screen.getByLabelText(`Structure step ${n}`));
      await user.type(
        screen.getByLabelText(`Action label for step ${n}`),
        "Use",
      );
      await user.click(
        screen.getByLabelText(`Use butter (ingredient 1) for step ${n}`),
      );
    }
    await user.selectOptions(
      screen.getByLabelText("Portion of butter for step 1"),
      "amount",
    );
    await user.type(
      screen.getByLabelText("Portion amount of butter for step 1"),
      "70",
    );
    await user.type(
      screen.getByLabelText("Portion unit of butter for step 1"),
      "g",
    );
    await user.selectOptions(
      screen.getByLabelText("Portion of butter for step 2"),
      "remainder",
    );
    await user.click(screen.getByRole("button", { name: "Save recipe" }));
    expect(body).toMatchObject({
      steps: [
        {
          action: {
            allocations: [
              {
                source: "ingredient",
                source_position: 0,
                mode: "amount",
                amount: 70,
                unit: "g",
              },
            ],
          },
        },
        {
          action: {
            allocations: [
              { source: "ingredient", source_position: 0, mode: "remainder" },
            ],
          },
        },
      ],
    });
  });
  it("warns before removing a linked ingredient and rejects invalid timing", async () => {
    const user = userEvent.setup();
    let called = false;
    server.use(
      http.post("/api/recipes", () => {
        called = true;
        return HttpResponse.json(sampleRecipe, { status: 201 });
      }),
    );
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter>
          <ToastProvider>
            <RecipeForm mode="create" />
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await user.type(screen.getByLabelText(/^Title/), "Bread");
    await user.type(screen.getByLabelText("Item for ingredient 1"), "flour");
    await user.click(screen.getByRole("button", { name: "Add step" }));
    await user.type(screen.getByLabelText("Step 1"), "Mix flour.");
    await user.click(screen.getByLabelText("Structure step 1"));
    await user.type(screen.getByLabelText("Action label for step 1"), "Mix");
    await user.click(
      screen.getByLabelText("Use flour (ingredient 1) for step 1"),
    );
    await user.type(screen.getByLabelText("Active minutes for step 1"), "-1.5");
    await user.click(screen.getByRole("button", { name: "Save recipe" }));
    expect(called).toBe(false);
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByLabelText("Active minutes for step 1")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(screen.getByLabelText("Step 1")).not.toHaveAttribute("aria-invalid");
    await user.clear(screen.getByLabelText("Active minutes for step 1"));
    await user.type(screen.getByLabelText("Active minutes for step 1"), "1e");
    await user.click(screen.getByRole("button", { name: "Save recipe" }));
    expect(called).toBe(false);
    await user.clear(screen.getByLabelText("Active minutes for step 1"));
    await user.click(
      screen.getByRole("button", { name: "Remove ingredient 1" }),
    );
    expect(screen.getByRole("dialog")).toHaveTextContent("Step 1");
    await user.click(screen.getByRole("button", { name: "Cancel removal" }));
    expect(
      screen.getByLabelText("Use flour (ingredient 1) for step 1"),
    ).toBeChecked();
    await user.click(
      screen.getByRole("button", { name: "Remove ingredient 1" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Remove ingredient and links" }),
    );
    await user.click(screen.getByRole("button", { name: "Save recipe" }));
    expect(called).toBe(true);
  });
  it("shows server validation on the action field", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("/api/recipes", () =>
        HttpResponse.json(
          {
            detail: [
              {
                loc: ["body", "steps", 0, "RecipeStepIn", "action", "label"],
                msg: "Choose a shorter label",
                type: "string_too_long",
              },
            ],
          },
          { status: 422 },
        ),
      ),
    );
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter>
          <ToastProvider>
            <RecipeForm mode="create" />
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await user.type(screen.getByLabelText(/^Title/), "Bread");
    await user.click(screen.getByRole("button", { name: "Add step" }));
    await user.type(screen.getByLabelText("Step 1"), "Preheat.");
    await user.click(screen.getByLabelText("Structure step 1"));
    await user.type(
      screen.getByLabelText("Action label for step 1"),
      "Preheat",
    );
    await user.click(screen.getByRole("button", { name: "Save recipe" }));
    await screen.findAllByText("Choose a shorter label");
    expect(screen.getByLabelText("Action label for step 1")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(screen.getByLabelText("Action label for step 1")).toHaveAttribute(
      "aria-describedby",
    );
  });
});
