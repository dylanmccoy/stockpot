import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { ToastProvider } from "../components";
import { server } from "../test/server";
import { makeQueryClient } from "../test/helpers";
import { sampleRecipe } from "../test/handlers";
import RecipeForm from "./RecipeForm";

describe("ingredient options", () => {
  it("authors an optional ingredient and an alternative with its own amount", async () => {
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
    await user.type(screen.getByLabelText(/^Title/), "Toast");
    await user.type(screen.getByLabelText("Item for ingredient 1"), "butter");
    await user.click(screen.getByText("Options for ingredient 1 · butter"));
    await user.click(screen.getByRole("button", { name: "Add alternative" }));
    await user.type(
      screen.getByLabelText("Alternative 1 item for ingredient 1"),
      "oil",
    );
    await user.type(
      screen.getByLabelText("Alternative 1 amount for ingredient 1"),
      "15",
    );
    await user.type(
      screen.getByLabelText("Alternative 1 unit for ingredient 1"),
      "ml",
    );
    await user.click(screen.getByLabelText("Optional ingredient"));
    await user.click(screen.getByRole("button", { name: "Save recipe" }));
    expect(body).toMatchObject({
      ingredients: [
        {
          item: "butter",
          optional: true,
          default_included: true,
          alternatives: [{ item: "oil", quantity: 15, unit: "ml" }],
        },
      ],
    });
  });
});
