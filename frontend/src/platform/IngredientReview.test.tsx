import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { IngredientReview } from "./IngredientReview";

vi.mock("./api", () => ({
  request: vi.fn(async () => ({
    source_text: "2 cloves garlic, for garnish",
    parser_version: "ingredient-rules-1",
    requirements: [{
      id: "r1", optional: false, divided: false,
      choices: [{ id: "c1", food: "garlic", amount: { kind: "measured", value: "2", min: null, max: null, unit: "clove", approximate: false },
        package: null, size: null, preparation: [], form_constraint: null, purpose: null, notes: null }],
    }],
    unresolved: ["for garnish"],
  })),
}));

describe("ingredient review", () => {
  it("preserves unresolved evidence and identities when adding a requirement", async () => {
    const apply = vi.fn();
    render(<IngredientReview line={{ id: "i1", text: "2 cloves garlic, for garnish" }} onApply={apply} />);
    fireEvent.click(screen.getByRole("button", { name: "Review interpretation" }));
    await screen.findByLabelText("Food");
    fireEvent.click(screen.getByRole("button", { name: "Add requirement" }));
    expect(screen.getByLabelText("Unresolved evidence (one item per line)")).toHaveValue("for garnish");
    fireEvent.click(screen.getAllByRole("button", { name: "Remove requirement" })[1]);
    fireEvent.click(screen.getByRole("button", { name: "Apply interpretation" }));
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({
      unresolved: ["for garnish"],
      requirements: [expect.objectContaining({ id: "r1", choices: [expect.objectContaining({ id: "c1" })] })],
    }));
  });

  it("cancels without applying and closes the review guard", async () => {
    const apply = vi.fn();
    const { container } = render(<IngredientReview line={{ id: null, text: "garlic" }} onApply={apply} />);
    fireEvent.click(screen.getByRole("button", { name: "Review interpretation" }));
    await screen.findByLabelText("Food");
    expect(container.querySelector("[data-ingredient-review-open]")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel review" }));
    await waitFor(() => expect(container.querySelector("[data-ingredient-review-open]")).toBeNull());
    expect(apply).not.toHaveBeenCalled();
  });
});
