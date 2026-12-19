import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import * as Api from "./api";
import { GroceryDraftPanel, type GroceryDraft } from "./GroceryDraftPanel";

vi.mock("./api", async importOriginal => ({ ...await importOriginal<typeof Api>(), request: vi.fn() }));
const draft: GroceryDraft = { id: "draft", recipe_id: "recipe", revision_id: "rev", plan_version: 7, version: 1,
  lines: [{ id: "line", food_id: "food:flour", food: "Wheat flour", original: "800 g flour", unit: "g",
    default_version: 3, remembered_size: "500", shortfall: "800", package_size: "500", packages: 2, purchase_amount: "1000", selected: false,
    optional: false, estimated: false, uncertain: false }] };
beforeEach(() => { vi.resetAllMocks(); sessionStorage.setItem("platform-token", "test"); });

test("edits purchase packages separately from the checked shortfall", async () => {
  const user = userEvent.setup();
  vi.mocked(Api.request).mockResolvedValueOnce({ ...draft, version: 2,
    lines: [{ ...draft.lines[0], package_size: "1000", packages: 1, selected: true }] });
  render(<GroceryDraftPanel initial={draft} onClose={vi.fn()} onUnauthorized={vi.fn()} />);
  expect(screen.getByText(/Shortfall 800 g/)).toBeVisible();
  expect(screen.getByText(/Remembered package/)).toBeVisible();
  await user.click(screen.getByLabelText("Mark for purchase"));
  await user.clear(screen.getByLabelText("Package size (g)"));
  await user.type(screen.getByLabelText("Package size (g)"), "1000");
  await user.clear(screen.getByLabelText("Package count"));
  await user.type(screen.getByLabelText("Package count"), "1");
  await user.click(screen.getByLabelText("Remember package size for this food"));
  await user.click(screen.getByRole("button", { name: "Save grocery draft" }));
  await screen.findByText("Grocery draft saved.");
  await waitFor(() => expect(Api.request).toHaveBeenCalledWith("/groceries/draft", "PUT", expect.objectContaining({
    version: 1, lines: [expect.objectContaining({ id: "line", selected: true, package_size: "1000", packages: 1, remember_size: true, expected_default_version: 3 })],
  })));
  expect(screen.getByText(/Shortfall 800 g/)).toBeVisible();
});