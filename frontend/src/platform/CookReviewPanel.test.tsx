import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { CookReviewPanel } from "./CookReviewPanel";
import { request } from "./api";
import type * as Api from "./api";

vi.mock("./api", async original => ({ ...await original<typeof Api>(), request: vi.fn() }));
const review = { id: "review", revision_id: "revision", unresolved: [], rows: [{ requirement_id: "flour",
  food: "Wheat flour", unit: "g", requested: "800", estimated: false, default_skip: false, included: true, status: "sufficient" }] };
const result = { id: "cook", effects: [{ requirement_id: "flour", food: "Wheat flour", unit: "g",
  requested: "800", actual: "800", reason: "Deducted", note: "" }], rating: 4, feedback: "Good", discrepancies: "", retained: "" };
beforeEach(() => { vi.resetAllMocks(); sessionStorage.setItem("platform-token", "token"); });
test("review records feedback and resets fields for the next cook", async () => {
  vi.mocked(request).mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce(review).mockResolvedValueOnce(result).mockResolvedValueOnce(review);
  const user = userEvent.setup();
  render(<CookReviewPanel recipeId="recipe" revision="revision" currentRevision="revision" version={0}
    choices={{ flour: ["choice", "food:flour"] }} disabled={false} onPropose={vi.fn()} onUnauthorized={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: "Mark as cooked" }));
  await screen.findByLabelText("Feedback");
  await user.type(screen.getByLabelText("Feedback"), "Good");
  await user.selectOptions(screen.getByLabelText("Rating"), "4");
  await user.click(screen.getByLabelText("Deduct stock"));
  await user.click(screen.getByRole("button", { name: "Confirm cook" }));
  await screen.findByText("Cook recorded");
  await user.click(screen.getByRole("button", { name: "Close result" }));
  await user.click(screen.getByRole("button", { name: "Mark as cooked" }));
  await screen.findByLabelText("Feedback");
  expect(screen.getByLabelText("Feedback")).toHaveValue("");
  expect(screen.getByLabelText("Rating")).toHaveValue("");
  expect(screen.getByLabelText("Deduct stock")).toBeChecked();
  await waitFor(() => expect(request).toHaveBeenCalledWith("/recipes/recipe/cook-reviews", "POST",
    expect.objectContaining({ choices: { flour: ["choice", "food:flour"] } })));
});



test("an archived recipe can resume its pinned review without starting a new cook", async () => {
  vi.mocked(request).mockResolvedValueOnce([]).mockResolvedValueOnce([review]);
  const user = userEvent.setup();
  render(<CookReviewPanel recipeId="recipe" revision="revision" currentRevision="revision" version={0}
    choices={{ flour: ["choice", "food:flour"] }} disabled onPropose={vi.fn()} onUnauthorized={vi.fn()} />);
  const resume = await screen.findByRole("button", { name: "Resume cook review 1" });
  expect(screen.getByRole("button", { name: "Mark as cooked" })).toBeDisabled();
  await user.click(resume);
  expect(screen.getByLabelText("Actual requested amount (g)")).toHaveValue("800");
});

