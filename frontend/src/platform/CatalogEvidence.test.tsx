import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FormEvent } from "react";
import { expect, test, vi } from "vitest";
import { renderPanel, serve } from "./fakeServer";
import { IngredientReview } from "./IngredientReview";

test("invalid substitution amounts can be corrected and restored", async () => {
  serve({
    "GET /catalog/search?q=Garlic": {
      foods: [
        {
          id: "powder",
          name: "Garlic powder",
          form: "dried",
          state: "curated",
          relationships: [
            {
              id: "rel",
              kind: "substitute",
              quantity_factor: "1/8",
              requested_unit: "clove",
              substitute_unit: "tsp",
              target_name: "Garlic",
              target_form: "fresh",
              note: "Approved ratio",
            },
          ],
        },
      ],
    },
  });
  const apply = vi.fn();
  renderPanel(
    <IngredientReview
      line={{
        id: "line",
        text: "2 cloves garlic",
        interpretation: {
          unresolved: [],
          requirements: [
            {
              optional: false,
              divided: false,
              choices: [
                {
                  food: "Garlic",
                  amount: {
                    kind: "measured",
                    value: "abc",
                    min: null,
                    max: null,
                    unit: "clove",
                    approximate: false,
                  },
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
  fireEvent.click(screen.getByText("Resolve with catalog"));
  fireEvent.click(screen.getByRole("button", { name: "Find foods" }));
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Substitute Garlic powder dried for Garlic (fresh)",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Apply substitution" }));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "positive number or fraction",
  );
  fireEvent.click(screen.getByLabelText("Range"));
  fireEvent.change(screen.getByLabelText("min", { exact: true }), {
    target: { value: "3" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Apply substitution" }));
  expect(screen.getByRole("alert")).toHaveTextContent("ordered range");
  fireEvent.click(screen.getByLabelText("Range"));
  fireEvent.change(screen.getByLabelText("value", { exact: true }), {
    target: { value: "2" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Apply substitution" }));
  expect(screen.getByLabelText("Food", { exact: true })).toBeDisabled();
  fireEvent.click(
    screen.getByRole("button", { name: "Restore requested food and amount" }),
  );
  expect(screen.getByLabelText("Food", { exact: true })).toHaveValue("Garlic");
  expect(screen.getByLabelText("value", { exact: true })).toHaveValue("2");
  fireEvent.click(screen.getByRole("button", { name: "Apply interpretation" }));
  expect(apply).toHaveBeenCalledWith(
    expect.objectContaining({
      requirements: [
        expect.objectContaining({
          choices: [
            expect.objectContaining({
              food: "Garlic",
              substitution: null,
              form_constraint: "fresh",
              amount: expect.objectContaining({ value: "2", unit: "clove" }),
            }),
          ],
        }),
      ],
    }),
  );
});

test("restores the requested form from portable relationship evidence", () => {
  const apply = vi.fn();
  renderPanel(
    <IngredientReview
      line={{
        id: "line",
        text: "mint",
        interpretation: {
          unresolved: [],
          requirements: [
            {
              optional: false,
              divided: false,
              choices: [
                {
                  food: "Mint blend",
                  satisfaction: {
                    relation_id: null,
                    requested_food: "Mint",
                    requested_form: "dried",
                  },
                  amount: {
                    kind: "unspecified",
                    value: null,
                    min: null,
                    max: null,
                    unit: null,
                    approximate: false,
                  },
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
  expect(screen.getByText("Satisfies Mint (dried).")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Restore requested food" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Apply interpretation" }));
  expect(apply).toHaveBeenCalledWith(
    expect.objectContaining({
      requirements: [
        expect.objectContaining({
          choices: [
            expect.objectContaining({
              food: "Mint",
              form_constraint: "dried",
              satisfaction: null,
            }),
          ],
        }),
      ],
    }),
  );
});

test("Enter in an ingredient's food search asks once and does not save the recipe", async () => {
  const user = userEvent.setup();
  const calls = serve({ "GET /catalog/search?q=mint": { foods: [] } });
  const save = vi.fn((e: FormEvent) => e.preventDefault());
  renderPanel(
    <form onSubmit={save}>
      <IngredientReview
        line={{
          id: "line",
          text: "mint",
          interpretation: {
            unresolved: [],
            requirements: [
              {
                optional: false,
                divided: false,
                choices: [
                  {
                    food: "mint",
                    amount: {
                      kind: "unspecified",
                      value: null,
                      min: null,
                      max: null,
                      unit: "",
                      approximate: false,
                    },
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
        onApply={vi.fn()}
      />
      <button>Save recipe</button>
    </form>,
  );
  await user.click(
    screen.getByRole("button", { name: "Review interpretation" }),
  );
  await user.click(screen.getByText("Resolve with catalog"));
  await user.type(screen.getByLabelText("Search foods"), "{Enter}");
  expect(await screen.findByText(/^No match/)).toBeVisible();
  expect(calls).toHaveLength(1);
  expect(save).not.toHaveBeenCalled();
});
