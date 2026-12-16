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
