import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { IngredientReview } from "./IngredientReview";

test("sum terms survive review and can be edited", () => {
  const amount = {
    kind: "measured" as const,
    value: null,
    min: null,
    max: null,
    unit: null,
    approximate: false,
    sum: [
      {
        kind: "measured" as const,
        value: "1",
        min: null,
        max: null,
        unit: "cup",
        approximate: false,
      },
      {
        kind: "measured" as const,
        value: "2",
        min: null,
        max: null,
        unit: "tbsp",
        approximate: false,
      },
    ],
  };
  const apply = vi.fn();
  render(
    <IngredientReview
      line={{
        id: "i",
        text: "1 cup + 2 tbsp milk",
        interpretation: {
          unresolved: [],
          requirements: [
            {
              optional: false,
              divided: false,
              choices: [
                {
                  food: "milk",
                  amount,
                  package: null,
                  size: null,
                  preparation: [],
                  form_constraint: null,
                  purpose: null,
                  notes: null,
                },
              ],
            },
          ],
        },
      }}
      onApply={apply}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Review interpretation" }),
  );
  const values = screen.getAllByLabelText("value", { exact: true });
  fireEvent.change(values[1], { target: { value: "3" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply interpretation" }));
  expect(apply).toHaveBeenCalledWith(
    expect.objectContaining({
      requirements: [
        expect.objectContaining({
          choices: [
            expect.objectContaining({
              amount: expect.objectContaining({
                sum: [
                  expect.objectContaining({ value: "1" }),
                  expect.objectContaining({ value: "3" }),
                ],
              }),
            }),
          ],
        }),
      ],
    }),
  );
});
