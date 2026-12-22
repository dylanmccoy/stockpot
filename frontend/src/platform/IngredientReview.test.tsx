import { screen, fireEvent, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { refuse, renderPanel, serve } from "./fakeServer";
import { IngredientReview } from "./IngredientReview";

vi.mock("./Catalog", () => ({
  FoodPicker: ({
    onSelect,
  }: {
    onSelect: (food: { id: string; name: string; form: string }) => void;
  }) => (
    <button
      type="button"
      onClick={() => onSelect({ id: "food:flour", name: "Flour", form: "" })}
    >
      Select fixture flour
    </button>
  ),
}));

const INTERPRET = "POST /ingredients/interpret";

beforeEach(() => {
  serve({
    [INTERPRET]: {
      source_text: "2 cloves garlic, for garnish",
      parser_version: "ingredient-rules-1",
      requirements: [
        {
          id: "r1",
          optional: false,
          divided: false,
          choices: [
            {
              id: "c1",
              food: "garlic",
              amount: {
                kind: "measured",
                value: "2",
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
      unresolved: ["for garnish"],
    },
  });
});

describe("ingredient review", () => {
  it("preserves unresolved evidence and identities when adding a requirement", async () => {
    const apply = vi.fn();
    renderPanel(
      <IngredientReview
        line={{ id: "i1", text: "2 cloves garlic, for garnish" }}
        onApply={apply}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Review interpretation" }),
    );
    await screen.findByLabelText("Food");
    fireEvent.click(screen.getByRole("button", { name: "Add requirement" }));
    expect(
      screen.getByLabelText("Unresolved evidence (one item per line)"),
    ).toHaveValue("for garnish");
    fireEvent.click(
      screen.getAllByRole("button", { name: "Remove requirement" })[1],
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Apply interpretation" }),
    );
    expect(apply).toHaveBeenCalledWith(
      expect.objectContaining({
        unresolved: ["for garnish"],
        requirements: [
          expect.objectContaining({
            id: "r1",
            choices: [expect.objectContaining({ id: "c1" })],
          }),
        ],
      }),
    );
  });

  it("cancels without applying and closes the review guard", async () => {
    const apply = vi.fn();
    const { container } = renderPanel(
      <IngredientReview line={{ id: null, text: "garlic" }} onApply={apply} />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Review interpretation" }),
    );
    await screen.findByLabelText("Food");
    expect(
      container.querySelector("[data-ingredient-review-open]"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel review" }));
    await waitFor(() =>
      expect(
        container.querySelector("[data-ingredient-review-open]"),
      ).toBeNull(),
    );
    expect(apply).not.toHaveBeenCalled();
  });
});

it("clears physical evidence when the food changes", async () => {
  const apply = vi.fn();
  const amount = {
    kind: "measured" as const,
    value: "1",
    min: null,
    max: null,
    unit: "cup",
    approximate: false,
  };
  renderPanel(
    <IngredientReview
      line={{
        id: "i",
        text: "1 cup flour",
        interpretation: {
          requirements: [
            {
              optional: false,
              divided: false,
              choices: [
                {
                  food: "Flour",
                  amount,
                  package: null,
                  per_item: { ...amount, unit: "g" },
                  equivalents: [
                    { amount: { ...amount, value: "120", unit: "g" } },
                  ],
                  size: null,
                  preparation: ["sift"],
                  form_constraint: null,
                  purpose: null,
                  notes: null,
                },
              ],
            },
          ],
          unresolved: [],
        },
      }}
      onApply={apply}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Review interpretation" }),
  );
  fireEvent.change(await screen.findByLabelText("Food"), {
    target: { value: "Oil" },
  });
  expect(
    screen.getByText(/Food or amount changed. Review package sizes/),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Apply interpretation" }));
  expect(apply).toHaveBeenCalledWith(
    expect.objectContaining({
      requirements: [
        expect.objectContaining({
          choices: [
            expect.objectContaining({
              food: "Oil",
              per_item: null,
              equivalents: [],
              preparation: [],
              state: "",
            }),
          ],
        }),
      ],
    }),
  );
});

it("preserves independent constraints when linking the same food identity", async () => {
  const apply = vi.fn();
  const amount = {
    kind: "measured" as const,
    value: "1",
    min: null,
    max: null,
    unit: "cup",
    approximate: false,
  };
  renderPanel(
    <IngredientReview
      line={{
        id: "i",
        text: "1 cup whole flour",
        interpretation: {
          requirements: [
            {
              optional: false,
              divided: false,
              choices: [
                {
                  food: "Flour",
                  amount,
                  package: null,
                  equivalents: [
                    { amount: { ...amount, value: "120", unit: "g" } },
                  ],
                  size: "large",
                  preparation: [],
                  form_constraint: "whole",
                  purpose: null,
                  notes: null,
                },
              ],
            },
          ],
          unresolved: [],
        },
      }}
      onApply={apply}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Review interpretation" }),
  );
  fireEvent.click(await screen.findByText("Select fixture flour"));
  fireEvent.click(screen.getByRole("button", { name: "Apply interpretation" }));
  expect(apply).toHaveBeenCalledWith(
    expect.objectContaining({
      requirements: [
        expect.objectContaining({
          choices: [
            expect.objectContaining({
              food_id: "food:flour",
              form_constraint: "whole",
              size: "large",
              equivalents: [
                expect.objectContaining({
                  amount: expect.objectContaining({ value: "120" }),
                }),
              ],
            }),
          ],
        }),
      ],
    }),
  );
});

it("clears absolute equivalents when the source amount changes", async () => {
  const apply = vi.fn();
  const amount = {
    kind: "measured" as const,
    value: "1",
    min: null,
    max: null,
    unit: "cup",
    approximate: false,
  };
  renderPanel(
    <IngredientReview
      line={{
        id: "i",
        text: "1 cup flour",
        interpretation: {
          requirements: [
            {
              optional: false,
              divided: false,
              choices: [
                {
                  food: "Flour",
                  amount,
                  package: null,
                  equivalents: [
                    { amount: { ...amount, value: "120", unit: "g" } },
                  ],
                  size: null,
                  preparation: [],
                  form_constraint: null,
                  purpose: null,
                  notes: null,
                },
              ],
            },
          ],
          unresolved: [],
        },
      }}
      onApply={apply}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Review interpretation" }),
  );
  const amountGroup = await screen.findByRole("group", { name: "Amount" });
  fireEvent.change(
    within(amountGroup).getByLabelText("value", { exact: true }),
    { target: { value: "2" } },
  );
  fireEvent.click(screen.getByRole("button", { name: "Apply interpretation" }));
  expect(apply).toHaveBeenCalledWith(
    expect.objectContaining({
      requirements: [
        expect.objectContaining({
          choices: [expect.objectContaining({ equivalents: [] })],
        }),
      ],
    }),
  );
});

it("shows a refusal and signs out when the session has ended", async () => {
  serve({ [INTERPRET]: refuse(422, "Wording is too long") });
  const line = { id: null, text: "garlic" };
  const view = renderPanel(<IngredientReview line={line} onApply={vi.fn()} />);
  const review = screen.getByRole("button", { name: "Review interpretation" });
  fireEvent.click(review);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Wording is too long",
  );
  expect(view.signOut).not.toHaveBeenCalled();
  serve({ [INTERPRET]: refuse(401, "Sign in again") });
  fireEvent.click(review);
  await waitFor(() => expect(view.signOut).toHaveBeenCalledOnce());
});
