import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { FoodPicker } from "./Catalog";
import { request } from "./api";

vi.mock("./api", () => ({ request: vi.fn() }));
const mocked = vi.mocked(request);
beforeEach(() => mocked.mockReset());

test("shows satisfaction and substitution separately with distinguishable names", async () => {
  mocked.mockResolvedValueOnce([
    {
      id: "yellow",
      name: "Onion",
      form: "yellow",
      status: "curated",
      relationships: [
        {
          id: "s",
          kind: "satisfies",
          target_name: "Onion",
          target_form: "fresh",
          note: "Specific",
        },
        {
          id: "t",
          kind: "substitute",
          target_name: "Onion",
          target_form: "fresh",
          quantity_factor: "1",
          requested_unit: "g",
          substitute_unit: "g",
          note: "Choice",
        },
      ],
    },
  ]);
  const select = vi.fn();
  render(<FoodPicker initial="onion" onSelect={select} />);
  fireEvent.click(screen.getByRole("button", { name: "Find foods" }));
  const direct = await screen.findByRole("button", {
    name: "Select Onion yellow for Onion (fresh)",
  });
  expect(screen.getByText("Satisfies Onion (fresh). Specific")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Details for Onion yellow" }),
  ).toBeTruthy();
  fireEvent.click(direct);
  expect(select.mock.calls[0][0].relationship.kind).toBe("satisfies");
  expect(select.mock.calls[0][0].selection_evidence).toEqual({
    suggestion: "yellow",
    alternatives: [],
  });
  fireEvent.click(
    screen.getByRole("button", {
      name: "Substitute Onion yellow for Onion (fresh)",
    }),
  );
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

test("offers each relationship to a distinct target form", async () => {
  mocked.mockResolvedValueOnce([
    {
      id: "blend",
      name: "Mint blend",
      form: "",
      status: "draft",
      relationships: [
        {
          id: "fresh-s",
          kind: "satisfies",
          target_name: "Mint",
          target_form: "fresh",
          note: "Fresh",
        },
        {
          id: "dried-s",
          kind: "satisfies",
          target_name: "Mint",
          target_form: "dried",
          note: "Dried",
        },
        {
          id: "fresh-t",
          kind: "substitute",
          target_name: "Mint",
          target_form: "fresh",
          note: "Fresh",
          quantity_factor: "1",
        },
        {
          id: "dried-t",
          kind: "substitute",
          target_name: "Mint",
          target_form: "dried",
          note: "Dried",
          quantity_factor: "2",
        },
      ],
    },
  ]);
  const select = vi.fn();
  render(<FoodPicker initial="mint" onSelect={select} />);
  fireEvent.click(screen.getByRole("button", { name: "Find foods" }));
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Select Mint blend for Mint (dried)",
    }),
  );
  expect(select.mock.calls[0][0].relationship.id).toBe("dried-s");
  fireEvent.click(
    screen.getByRole("button", {
      name: "Substitute Mint blend for Mint (fresh)",
    }),
  );
  expect(select.mock.calls[1][0].relationship.id).toBe("fresh-t");
  expect(
    screen.getByRole("button", { name: "Select Mint blend for Mint (fresh)" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", {
      name: "Substitute Mint blend for Mint (dried)",
    }),
  ).toBeTruthy();
});
