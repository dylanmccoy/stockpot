import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { server } from "../test/server";
import { makeQueryClient } from "../test/helpers";
import { sampleRecipe } from "../test/handlers";
import { ToastProvider } from "../components";
import RecipeForm from "./RecipeForm";

describe("inline input references", () => {
  it("selects duplicate occurrences by keyboard and keeps links through renames", async () => {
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
    await user.type(screen.getByLabelText(/^Title/), "Batter");
    await user.type(screen.getByLabelText("Item for ingredient 1"), "flour");
    await user.click(screen.getByRole("button", { name: "Add ingredient" }));
    await user.type(screen.getByLabelText("Item for ingredient 2"), "flour");
    await user.click(screen.getByRole("button", { name: "Add step" }));
    await user.type(screen.getByLabelText("Step 1"), "Mix @fl");
    expect(
      screen.getByRole("option", { name: "flour (Ingredient 2)" }),
    ).toBeVisible();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(screen.getByLabelText("Step 1")).toHaveValue("Mix flour");
    await user.type(screen.getByLabelText("Result name for step 1"), "batter");
    await user.click(screen.getByRole("button", { name: "Add step" }));
    await user.type(screen.getByLabelText("Step 2"), "Fold @bat");
    await user.keyboard("{Enter}");
    await user.clear(screen.getByLabelText("Item for ingredient 2"));
    await user.type(screen.getByLabelText("Item for ingredient 2"), "rye");
    expect(screen.getByLabelText("Step 1")).toHaveValue("Mix rye");
    expect(
      screen.getByLabelText("Use rye (ingredient 2) for step 1"),
    ).toBeChecked();
    expect(
      screen.getByLabelText("Use result batter from step 1 in step 2"),
    ).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Save recipe" }));
    expect(body).toMatchObject({
      steps: [
        {
          text: "Mix rye",
          action: {
            ingredient_positions: [1],
            mentions: [
              { source: "ingredient", source_position: 1, start: 4, end: 7 },
            ],
          },
        },
        {
          text: "Fold batter",
          action: {
            input_step_positions: [0],
            mentions: [
              { source: "result", source_position: 0, start: 5, end: 11 },
            ],
          },
        },
      ],
    });
  });

  it("keeps unselected mention syntax and ordinary prose literal", async () => {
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
    await user.type(screen.getByLabelText(/^Title/), "Note");
    await user.click(screen.getByRole("button", { name: "Add step" }));
    await user.type(
      screen.getByLabelText("Step 1"),
      "Email cook@example.com @literal",
    );
    await user.click(screen.getByRole("button", { name: "Save recipe" }));
    expect(body).toMatchObject({ steps: ["Email cook@example.com @literal"] });
  });
});
