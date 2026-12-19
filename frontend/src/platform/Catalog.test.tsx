import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { FoodPicker } from "./Catalog";
import { request } from "./api";

vi.mock("./api", () => ({ request: vi.fn() }));
const mocked = vi.mocked(request);
beforeEach(() => mocked.mockReset());

test("shows satisfaction and substitution separately with distinguishable names", async () => {
  mocked.mockResolvedValueOnce([{ id: "yellow", name: "Onion", form: "yellow", status: "curated",
    relationships: [
      { id: "s", kind: "satisfies", note: "Specific" },
      { id: "t", kind: "substitute", quantity_factor: "1", requested_unit: "g", substitute_unit: "g", note: "Choice" },
    ] }]);
  const select = vi.fn();
  render(<FoodPicker initial="onion" onSelect={select} />);
  fireEvent.click(screen.getByRole("button", { name: "Find foods" }));
  const direct = await screen.findByRole("button", { name: "Select Onion yellow as satisfying the requested food" });
  expect(screen.getByText("Satisfies the requested food. Specific")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Details for Onion yellow" })).toBeTruthy();
  fireEvent.click(direct);
  expect(select.mock.calls[0][0].relationship.kind).toBe("satisfies");
  expect(select.mock.calls[0][0].selection_evidence).toEqual({ suggestion: "yellow", alternatives: [] });
  fireEvent.click(screen.getByRole("button", { name: "Substitute Onion yellow" }));
  expect(select.mock.calls[1][0].relationship.kind).toBe("substitute");
});

test("retries a draft creation with the same operation key", async () => {
  mocked.mockRejectedValueOnce(new Error("Connection lost"));
  mocked.mockResolvedValueOnce({ id: "draft", name: "Mint", form: "" });
  render(<FoodPicker initial="Mint" onSelect={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Create draft food" }));
  fireEvent.click(screen.getByRole("button", { name: "Save draft food" }));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Save draft food" }));
  await waitFor(() => expect(mocked).toHaveBeenCalledTimes(2));
  expect(mocked.mock.calls[0][2]).toEqual(mocked.mock.calls[1][2]);
});
