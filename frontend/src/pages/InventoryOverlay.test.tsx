import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { AvailabilityLine } from "../types";
import { InventoryOverlay } from "./InventoryOverlay";

const base: AvailabilityLine = {
  ingredient_id: 1,
  item: "Flour",
  need: 100,
  need_unit: "g",
  group_key: "flour|mass",
  group_unit: "g",
  group_need: 200,
  group_have: 150,
  group_short: 50,
  status: "short",
  nettable: true,
};

describe("inventory overlay", () => {
  it("shows combined demand and shared stock for repeated ingredients", () => {
    const lines = [base, { ...base, ingredient_id: 2 }];
    const { rerender } = render(
      <InventoryOverlay ingredientId={1} lines={lines} />,
    );
    expect(
      screen.getByText(
        /Short.*50 g short.*Combined need 200 g.*150 g.*shared across rows/,
      ),
    ).toBeInTheDocument();
    rerender(<InventoryOverlay ingredientId={2} lines={lines} />);
    expect(
      screen.getByText(/Combined need 200 g.*shared across rows/),
    ).toBeInTheDocument();
  });
  it("distinguishes sufficient, missing, uncertain and unmeasured inputs", () => {
    const { rerender } = render(
      <InventoryOverlay
        ingredientId={1}
        lines={[{ ...base, status: "ok", group_have: 300 }]}
      />,
    );
    expect(screen.getByText(/Sufficient.*300 g/)).toBeInTheDocument();
    rerender(
      <InventoryOverlay
        ingredientId={1}
        lines={[{ ...base, status: "missing", group_have: 0 }]}
      />,
    );
    expect(
      screen.getByText(/Missing.*compatible on hand 0 g/),
    ).toBeInTheDocument();
    rerender(
      <InventoryOverlay
        ingredientId={1}
        lines={[
          { ...base, status: "have_uncertain", group_have: 0, nettable: false },
        ]}
      />,
    );
    expect(
      screen.getByText(/Uncertain.*incompatible unit/),
    ).toBeInTheDocument();
    rerender(
      <InventoryOverlay
        ingredientId={1}
        lines={[
          { ...base, status: "to_taste", group_need: null, group_have: null },
        ]}
      />,
    );
    expect(screen.getByText("Unmeasured (to taste)")).toBeInTheDocument();
  });
});
