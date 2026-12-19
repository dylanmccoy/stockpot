import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { CookPlanPanel } from "./CookPlanPanel";
import { request, type Recipe } from "./api";
import type * as Api from "./api";

vi.mock("./api", async importOriginal => ({ ...await importOriginal<typeof Api>(), request: vi.fn() }));
const recipe: Recipe = { id: "recipe", revision_id: "rev", number: 1,
  document: { version: 1, title: "Omelette", ingredients: [], steps: [] } };
const selection = { choice_id: "fresh", included: true, inclusion_explicit: false, explicit: false, substitute: null,
  substitution_factor: "1", scale_mode: "normal", custom_factor: "1" };
const plan = { version: 0, revision_id: "rev", current_revision: "rev", scale: "1",
  selections: { herb: selection }, requirements: [{ id: "herb", line_id: "line", original: "oregano",
    food: "fresh oregano", choices: [{ id: "fresh", food: "fresh oregano" }, { id: "dried", food: "dried oregano" }],
    optional: true, included: true, explicit: false, stock: "unknown", display: "1 tsp", estimated: false,
    practical: null, selection }], steps: [{ id: "step", text: "Add oregano", planned_text: "Add oregano" }], unresolved: [] };
beforeEach(() => { vi.resetAllMocks(); sessionStorage.setItem("platform-token", "test"); });

test("explicit choices and scaling are submitted separately from the recipe", async () => {
  const user = userEvent.setup();
  vi.mocked(request).mockResolvedValueOnce(plan).mockResolvedValueOnce({ ...plan, version: 1 });
  render(<CookPlanPanel recipe={recipe} onUnauthorized={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
  await screen.findByText("Provisional plan");
  await user.selectOptions(screen.getByLabelText("Choice for requirement 1"), "dried");
  await user.click(screen.getByLabelText("Include optional fresh oregano"));
  await user.clear(screen.getByLabelText("Cooking scale"));
  await user.type(screen.getByLabelText("Cooking scale"), "3/2");
  await user.click(screen.getByRole("button", { name: "Save cooking plan" }));
  await screen.findByText("Cooking plan saved.");
  await waitFor(() => expect(request).toHaveBeenLastCalledWith("/recipes/recipe/cook-plan", "PUT",
    expect.objectContaining({ scale: "3/2", revision_id: "rev", version: 0,
      selections: { herb: expect.objectContaining({ choice_id: "dried", included: false, inclusion_explicit: true, explicit: true }) } })));
});

