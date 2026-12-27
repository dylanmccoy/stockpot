import { screen, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { refuse, renderPanel, serve } from "./fakeServer";
import { IngredientReview, type Interpretation } from "./IngredientReview";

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
  it("drops the mark of an automatic reading when it is applied unchanged", async () => {
    const apply = vi.fn();
    const interpretation: Interpretation = {
      automatic: true,
      source_text: "Salt",
      unresolved: [],
      requirements: [],
    };
    renderPanel(
      <IngredientReview
        line={{ id: "i1", text: "Salt", interpretation }}
        onApply={apply}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Review interpretation" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Apply interpretation" }),
    );
    expect(apply).toHaveBeenCalledOnce();
    expect(apply.mock.calls[0][0]).not.toHaveProperty("automatic");
  });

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
    fireEvent.click(
      screen.getByRole("button", { name: "Add a food to this line" }),
    );
    expect(
      screen.getByLabelText("Words that were not read, one per line"),
    ).toHaveValue("for garnish");
    fireEvent.click(
      screen.getAllByRole("button", { name: "Remove this food" })[1],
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
    screen.getByText(/The food or amount changed. Check its preparation/),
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
  fireEvent.change(within(amountGroup).getByLabelText("How much"), {
    target: { value: "2" },
  });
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

describe("typed preparation and unresolved evidence", () => {
  const PREPARATION = "Preparation, comma separated";
  const UNRESOLVED = "Words that were not read, one per line";

  function reading(preparations: string[][], unresolved: string[] = []) {
    return {
      requirements: preparations.map((preparation, i) => ({
        id: "r" + i,
        optional: false,
        divided: false,
        choices: [
          {
            id: "c" + i,
            food: "onion",
            amount: {
              kind: "measured",
              value: "2",
              min: null,
              max: null,
              unit: "cup",
              approximate: false,
            },
            package: null,
            size: null,
            preparation,
            form_constraint: null,
            purpose: null,
            notes: null,
          },
        ],
      })),
      unresolved,
    } as Interpretation;
  }
  async function open(interpretation = reading([[]])) {
    const onApply = vi.fn<(value: Interpretation) => void>();
    const line = { id: "l1", text: "2 cups onions", interpretation };
    const view = renderPanel(
      <IngredientReview line={line} onApply={onApply} />,
    );
    const user = userEvent.setup();
    const press = (name: string) =>
      user.click(screen.getByRole("button", { name }));
    await press("Review interpretation");
    await screen.findAllByLabelText(PREPARATION);
    async function apply() {
      await press("Apply interpretation");
      const applied = onApply.mock.lastCall![0];
      return {
        preparation: applied.requirements.map((r) =>
          r.choices.map((c) => c.preparation),
        ),
        unresolved: applied.unresolved,
      };
    }
    return { ...view, user, press, apply, onApply };
  }

  it("keeps the spaces inside a typed preparation", async () => {
    const { user, apply } = await open();
    const box = screen.getByLabelText(PREPARATION);
    await user.type(box, " finely chopped, rinsed well , ,");
    expect(box).toHaveValue(" finely chopped, rinsed well , ,");
    expect((await apply()).preparation).toEqual([
      [["finely chopped", "rinsed well"]],
    ]);
  });

  it("applies text whose box never lost focus", async () => {
    const { user, onApply } = await open();
    const box = screen.getByLabelText(PREPARATION);
    await user.type(box, "finely chopped");
    expect(box).toHaveFocus();
    // Sends the click alone, so the box is never left.
    fireEvent.click(
      screen.getByRole("button", { name: "Apply interpretation" }),
    );
    expect(onApply.mock.lastCall![0].requirements[0].choices[0]).toMatchObject({
      preparation: ["finely chopped"],
    });
  });

  it("saves no preparation once the box is cleared", async () => {
    const { user, apply } = await open(reading([["diced"]]));
    await user.clear(screen.getByLabelText(PREPARATION));
    expect((await apply()).preparation).toEqual([[[]]]);
  });

  it("drops a blank preparation saved before", async () => {
    const { apply } = await open(reading([[""]]));
    expect(screen.getByLabelText(PREPARATION)).toHaveValue("");
    expect((await apply()).preparation).toEqual([[[]]]);
  });

  it("types several unresolved items, one per line", async () => {
    const { user, apply } = await open();
    const box = screen.getByLabelText(UNRESOLVED);
    await user.type(box, "plus some{Enter}{Enter} for greasing{Enter}");
    expect(box).toHaveValue("plus some\n\n for greasing\n");
    expect((await apply()).unresolved).toEqual(["plus some", "for greasing"]);
  });

  it("applies untouched evidence as it was", async () => {
    // An entry with its own comma or line break is one entry until someone edits it.
    const { apply } = await open(
      reading([["peeled, cored", "diced"], []], ["one\ntwo", "three"]),
    );
    expect(await apply()).toEqual({
      preparation: [[["peeled, cored", "diced"]], [[]]],
      unresolved: ["one\ntwo", "three"],
    });
  });

  it("follows requirements, choices and foods that change around the box", async () => {
    const { user, press, apply } = await open(
      reading([["peeled"], ["sliced"]]),
    );
    const values = () =>
      screen
        .getAllByLabelText<HTMLInputElement>(PREPARATION)
        .map((box) => box.value);
    const boxes = () => screen.getAllByLabelText(PREPARATION);
    await user.type(boxes()[0], ", ");
    await user.type(boxes()[1], " thin, ");
    await user.click(
      screen.getAllByRole("button", { name: "Add alternative" })[1],
    );
    expect(values()).toEqual(["peeled, ", "sliced thin, ", ""]);
    await user.type(boxes()[2], "torn up");
    await user.click(
      screen.getAllByRole("button", { name: "Remove this food" })[0],
    );
    expect(values()).toEqual(["sliced thin, ", "torn up"]);
    await user.click(screen.getByRole("button", { name: "Remove choice 1" }));
    expect(values()).toEqual(["torn up"]);
    await press("Add a food to this line");
    expect(values()).toEqual(["torn up", ""]);
    await user.type(boxes()[1], "very cold");
    // A first food keeps what was typed, and another one clears it.
    await user.click(screen.getAllByText("Select fixture flour")[0]);
    expect(values()).toEqual(["torn up", "very cold"]);
    await user.type(screen.getAllByLabelText("Food")[0], " mix");
    expect(values()).toEqual(["", "very cold"]);
    // The new food needs a name before all of it can be applied.
    await user.type(screen.getAllByLabelText("Food")[1], "Ice");
    await user.type(boxes()[1], "very cold");
    expect((await apply()).preparation).toEqual([[[]], [["very cold"]]]);
  });

  it("forgets typed text when the review is cancelled", async () => {
    const { user, press } = await open(reading([["peeled"]], ["for serving"]));
    await user.type(screen.getByLabelText(PREPARATION), ", finely ");
    await user.type(screen.getByLabelText(UNRESOLVED), "{Enter}more ");
    await press("Cancel review");
    await press("Review interpretation");
    expect(screen.getByLabelText(PREPARATION)).toHaveValue("peeled");
    expect(screen.getByLabelText(UNRESOLVED)).toHaveValue("for serving");
  });
});
