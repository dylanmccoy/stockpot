import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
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
});
