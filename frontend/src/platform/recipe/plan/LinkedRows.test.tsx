import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import { renderPanel } from "../../fakeServer";
import type { ComponentChoice } from "../../PlanBatches";
import type { Plan } from "./choices";
import { LinkedRows } from "./LinkedRows";
import { picked, planOfWork } from "./plan.fixture";

const food = { id: "red-food", name: "Red sauce" };
const snapshot = (id: string, food_id: string | null = food.id) => ({
  ...{ revision_id: id, number: Number(id.slice(1)), title: "Sauce" },
  output: {
    ...{ id: "red", label: "Red sauce", food_id },
    yield: { amount: id === "r1" ? "400" : "200", unit: "g" },
  },
});
const supply = (over: object = {}) => ({
  ...{ unit: "g", needed: "120", stored: "100", bought: "0", made: "20" },
  ...{ unresolved: "0", held: "0", sourcing: "make", stock_amount: null },
  ...{ coverage: "short", review: [], food, shares: [], recorded: [] },
  ...over,
});
const use = (path: string[], over: object = {}) => ({
  ...{ path, label: path[path.length - 1], title: path[path.length - 1] },
  ...{ recipe_id: "sauce", revision_id: "r1", output_id: "red" },
  ...{ amount: "120", unit: "g", demand: "120", demand_unit: "g" },
  ...{ separate: false, flags: [], batch_id: "shared" },
  ...{ reviewed: snapshot("r1"), current: snapshot("r1"), supply: supply() },
  ...over,
});
const input = (id: string, over: object = {}) => ({
  ...{ requirement_id: id, food: id, included: true, optional: false },
  ...{ original: "100 g " + id, amount: null, scale_factor: null },
  ...{ display: "100 g", estimated: false, selection: picked(id) },
  ...{ recipe_scaling: false, set_by_recipe: false },
  ...{ pending: null, proposed: null },
  ...over,
});
const batch = (over: object = {}) => ({
  ...{ batch_id: "shared", revision_id: "r1", output_id: "red" },
  ...{ title: "Sauce", output_label: "Red sauce", paths: [["Left"]] },
  ...{ needed: "20", extra: "0", total: "20", unit: "g", scale: "1/20" },
  ...{ yield: { amount: "400", unit: "g" }, problem: null, unresolved: [] },
  ...{ inputs: [input("tomato")], retained: [] },
  ...over,
});
const pin = { path: ["Left"], revision_id: "r1", output_id: "red" };
const untouched = { separate: false, selections: {}, measurement_context: "" };

/** The part with these uses. `sent` holds the choices of now. */
function shows(
  uses: unknown[],
  batches: unknown[] = [batch()],
  start: ComponentChoice[] = [],
  over: object = {},
) {
  const sent = vi.fn();
  function Part() {
    const [choices, setChoices] = useState(start);
    const [open, setOpen] = useState<string | null>(null);
    return (
      <LinkedRows
        plan={planOfWork({}, { uses, batches, ...over }) as unknown as Plan}
        choices={choices}
        open={open}
        onOpen={(row) => setOpen((now) => (now === row ? null : row))}
        onChange={(next) => {
          sent(next);
          setChoices(next);
        }}
      />
    );
  }
  renderPanel(<Part />);
  return { user: userEvent.setup(), now: () => sent.mock.lastCall?.[0] };
}
const row = (name: string | RegExp) => screen.getByRole("button", { name });
const part = () => screen.getByRole("region", { name: "Recipes in this one" });

test("a use says how much it needs and where that comes from", () => {
  shows([
    use(["Left"]),
    use(["Right"], {
      batch_id: null,
      supply: supply({ stored: "50", bought: "30", made: "0" }),
    }),
  ]);
  expect(row(/^Left/)).toHaveTextContent(/100 g from stock, 20 g to make/);
  expect(row(/^Right/)).toHaveTextContent(/50 g from stock, 30 g to buy/);
  expect(part()).toHaveTextContent("To make 20 g of Left");
  expect(row(/^tomato/)).toHaveTextContent("100 g");
});

test("the size of a crust is no amount in a batch either", () => {
  const crust = input("pie crust", {
    ...{ original: "9-inch pie crust", display: "18 unit", scale_factor: "2" },
    amount: { kind: "measured", value: "18", unit: "unit" },
  });
  shows([use(["Left"])], [batch({ inputs: [crust] })]);
  expect(row(/^pie crust/)).toBeVisible();
  expect(row(/^pie crust/)).not.toHaveTextContent(/18|9/);
});

test("each source is one press, and making all takes no amount from stock", async () => {
  const { user, now } = shows(
    [use(["Left"])],
    [batch()],
    [{ ...pin, ...untouched, stock_amount: "80" }],
  );
  await user.click(row(/^Left/));
  expect(screen.getByLabelText("From stock for Left, in g")).toHaveValue("80");
  await user.click(
    screen.getByRole("radio", { name: "Use what there is and buy the rest" }),
  );
  expect(now()).toEqual([
    { ...pin, ...untouched, stock_amount: "80", sourcing: "buy" },
  ]);
  await user.click(screen.getByRole("radio", { name: "Make all of it" }));
  expect(now()).toEqual([
    { ...pin, ...untouched, stock_amount: undefined, sourcing: "make_all" },
  ]);
  expect(screen.queryByLabelText("From stock for Left, in g")).toBeNull();
});

test("extra to make can be kept, and without an amount there is nothing to keep", async () => {
  const { user, now } = shows([use(["Left"])]);
  await user.click(row(/^Left/));
  const keep = () => screen.getByRole("checkbox", { name: /^Keep the extra/ });
  expect(keep()).toBeDisabled();
  expect(keep()).toHaveAccessibleName(
    "Keep the extra as Red sauce · first say how much extra",
  );
  const extra = screen.getByLabelText("Extra Left to make, in g");
  await user.type(extra, "150");
  await user.click(keep());
  expect(now()).toEqual([
    { ...pin, ...untouched, extra_amount: "150", retained_food_id: food.id },
  ]);
  await user.clear(extra);
  expect(keep()).not.toBeChecked();
});

test("a separate batch and a measuring note belong to their use", async () => {
  const { user, now } = shows([use(["Left"]), use(["Right"])]);
  await user.click(row(/^Left/));
  await user.click(
    screen.getByRole("checkbox", { name: "Make a separate batch for Left" }),
  );
  await user.click(screen.getByText("How it is measured"));
  await user.type(screen.getByLabelText("How Left is measured"), "warm");
  expect(now()).toEqual([
    { ...pin, ...untouched, separate: true, measurement_context: "warm" },
  ]);
});

test("a food that is not known cannot be bought, and says why", async () => {
  const { user } = shows([
    use(["Left"], {
      reviewed: snapshot("r1", null),
      supply: supply({ food: null, stored: "0", review: ["unmapped"] }),
    }),
  ]);
  await user.click(row(/^Left/));
  expect(screen.getByRole("radio", { name: /buy the rest/ })).toBeDisabled();
  expect(
    screen.getByText("To buy it, say in Left which food it makes."),
  ).toBeVisible();
});

test("stock that cannot be used is named with its reason", async () => {
  const { user } = shows([
    use(["Left"], {
      supply: supply({
        ...{ stored: "0", coverage: "unknown", review: ["stale", "presence"] },
        recorded: [
          {
            ...{ unit: "g", state: "frozen", basis: "", value: "90" },
            ...{ stale: 1, estimated: 0 },
          },
          {
            ...{ unit: "presence", state: "", basis: "", value: "low" },
            ...{ stale: 0, estimated: 0 },
          },
        ],
      }),
    }),
  ]);
  await user.click(row(/^Left/));
  expect(part()).toHaveTextContent("Not counted: 90 g frozen");
  expect(part()).toHaveTextContent("which needs a count");
  expect(part()).toHaveTextContent(/Not counted: A little(?! presence)/);
});

test("an amount set aside that is not needed can be released", async () => {
  const { user, now } = shows(
    [use(["Left"], { supply: supply({ held: "70", stock_amount: "150" }) })],
    [batch()],
    [{ ...pin, ...untouched, stock_amount: "150" }],
  );
  await user.click(row(/^Left/));
  expect(screen.getByText("70 g is set aside but not needed.")).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: "Take only what Left needs" }),
  );
  expect(now()).toEqual([{ ...pin, ...untouched, stock_amount: undefined }]);
});

test("food that is always there takes no amount from stock", async () => {
  const { user } = shows([
    use(["Left"], { supply: supply({ coverage: "always", stored: "120" }) }),
  ]);
  await user.click(row(/^Left/));
  expect(screen.queryByLabelText(/^From stock/)).toBeNull();
});

test.each([food.id, null])(
  "a newer version keeps the source and drops what no longer applies (%s)",
  async (food_id) => {
    const { user, now } = shows(
      [
        use(["Left"], {
          ...{ flags: ["changed"], batch_id: null },
          current: snapshot("r2", food_id),
          supply: supply({ stored: "0", made: "0", unresolved: "120" }),
        }),
      ],
      [],
      [
        {
          ...{ ...pin, ...untouched, sourcing: "buy", stock_amount: "80" },
          ...{ extra_amount: "10", retained_food_id: food.id },
        },
      ],
    );
    expect(part()).toHaveTextContent("Changed since last review");
    expect(part()).toHaveTextContent(/It made .*400 g, and makes .*200 g now/);
    await user.click(row("Use the newer Left"));
    expect(now()).toEqual([
      {
        ...{ ...pin, ...untouched, revision_id: "r2" },
        ...{ sourcing: food_id ? "buy" : undefined, stock_amount: "80" },
      },
    ]);
  },
);

test("an amount of a batch is written to every use that shares it", async () => {
  const paths = [["Left"], ["Pie", "Filling"]];
  const { user, now } = shows(
    paths.map((path) => use(path)),
    [
      batch({
        paths,
        inputs: [
          input("tomato"),
          input("bay leaf", {
            ...{ display: null, recipe_scaling: true, set_by_recipe: true },
            ...{ pending: "custom_scale" },
            proposed: { display: "3 unit", estimated: false },
          }),
        ],
      }),
    ],
  );
  await user.click(row(/^tomato/));
  const mode = screen.getByRole("combobox", { name: /^Amount of tomato for/ });
  await user.selectOptions(mode, "Keep the original amount");
  expect(now()).toEqual(
    paths.map((path) =>
      expect.objectContaining({
        path,
        selections: {
          tomato: expect.objectContaining({ scale_mode: "fixed" }),
        },
      }),
    ),
  );
  // An amount that waits for an answer is named on its button.
  await user.click(row(/^bay leaf/));
  await user.selectOptions(
    screen.getByRole("combobox", { name: /^Amount of bay leaf for/ }),
    "Multiply the original amount",
  );
  await user.click(row(/^Use 3 .*bay leaf$/));
  for (const choice of now())
    expect(choice.selections["bay leaf"]).toMatchObject({
      scale_mode: "normal",
    });
});

test("what cannot be worked out says why, unless stock covers it", () => {
  shows(
    [
      use(["Left"], {
        ...{ flags: ["incompatible"], supply: undefined },
      }),
      use(["Right"], { supply: undefined }),
      use(["Third"], {
        supply: supply({ stored: "120", made: "0", coverage: "covered" }),
      }),
    ],
    [batch({ problem: "incompatible", total: null, inputs: [] })],
  );
  const [left, right, third] = screen.getAllByRole("listitem");
  expect(left).toHaveTextContent("Unit does not match the yield");
  expect(right).toHaveTextContent("Another use in its batch is blocked.");
  expect(third).not.toHaveTextContent("Not sure");
});

test.each([
  ["scale_limit", "2500", "This needs more than 1000 batches."],
  ["scale_limit", null, "This batch's amount is too precise to calculate."],
  [
    "scale_conflict",
    "1/2",
    "The recipe's fixed amounts exceed this batch size.",
  ],
])("a %s batch at %s says its reason", (problem, scale, reason) => {
  shows(
    [use(["Left"], { supply: undefined })],
    [batch({ problem, scale, total: scale, inputs: [] })],
  );
  expect(screen.getByText(reason)).toBeVisible();
});

test("too many linked recipes are said once", () => {
  shows([], [], [], {
    expansion: { complete: false, problem: "too_many_paths" },
  });
  expect(part()).toHaveTextContent(
    "There are too many linked recipes to work them out.",
  );
});
