import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { StockPanel } from "./StockPanel";
import { request } from "./api";

vi.mock("./api", () => ({ request: vi.fn() }));
const butter = { id: "food:butter", name: "Butter", form: "", mode: "quantity", origin: "curated",
  balances: [{ unit: "g", state: "", basis: "", value: "600", estimated: 1, version: 3, stale: 0 }] };
beforeEach(() => { vi.resetAllMocks(); });

test("physical check uses the current balance version and refreshes history", async () => {
  const user = userEvent.setup();
  vi.mocked(request).mockImplementation(async (path, method) => {
    if (path === "/stock?include_empty=true") return [butter];
    if (path === "/catalog/categories") return [];
    if (path.startsWith("/stock/history")) return [];
    if (path === "/stock/change" && method === "POST") return { id: "change" };
    if (path.startsWith("/stock?")) return [butter];
    throw new Error(path);
  });
  render(<StockPanel onClose={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: "Browse tracking settings" }));
  await user.click(await screen.findByRole("button", { name: /Butter.*quantity/ }));
  await screen.findByText("Tracking quantity · curated");
  await user.type(screen.getByLabelText("Full package quantity in selected unit"), "800");
  await user.click(screen.getByRole("button", { name: "Half" }));
  await user.type(screen.getByLabelText("Reason"), "Checked package");
  await user.click(screen.getByRole("button", { name: "Save stock change" }));
  await screen.findByText("Stock change saved.");
  expect(request).toHaveBeenCalledWith("/stock/change", "POST", expect.objectContaining({
    food_id: "food:butter", action: "recalibrate", expected_version: 3, amount: "400", estimated: true,
  }));
});

test("category changes require a preview and explicit confirmation", async () => {
  const user = userEvent.setup();
  vi.mocked(request).mockImplementation(async (path) => {
    if (path === "/catalog/categories") return [{ id: "category:dairy", name: "Dairy" }];
    if (path === "/stock/settings/preview") return { token: "snapshot", affected: [{ id: "food:butter", name: "Butter", mode: "quantity", balances: 1 }] };
    if (path === "/stock/settings") return {};
    if (path.startsWith("/stock?")) return [butter];
    throw new Error(path);
  });
  render(<StockPanel onClose={vi.fn()} />);
  await user.selectOptions(screen.getByLabelText("Override scope"), "category");
  await user.click(screen.getByRole("button", { name: "Load categories" }));
  await user.selectOptions(await screen.findByLabelText("Category"), "category:dairy");
  await user.selectOptions(screen.getByLabelText("Tracking mode"), "untracked");
  await user.click(screen.getByRole("button", { name: "Preview tracking change" }));
  await user.click(await screen.findByRole("button", { name: "Confirm tracking change" }));
  await screen.findByText(/Tracking settings saved/);
  expect(request).toHaveBeenCalledWith("/stock/settings", "POST", expect.objectContaining({
    scope: "category", target: "category:dairy", mode: "untracked", preview_token: "snapshot",
  }));
});
