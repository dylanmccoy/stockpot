import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test } from "vitest";
import { CookPlanPanel } from "./CookPlanPanel";
import { RequestError, type Recipe } from "./api";
import { renderPanel, scripted } from "./fakeServer";

const request = scripted();
beforeEach(() => {
  sessionStorage.clear();
  sessionStorage.setItem("platform-token", "test");
});

const recipe: Recipe = {
  id: "recipe",
  revision_id: "rev",
  number: 1,
  document: { version: 1, title: "Dinner", ingredients: [], steps: [] },
};
const food = { id: "red-food", name: "Red sauce" };
const output = (food_id: string | null = food.id) => ({
  id: "red",
  label: "Sauce",
  food_id,
  yield: { amount: "400", unit: "g" },
});
const snapshot = (id: string, number: number, food_id?: string | null) => ({
  revision_id: id,
  number,
  title: "Sauce",
  output: output(food_id),
});
const supply = (over: Record<string, unknown> = {}) => ({
  unit: "g",
  needed: "120",
  stored: "100",
  bought: "0",
  made: "20",
  unresolved: "0",
  held: "0",
  sourcing: "make",
  stock_amount: null,
  coverage: "short",
  review: [] as string[],
  food,
  shares: [],
  recorded: [] as unknown[],
  ...over,
});
const linked = (path: string, over: Record<string, unknown> = {}) => ({
  path: [path],
  label: path,
  title: path,
  recipe_id: "sauce",
  revision_id: "r1",
  output_id: "red",
  amount: "120",
  unit: "g",
  demand: "120",
  demand_unit: "g",
  separate: false,
  flags: [] as string[],
  reviewed: snapshot("r1", 1),
  current: snapshot("r1", 1),
  batch_id: null as string | null,
  supply: supply(),
  ...over,
});
const balance = {
  food_id: food.id,
  food: "Red sauce",
  unit: "g",
  state: "",
  basis: "",
  version: 1,
  estimated: false,
  recorded: "150",
  allocated: "100",
  held: "0",
  remaining: "50",
};
const plan = (uses: unknown[], over: Record<string, unknown> = {}) => ({
  version: 0,
  revision_id: "rev",
  current_revision: "rev",
  scale: "1",
  selections: {},
  requirements: [],
  steps: [],
  unresolved: [],
  component_choices: [],
  uses,
  batches: [],
  prepared_stock: [balance],
  expansion: { complete: true, problem: null },
  ...over,
});

async function open(first: unknown) {
  const user = userEvent.setup();
  request.mockResolvedValueOnce(first);
  renderPanel(<CookPlanPanel recipe={recipe} />);
  await user.click(screen.getByRole("button", { name: "Open cooking plan" }));
  await screen.findByRole("region", { name: "Linked recipes" });
  return user;
}
const sent = () =>
  (request.mock.lastCall![2] as { component_choices: unknown[] })
    .component_choices;
const pin = { path: ["Left"], revision_id: "r1", output_id: "red" };
const untouched = { separate: false, selections: {}, measurement_context: "" };

test("each use shows what is stored, bought and made and what is left of the balance", async () => {
  await open(
    plan([
      linked("Left"),
      linked("Right", {
        supply: supply({
          needed: "80",
          stored: "50",
          bought: "30",
          made: "0",
          sourcing: "buy",
          coverage: "short",
        }),
      }),
    ]),
  );
  const section = screen.getByRole("region", { name: "Linked recipes" });
  expect(section).toHaveTextContent("Stored 100 g · Buy 0 g · Make 20 g");
  expect(section).toHaveTextContent("Stored 50 g · Buy 30 g · Make 0 g");
  expect(section).toHaveTextContent("Not fully covered by stock");
  const stock = screen.getByRole("region", { name: "Prepared stock" });
  expect(stock).toHaveTextContent(
    "Red sauce · 150 g recorded · 100 g planned here · 50 g left",
  );
  expect(stock).toHaveTextContent(
    "Planned only. Nothing is taken from or added to stock until you record it.",
  );
  expect(section).toHaveTextContent(
    "Portions you choose to buy go on the shopping list with the rest.",
  );
});

test("choosing a source previews at once and names its use", async () => {
  const user = await open(plan([linked("Left")]));
  const source = screen.getByRole("combobox", { name: "Source for Left" });
  expect(source).toHaveValue("make");
  request.mockResolvedValueOnce(
    plan([linked("Left")], {
      component_choices: [{ ...pin, ...untouched, sourcing: "buy" }],
    }),
  );
  await user.selectOptions(source, "Buy remainder");
  await screen.findByText("Preview updated. Save to keep these choices.");
  expect(request).toHaveBeenLastCalledWith(
    "/recipes/recipe/cooking-plan/preview",
    "POST",
    expect.anything(),
  );
  expect(sent()).toEqual([{ ...pin, ...untouched, sourcing: "buy" }]);
});

test("a typed amount waits for preview and clearing it returns to automatic", async () => {
  const user = await open(plan([linked("Left")]));
  const amount = screen.getByRole("textbox", {
    name: "From stock for Left (g)",
  });
  expect(amount).toHaveValue("");
  await user.type(amount, "80");
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce(
    plan([linked("Left")], {
      component_choices: [{ ...pin, ...untouched, stock_amount: "80" }],
    }),
  );
  await user.click(screen.getByRole("button", { name: "Preview plan" }));
  await screen.findByText("Preview updated. Save to keep these choices.");
  expect(sent()).toEqual([{ ...pin, ...untouched, stock_amount: "80" }]);

  await user.clear(
    screen.getByRole("textbox", { name: "From stock for Left (g)" }),
  );
  request.mockResolvedValueOnce(plan([linked("Left")]));
  await user.click(screen.getByRole("button", { name: "Preview plan" }));
  expect(sent()).toEqual([{ ...pin, ...untouched }]);
});

test("a recipe's plan shows saved fractions as decimals and typed ones as typed", async () => {
  const saved = { stock_amount: "59147/250", extra_amount: "5/2" };
  const user = await open(
    plan([linked("Left")], {
      component_choices: [{ ...pin, ...untouched, ...saved }],
    }),
  );
  const stock = screen.getByRole("textbox", {
    name: "From stock for Left (g)",
  });
  const extra = screen.getByRole("textbox", {
    name: "Extra to make for Left (g)",
  });
  expect(stock).toHaveValue("236.588");
  expect(extra).toHaveValue("2.5");
  for (const box of [stock, extra]) {
    await user.clear(box);
    await user.type(box, "3/10");
    expect(box).toHaveValue("3/10");
  }
  request.mockResolvedValueOnce(plan([linked("Left")]));
  await user.click(screen.getByRole("button", { name: "Preview plan" }));
  expect(sent()).toEqual([
    { ...pin, ...untouched, stock_amount: "3/10", extra_amount: "3/10" },
  ]);
});

test("make all takes no explicit amount", async () => {
  const user = await open(
    plan([linked("Left")], {
      component_choices: [{ ...pin, ...untouched, stock_amount: "80" }],
    }),
  );
  request.mockResolvedValueOnce(
    plan([linked("Left", { supply: supply({ sourcing: "make_all" }) })]),
  );
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Source for Left" }),
    "Make all",
  );
  expect(sent()).toEqual([{ ...pin, ...untouched, sourcing: "make_all" }]);
  expect(
    screen.queryByRole("textbox", { name: "From stock for Left (g)" }),
  ).toBeNull();
});

test("an unmapped output says why it cannot be bought", async () => {
  await open(
    plan(
      [
        linked("Left", {
          reviewed: snapshot("r1", 1, null),
          supply: supply({
            stored: "0",
            made: "120",
            food: null,
            coverage: "unknown",
            review: ["unmapped"],
          }),
        }),
      ],
      { prepared_stock: [] },
    ),
  );
  expect(screen.getByRole("option", { name: "Buy remainder" })).toBeDisabled();
  expect(
    screen.getByText("Link a food to this output in Left to buy it."),
  ).toBeInTheDocument();
  const section = screen.getByRole("region", { name: "Linked recipes" });
  expect(section).toHaveTextContent("Stock unknown");
  expect(section).toHaveTextContent("No food is linked to this output");
});

test("stock that cannot be used is listed with its reason", async () => {
  await open(
    plan(
      [
        linked("Left", {
          supply: supply({
            stored: "0",
            made: "120",
            coverage: "unknown",
            review: ["measure", "stale", "presence", "state", "untracked"],
            recorded: [
              {
                unit: "jar",
                state: "",
                basis: "large",
                value: "2",
                stale: 0,
                estimated: 0,
              },
              {
                unit: "g",
                state: "frozen",
                basis: "",
                value: "90",
                stale: 1,
                estimated: 0,
              },
            ],
          }),
        }),
      ],
      { prepared_stock: [] },
    ),
  );
  const section = screen.getByRole("region", { name: "Linked recipes" });
  for (const words of [
    "A balance cannot be converted to this unit",
    "A balance needs a new count",
    "Only presence is recorded, not an amount",
    "A balance with a state is not used",
    "This food is not tracked",
    "Not counted: 2 jar large",
    "Not counted: 90 g frozen · Count required",
  ])
    expect(section).toHaveTextContent(words);
});

test("an unused explicit amount is shown and can be released", async () => {
  const user = await open(
    plan(
      [
        linked("Left", {
          supply: supply({
            stored: "80",
            made: "0",
            held: "70",
            stock_amount: "150",
            coverage: "covered",
          }),
        }),
      ],
      { component_choices: [{ ...pin, ...untouched, stock_amount: "150" }] },
    ),
  );
  expect(
    screen.getByText("70 g is held for this use but not needed."),
  ).toBeInTheDocument();
  request.mockResolvedValueOnce(plan([linked("Left")]));
  await user.click(
    screen.getByRole("button", { name: "Allocate automatically for Left" }),
  );
  expect(sent()).toEqual([{ ...pin, ...untouched }]);
});

test("planned extra is off by default and can name a food to keep it as", async () => {
  const user = await open(plan([linked("Left")]));
  const keep = () =>
    screen.getByRole("checkbox", {
      name: "Plan to keep the extra as Red sauce, for Left",
    });
  expect(keep()).not.toBeChecked();
  expect(keep()).toBeDisabled();
  const extra = screen.getByRole("textbox", {
    name: "Extra to make for Left (g)",
  });
  await user.type(extra, "150");
  await user.click(keep());
  request.mockResolvedValueOnce(
    plan([linked("Left")], {
      component_choices: [
        {
          ...pin,
          ...untouched,
          extra_amount: "150",
          retained_food_id: food.id,
        },
      ],
      batches: [
        {
          batch_id: "shared",
          revision_id: "r1",
          output_id: "red",
          title: "Sauce",
          output_label: "Sauce",
          paths: [["Left"]],
          needed: "50",
          extra: "150",
          total: "200",
          unit: "g",
          yield: { amount: "400", unit: "g" },
          scale: "1/2",
          problem: null,
          inputs: [],
          unresolved: [],
          retained: [
            {
              path: ["Left"],
              amount: "150",
              food_id: food.id,
              food: "Red sauce",
            },
          ],
        },
      ],
    }),
  );
  await user.click(screen.getByRole("button", { name: "Preview plan" }));
  expect(sent()).toEqual([
    { ...pin, ...untouched, extra_amount: "150", retained_food_id: food.id },
  ]);
  const batch = await screen.findByRole("group", {
    name: "Sauce batch for Left",
  });
  expect(batch).toHaveTextContent("Includes 150 g planned extra");
  expect(batch).toHaveTextContent("Plan to keep 150 g as Red sauce");
  // Without an extra amount there is nothing to keep.
  await user.clear(
    screen.getByRole("textbox", { name: "Extra to make for Left (g)" }),
  );
  expect(keep()).not.toBeChecked();
});

test("approving a changed child keeps the source and drops what no longer applies", async () => {
  const stored = {
    ...pin,
    ...untouched,
    sourcing: "buy",
    stock_amount: "80",
    extra_amount: "10",
    retained_food_id: food.id,
  };
  const changed = (food_id: string | null) =>
    plan(
      [
        linked("Left", {
          flags: ["changed"],
          current: snapshot("r2", 2, food_id),
          supply: supply({ stored: "0", made: "0", unresolved: "120" }),
        }),
      ],
      { component_choices: [stored] },
    );
  const user = await open(changed(food.id));
  request.mockResolvedValueOnce(plan([linked("Left")]));
  await user.click(
    screen.getByRole("button", { name: "Use current revision for Left" }),
  );
  expect(sent()).toEqual([
    {
      ...pin,
      ...untouched,
      revision_id: "r2",
      sourcing: "buy",
      stock_amount: "80",
    },
  ]);
});

test("approving an output without a food stops buying it", async () => {
  const user = await open(
    plan(
      [
        linked("Left", {
          flags: ["changed"],
          current: snapshot("r2", 2, null),
          supply: supply({ stored: "0", made: "0", unresolved: "120" }),
        }),
      ],
      { component_choices: [{ ...pin, ...untouched, sourcing: "buy" }] },
    ),
  );
  request.mockResolvedValueOnce(plan([linked("Left")]));
  await user.click(
    screen.getByRole("button", { name: "Use current revision for Left" }),
  );
  expect(sent()).toEqual([{ ...pin, ...untouched, revision_id: "r2" }]);
});

test("a merge conflict says which source each side chose and keeps mine", async () => {
  const user = await open(plan([linked("Left")]));
  request.mockResolvedValueOnce(plan([linked("Left")]));
  await user.type(
    screen.getByRole("textbox", { name: "From stock for Left (g)" }),
    "80",
  );
  request
    .mockReset()
    .mockRejectedValueOnce(
      new RequestError("Plan changed.", 409, { code: "cooking_plan_changed" }),
    )
    .mockResolvedValueOnce(
      plan([linked("Left")], {
        version: 5,
        component_choices: [{ ...pin, ...untouched, sourcing: "buy" }],
      }),
    );
  await user.click(screen.getByRole("button", { name: "Save cooking plan" }));
  await user.click(
    await screen.findByRole("button", { name: "Compare latest plan" }),
  );
  await user.click(
    await screen.findByRole("button", {
      name: "Keep my edits against latest plan",
    }),
  );
  const conflicts = screen.getByRole("region", {
    name: "Merged plan conflicts",
  });
  expect(within(conflicts).getByRole("listitem")).toHaveTextContent(
    "Linked recipe Left · Yours Revision r1 · 80 from stock · Latest Revision r1 · Buy remainder",
  );
  expect(
    screen.getByRole("textbox", { name: "From stock for Left (g)" }),
  ).toHaveValue("80");
});

test("a use with nothing left to make is not reported as blocked by its batch", async () => {
  await open(
    plan(
      [
        linked("Left", {
          batch_id: "shared",
          supply: supply({ stored: "120", made: "0", coverage: "covered" }),
        }),
      ],
      {
        batches: [
          {
            batch_id: "shared",
            revision_id: "r1",
            output_id: "red",
            title: "Sauce",
            output_label: "Sauce",
            paths: [["Left"]],
            total: null,
            unit: "g",
            yield: { amount: "400", unit: "g" },
            scale: null,
            problem: "incompatible",
            inputs: [],
            unresolved: [],
          },
        ],
      },
    ),
  );
  const [entry] = within(
    screen.getByRole("region", { name: "Linked recipes" }),
  ).getAllByRole("listitem");
  expect(entry).not.toHaveTextContent("Not expanded");
});

test("an always available food takes no amount from stock", async () => {
  await open(
    plan([
      linked("Left", {
        supply: supply({ stored: "120", made: "0", coverage: "always" }),
      }),
    ]),
  );
  expect(
    screen.queryByRole("textbox", { name: "From stock for Left (g)" }),
  ).toBeNull();
});

test("a level that is not counted reads as a word", async () => {
  await open(
    plan(
      [
        linked("Left", {
          supply: supply({
            stored: "0",
            made: "120",
            coverage: "unknown",
            review: ["presence"],
            recorded: [
              {
                unit: "presence",
                state: "",
                basis: "",
                value: "low",
                stale: 0,
                estimated: 0,
              },
            ],
          }),
        }),
      ],
      { prepared_stock: [] },
    ),
  );
  expect(
    screen.getByRole("region", { name: "Linked recipes" }),
  ).toHaveTextContent(/Not counted: A little(?! presence)/);
});
