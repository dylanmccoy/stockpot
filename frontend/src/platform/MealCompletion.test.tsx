import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { CookSession } from "./CookSession";
import { inTurn, lost, refuse, renderPanel, sent, serve } from "./fakeServer";

const scopes = [
  { scope_id: "one", dish_id: "one", batch_id: null, title: "Pastry" },
  { scope_id: "two", dish_id: "two", batch_id: null, title: "Potatoes" },
];
/** A dish as a review or record holds it. */
const dish = (index: number) => ({
  ...scopes[index],
  dish_title: scopes[index].title,
  dish_number: index + 1,
  fresh: [],
  output: null,
});
const progress = (over: object = {}) => ({
  id: "k",
  version: 1,
  state: "active",
  checks: [],
  checks_version: 1,
  paused_at: null,
  timers: [],
  cook_records: [],
  schedule_version: null,
  ...over,
});
const session = (over: object = {}) => ({
  ...progress(),
  read_at: new Date().toISOString(),
  started_at: "2026-12-23T10:00:00+00:00",
  started_by: "alice",
  cook_record_id: null,
  schedule: null,
  snapshot: {
    meal: null,
    scopes,
    dishes: scopes.map(({ dish_id, title }) => ({
      dish_id,
      title,
      scale: "1",
      uses: [],
      batches: [],
      requirements: [],
      steps: [],
      document: { version: 1, title, ingredients: [], steps: [] },
    })),
    warnings: [],
    expansion: { complete: true, problem: null },
  },
  ...over,
});
const line = (over: object = {}) => ({
  line_id: "butter",
  kind: "raw",
  original: "100 g butter",
  food: "Butter",
  unit: "g",
  requested: "100",
  optional: false,
  estimated: false,
  available: "100",
  on_hand: [
    { unit: "g", state: "", basis: "", value: "100", estimated: false },
  ],
  unused: [],
  needs_approval: false,
  actual: "100",
  changes: [],
  reason: "Deducted",
  ...over,
});
const review = (
  id = "r",
  first: object[] = [line()],
  second: object[] = [],
) => ({
  id,
  cook_session_id: "k",
  reviewed_by: "alice",
  reviewed_at: "2026-12-23T18:00:00+00:00",
  meal_name: null,
  pins: [],
  warnings: [],
  expansion: { complete: true, problem: null },
  scopes: [
    { ...dish(0), lines: first },
    { ...dish(1), lines: second },
  ],
});
const record = {
  ...review("record"),
  created_at: "2026-12-23T18:05:00+00:00",
  recorded_by: "alice",
  deducted: true,
};
const done = {
  ...progress({
    version: 2,
    state: "completed",
    cook_records: [{ id: "record", scope_ids: ["one", "two"] }],
  }),
  cook_record: record,
};

const READ = "GET /cook-sessions/k";
const LIST = "GET /cook-sessions/k/cook-reviews";
const REVIEW = "POST /cook-sessions/k/cook-reviews";
const COMPLETE = "POST /cook-sessions/k/complete";
const NOTHING = "Nothing was recorded, and nothing was taken from stock.";
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const start = () => button("Review and record this meal");
const panel = () =>
  within(screen.getByRole("region", { name: "Record this meal" }));
const amount = (food = "Butter", dish = "Dish 1: Pastry") =>
  screen.getByRole("textbox", {
    name: new RegExp(`^Amount used .*for ${food}, .* in ${dish}$`),
  });

async function mount(routes: Record<string, unknown>) {
  const calls = serve({
    [READ]: session(),
    [LIST]: { cook_reviews: [] },
    [REVIEW]: review(),
    ...routes,
  });
  const props = {
    keepAwake: false,
    onKeepAwake: vi.fn(),
    onOpenRecipe: vi.fn(),
    onList: vi.fn(),
    onMissing: vi.fn(),
    onEnded: vi.fn(),
    onClose: vi.fn(),
  };
  const view = renderPanel(<CookSession id="k" {...props} />);
  await screen.findByText(/^Started /);
  return { calls, props, user: userEvent.setup(), ...view };
}
async function reviewed(routes: Record<string, unknown> = {}) {
  const view = await mount(routes);
  await view.user.click(start());
  expect(
    await screen.findByRole("heading", {
      name: /^Review what this meal takes/,
    }),
  ).toHaveFocus();
  return view;
}

test("a review is edited, recorded once and shown as its record", async () => {
  const { calls, user } = await reviewed({ [COMPLETE]: done });
  expect(sent(calls, REVIEW)[0].body).toMatchObject({ version: 1 });
  await user.clear(amount());
  await user.type(amount(), "80");
  expect(screen.getByText("Takes 80 g.")).toBeVisible();
  await user.type(screen.getByRole("textbox", { name: /^Note/ }), "Cold");
  await user.click(button("Record this meal"));
  expect(
    await screen.findByText("The meal is recorded, and its stock is updated."),
  ).toBeVisible();
  expect(sent(calls, COMPLETE).map((c) => c.body)).toEqual([
    {
      operation_id: expect.any(String),
      version: 1,
      review_id: "r",
      deduct: true,
      edits: [
        {
          scope_id: "one",
          line_id: "butter",
          amount: "80",
          skip: false,
          accept_estimate: false,
          note: "Cold",
        },
      ],
      outputs: [],
    },
  ]);
  expect(screen.getByRole("region", { name: "Cook record" })).toBeVisible();
  expect(screen.getByRole("heading", { level: 2 })).toHaveFocus();
  expect(screen.queryByRole("button", { name: /Abandon|Record/ })).toBeNull();
});

test("declines an estimate that is not accepted", async () => {
  const guess = (line_id: string) =>
    line({ line_id, estimated: true, needs_approval: true, actual: "0" });
  const { calls, user } = await reviewed({
    [REVIEW]: review(
      "r",
      [guess("butter"), line({ line_id: "exact" })],
      [guess("butter")],
    ),
    [COMPLETE]: done,
  });
  await user.click(
    screen.getByRole("checkbox", { name: /^Accept the estimate .*Dish 2/ }),
  );
  await user.click(button("Record this meal"));
  await screen.findByText(/^The meal is recorded/);
  expect(sent(calls, COMPLETE)[0].body.edits).toEqual(
    [
      ["one", false],
      ["two", true],
    ].map(([scope_id, accept_estimate]) => ({
      scope_id,
      line_id: "butter",
      amount: null,
      skip: false,
      accept_estimate,
      note: "",
    })),
  );
});

test("a rounded amount left alone is not an edit", async () => {
  const exact = "473176473/1000000";
  const { calls, user } = await reviewed({
    [REVIEW]: review("r", [
      line({ requested: exact, actual: exact, available: "500" }),
    ]),
    [COMPLETE]: done,
  });
  expect(amount()).toHaveValue("473");
  await user.type(amount(), "0");
  await user.type(amount(), "{Backspace}");
  await user.click(button("Record this meal"));
  await screen.findByText(/^The meal is recorded/);
  expect(sent(calls, COMPLETE)[0].body.edits).toMatchObject([
    { amount: exact },
  ]);
});

test("a refused completion keeps the edits and waits", async () => {
  const less = line({
    available: "60",
    actual: "60",
    reason: "Current stock limited deduction",
  });
  const { calls, user } = await reviewed({
    [REVIEW]: inTurn(review(), review("fresh", [less])),
    [COMPLETE]: inTurn(
      refuse(409, { code: "stock_changed", message: "Changed" }),
      done,
    ),
  });
  await user.clear(amount());
  await user.type(amount(), "80");
  await user.click(button("Record this meal"));
  const notice = await screen.findByText(/^Stock changed after this review\./);
  await waitFor(() =>
    expect(notice).toHaveTextContent(
      NOTHING + " This is a new review with your changes kept.",
    ),
  );
  expect(screen.getByText("Changed since your last review.")).toBeVisible();
  expect(panel().getByText(/It was going to take 100 g/)).toBeVisible();
  expect(amount()).toHaveValue("80");
  expect(
    screen.getByText("Takes 60 g. Current stock limited deduction."),
  ).toBeVisible();
  expect(sent(calls, COMPLETE)).toHaveLength(1);
  expect(screen.queryByText("Recorded.")).toBeNull();
  await user.click(button("Record this meal"));
  await screen.findByText(/^The meal is recorded/);
  expect(sent(calls, COMPLETE)[1].body).toMatchObject({
    review_id: "fresh",
    edits: [{ amount: "80" }],
  });
  expect(sent(calls, COMPLETE)[1].body.operation_id).not.toBe(
    sent(calls, COMPLETE)[0].body.operation_id,
  );
});

test("progress changed elsewhere is shown before the cook records again", async () => {
  const { calls, user } = await reviewed({
    [COMPLETE]: inTurn(
      refuse(409, {
        code: "cook_session_changed",
        message: "Changed",
        ...progress({ version: 2, paused_at: "2026-12-23T18:01:00+00:00" }),
      }),
      done,
    ),
  });
  await user.click(screen.getByRole("checkbox", { name: /^Skip for Butter/ }));
  await user.click(button("Record this meal"));
  expect(await screen.findByText(/because the pause of/)).toBeVisible();
  expect(screen.getByText("Cooking is paused")).toBeVisible();
  expect(screen.getByRole("checkbox", { name: /^Skip/ })).toBeChecked();
  expect(sent(calls, COMPLETE)).toHaveLength(1);
  await user.click(button("Record this meal"));
  await screen.findByText(/^The meal is recorded/);
  expect(sent(calls, COMPLETE)[1].body).toMatchObject({
    version: 2,
    review_id: "r",
    edits: [{ skip: true }],
  });
});

test("an unanswered completion claims nothing and repeats once", async () => {
  const { calls, user } = await reviewed({ [COMPLETE]: inTurn(lost, done) });
  await user.clear(amount());
  await user.type(amount(), "80");
  await user.click(button("Record this meal"));
  expect(
    await screen.findByText(/^No answer came, so it may or may not/),
  ).toBeVisible();
  expect(amount()).toHaveValue("80");
  expect(document.body).not.toHaveTextContent(/is recorded|Recorded\./);
  expect(sent(calls, COMPLETE)).toHaveLength(1);
  await user.click(button("Record this meal"));
  await screen.findByText(/^The meal is recorded/);
  const [first, second] = sent(calls, COMPLETE).map((c) => c.body);
  expect(second).toEqual(first);
});

test("a review discarded elsewhere is replaced, with the edits kept", async () => {
  const gone = line({ available: null, reason: "Not tracked in stock" });
  const { calls, user } = await reviewed({
    [REVIEW]: inTurn(review(), review("fresh", [gone])),
    [COMPLETE]: inTurn(refuse(404, "Not found"), done),
  });
  await user.click(screen.getByRole("checkbox", { name: /^Skip/ }));
  await user.type(screen.getByRole("textbox", { name: /^Note/ }), "Cold");
  await user.click(button("Record this meal"));
  expect(
    await screen.findByText(/^This review was replaced or discarded\./),
  ).toBeVisible();
  expect(
    await screen.findByText(
      /Your change to Butter no longer applies: Not tracked in stock\./,
    ),
  ).toBeVisible();
  // The note says nothing about stock, so it stays.
  expect(screen.getByRole("textbox", { name: /^Note/ })).toHaveValue("Cold");
  await user.click(button("Record this meal"));
  await screen.findByText(/^The meal is recorded/);
  expect(sent(calls, COMPLETE)[1].body.edits).toEqual([
    {
      scope_id: "one",
      line_id: "butter",
      amount: null,
      skip: false,
      accept_estimate: false,
      note: "Cold",
    },
  ]);
});

test("a completion refused as already recorded shows the record", async () => {
  const { user } = await reviewed({
    [READ]: inTurn(
      session(),
      session({
        version: 2,
        state: "completed",
        cook_record_id: "record",
        cook_records: [{ id: "record", scope_ids: ["one", "two"] }],
      }),
    ),
    [COMPLETE]: refuse(409, {
      code: "already_closed",
      message: "Closed",
      state: "completed",
    }),
    "GET /cook-records/meals/record": record,
  });
  await user.click(button("Record this meal"));
  expect(
    await screen.findByText("This cook session was already recorded."),
  ).toBeVisible();
  expect(
    await screen.findByRole("region", { name: "Cook record" }),
  ).toBeVisible();
});

test("each line reads without color and names its dish", async () => {
  await reviewed({
    [REVIEW]: review(
      "r",
      [
        line({
          line_id: "p",
          kind: "prepared",
          original: "Sauce",
          food: "Red sauce",
        }),
        line({
          available: "60",
          actual: "60",
          reason: "Current stock limited deduction",
        }),
      ],
      [
        line({
          estimated: true,
          needs_approval: true,
          actual: "0",
          reason: "Estimate not approved",
        }),
        line({
          line_id: "x",
          original: "Salt to taste",
          food: "Salt",
          requested: null,
          unit: null,
          available: null,
          actual: "0",
          reason: "Not tracked in stock",
        }),
      ],
    ),
  });
  const pastry = within(
    screen.getByRole("region", { name: "Stock for Dish 1: Pastry" }),
  );
  expect(
    pastry.getAllByRole("heading", { level: 5 }).map((h) => h.textContent),
  ).toEqual(["Portions made earlier", "Ingredients"]);
  expect(
    pastry.getByText("Takes 60 g. Current stock limited deduction."),
  ).toBeVisible();
  const potatoes = within(
    screen.getByRole("region", { name: "Stock for Dish 2: Potatoes" }),
  );
  expect(
    potatoes.getByText(/^Takes nothing, because an estimate is involved\./),
  ).toBeVisible();
  expect(potatoes.getByText(/Available about 100 g/)).toBeVisible();
  expect(
    potatoes.getByText(/Not taken from stock\. Not tracked in stock\./),
  ).toBeVisible();
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("checkbox", {
      name: "Accept the estimate for Butter, 100 g butter, in Dish 2: Potatoes",
    }),
  );
  expect(potatoes.getByText("Takes 100 g.")).toBeVisible();
  // The estimate is now taken too, so the other butter line may find less or more.
  expect(
    pastry.getByText(
      "Takes up to 100 g, depending on your other changes to Butter.",
    ),
  ).toBeVisible();
  for (const control of panel().getAllByRole("textbox"))
    expect(control).toHaveAccessibleName(/ for .*, in Dish [12]: /);
});

test("recording without stock says so and offers no deduction controls", async () => {
  const { calls, user } = await reviewed({
    [COMPLETE]: { ...done, cook_record: { ...record, deducted: false } },
  });
  await user.click(
    screen.getByRole("checkbox", { name: "Take these amounts from stock" }),
  );
  expect(screen.getByText("Takes nothing from stock.")).toBeVisible();
  expect(screen.queryByRole("checkbox", { name: /^Skip/ })).toBeNull();
  await user.click(button("Record without taking from stock"));
  expect(
    await screen.findByText(
      "The meal is recorded. Nothing was taken from stock.",
    ),
  ).toBeVisible();
  expect(sent(calls, COMPLETE)[0].body).toMatchObject({ deduct: false });
});

test("a waiting review can be opened or discarded", async () => {
  const waiting = { ...review("theirs"), reviewed_by: "mia" };
  const DISCARD = "DELETE /cook-sessions/k/cook-reviews/theirs";
  const { calls, user } = await mount({
    [LIST]: inTurn({ cook_reviews: [waiting] }, { cook_reviews: [] }),
    [DISCARD]: { cancelled: true },
  });
  await user.click(
    await screen.findByRole("button", { name: /^Open the review by mia from/ }),
  );
  expect(screen.getByText(/^Reviewed .* by mia\./)).toBeVisible();
  expect(sent(calls, REVIEW)).toEqual([]);
  await user.click(button("Discard this review"));
  await waitFor(() => expect(start()).toHaveFocus());
  expect(sent(calls, DISCARD)).toHaveLength(1);
  expect(sent(calls, LIST)).toHaveLength(2);
  expect(screen.queryByText(/is waiting/)).toBeNull();
});

test("a late reply reaches no other account or cook session", async () => {
  let answer!: (reply: object) => void;
  const { user, unmount, props } = await reviewed({
    [COMPLETE]: () => new Promise((resolve) => (answer = resolve)),
  });
  await user.click(button("Record this meal"));
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => answer(done));
  expect(document.body).not.toHaveTextContent(/is recorded|Recorded\./);
  unmount();
  serve({
    "GET /cook-sessions/other": session({ id: "other" }),
    "GET /cook-sessions/other/cook-reviews": { cook_reviews: [] },
  });
  renderPanel(<CookSession id="other" {...props} />);
  await screen.findByText(/^Started /);
  expect(document.body).not.toHaveTextContent(/is recorded|Recorded\./);
  expect(start()).toBeVisible();
});

test("a typed amount follows its line into another unit", async () => {
  const cups = line({
    unit: "ml",
    requested: "240",
    actual: "240",
    available: "1000",
  });
  const grams = line({
    unit: "g",
    requested: "120",
    actual: "120",
    available: "900",
  });
  const { calls, user } = await reviewed({
    [REVIEW]: inTurn(review("r", [cups]), review("fresh", [grams])),
    [COMPLETE]: inTurn(
      refuse(409, { code: "stock_changed", message: "Changed" }),
      done,
    ),
  });
  await user.clear(amount());
  await user.type(amount(), "200");
  await user.click(button("Record this meal"));
  expect(
    await screen.findByText(
      /Butter is now measured in g, so your 200 ml became 100 g\./,
    ),
  ).toBeVisible();
  expect(amount()).toHaveValue("100");
  expect(screen.getByText("Takes 100 g.")).toBeVisible();
  await user.click(button("Record this meal"));
  await screen.findByText(/^The meal is recorded/);
  expect(sent(calls, COMPLETE)[1].body.edits).toMatchObject([
    { amount: "100" },
  ]);
});

test("stock a line cannot use is shown and never called none", async () => {
  const frozen = { unit: "g", state: "frozen", basis: "", estimated: false };
  const reason =
    "Not enough stock that this line can use. It could not use other stock of this food";
  const { user } = await reviewed({
    [REVIEW]: review("r", [
      line({
        available: "0",
        actual: "0",
        on_hand: [],
        unused: [
          { ...frozen, value: "300", stale: false },
          { ...frozen, state: "", value: "500", stale: true },
        ],
        reason,
      }),
    ]),
  });
  expect(
    screen.getByText(
      /Can use 0 g · In stock but not used for this line: 300 g \(frozen\), 500 g \(waiting for a new count\)$/,
    ),
  ).toBeVisible();
  expect(document.body).not.toHaveTextContent(/Available/);
  await user.clear(amount());
  await user.type(amount(), "80");
  expect(screen.getByText(`Takes 0 g. ${reason}.`)).toBeVisible();
});

test("an amount above what is there takes what the line can use", async () => {
  const { user } = await reviewed();
  await user.clear(amount());
  await user.type(amount(), "120");
  expect(
    screen.getByText("Takes 100 g. That is all this line can use."),
  ).toBeVisible();
});

test("a late review reaches no other account", async () => {
  let answer!: (reply: object) => void;
  const { user } = await mount({
    [REVIEW]: () => new Promise((resolve) => (answer = resolve)),
  });
  await user.click(start());
  sessionStorage.setItem("platform-token", "bob");
  await act(async () => answer(review()));
  expect(screen.queryByText(/^Review what this meal takes/)).toBeNull();
});

// A batch recorded apart from its dish

const PIZZA = "Dish 1: Pizza";
const DOUGH = `Dough batch for Dough in ${PIZZA}`;
const pizzaScopes = [
  { scope_id: "one", dish_id: "one", batch_id: null, title: "Pizza" },
  { scope_id: "b", dish_id: "one", batch_id: "b", title: "Dough" },
];
const text = (title: string) => ({
  version: 1,
  title,
  ingredients: [],
  steps: [],
});
const plan = { scale: "1", requirements: [], steps: [] };
const pizza = (over: object = {}) => ({
  ...session(over),
  snapshot: {
    ...session().snapshot,
    scopes: pizzaScopes,
    dishes: [
      {
        ...plan,
        dish_id: "one",
        title: "Pizza",
        document: text("Pizza"),
        uses: [
          {
            path: ["base"],
            batch_id: "b",
            label: "Base",
            title: "Dough",
            amount: "400",
            unit: "g",
            demand: "400",
            demand_unit: "g",
            flags: [],
          },
        ],
        batches: [
          {
            ...plan,
            batch_id: "b",
            title: "Dough",
            document: text("Dough"),
            paths: [["base"]],
            unit: "g",
            total: "1000",
            yield: { amount: "500", unit: "g" },
            problem: null,
            inputs: [],
            unresolved: [],
          },
        ],
      },
    ],
  },
});
const food = (over: object = {}) => ({
  id: "dough",
  name: "Dough",
  mode: "quantity",
  needs_count: false,
  linked: true,
  planned: false,
  counted_in: ["g"],
  ...over,
});
const output = (over: object = {}) => ({
  unit: "g",
  stock_unit: "g",
  planned_amount: "1000",
  needed_amount: "400",
  foods: [
    food(),
    food({ id: "flour", name: "Bread flour", linked: false }),
    food({ id: "stale", name: "Sourdough", linked: false, needs_count: true }),
  ],
  ...over,
});
const fresh = [{ batch_id: "b", label: "Base", amount: "400", unit: "g" }];
const inPizza = { dish_title: "Pizza", dish_number: 1 };
const flour = line({
  line_id: "flour",
  food: "Flour",
  original: "700 g flour",
});
const pizzaScope = {
  ...pizzaScopes[0],
  ...inPizza,
  lines: [line()],
  fresh,
  output: null,
};
const doughScope = (over: object = {}) => ({
  ...pizzaScopes[1],
  ...inPizza,
  lines: [flour],
  fresh: [],
  output: output(over),
});
const reviewOf = (id: string, ...held: object[]) => ({
  ...review(id),
  scopes: held,
});
const credit = {
  food_id: "dough",
  food: "Dough",
  new_food: false,
  unit: "g",
  amount: "600",
  before: "0",
  after: "600",
  stock_change_id: "c",
};
const split = {
  actual_amount: "1000",
  used_amount: "400",
  retained_amount: "600",
  discarded_amount: "0",
};
const doughRecord = {
  ...record,
  id: "dough-record",
  scopes: [
    { ...doughScope(), lines: [], output: { unit: "g", ...split, credit } },
  ],
};
const doughRecorded = [{ id: "dough-record", scope_ids: ["b"] }];
const partial = {
  ...progress({ version: 2, cook_records: doughRecorded }),
  cook_record: doughRecord,
};
const refusedAsRecorded = refuse(409, {
  code: "cook_session_changed",
  message: "Changed",
  ...progress({ version: 2, cook_records: doughRecorded }),
});
const pick = (name: string) => screen.getByRole("checkbox", { name });
const telling = () =>
  screen.getByRole("checkbox", {
    name: `Record how much it made and what you kept for ${DOUGH}`,
  });
const entry = (name: string) =>
  screen.getByRole("textbox", { name: `${name} (g) for ${DOUGH}` });
const foods = () =>
  screen.getByRole("combobox", {
    name: `Add what you kept to stock for ${DOUGH}`,
  });

/** The review of the dough alone, or of everything. */
async function doughReviewed(
  routes: Record<string, unknown> = {},
  whole = false,
) {
  const view = await mount({
    [READ]: pizza(),
    [REVIEW]: whole
      ? reviewOf("r", pizzaScope, doughScope())
      : reviewOf("r", doughScope()),
    "GET /cook-records/meals/dough-record": doughRecord,
    ...routes,
  });
  if (!whole) await view.user.click(pick(PIZZA));
  await view.user.click(button(/^Review and record/));
  await screen.findByRole("heading", { name: /^Review what this meal takes/ });
  return view;
}

test("a batch offers what is left and marks what is recorded", async () => {
  const { calls, user } = await mount({
    [READ]: pizza(),
    [REVIEW]: inTurn(
      reviewOf("r", doughScope()),
      reviewOf("rest", { ...pizzaScope, lines: [] }),
    ),
    [COMPLETE]: partial,
  });
  // Everything outstanding starts selected.
  expect(pick(PIZZA)).toBeChecked();
  expect(pick(DOUGH)).toBeChecked();
  await user.click(pick(DOUGH));
  await user.click(pick(PIZZA));
  expect(button("Review and record what is selected")).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect(screen.getByText("Select at least one part to record.")).toBeVisible();
  await user.click(pick(DOUGH));
  await user.click(button("Review and record what is selected"));
  await screen.findByText(
    `Only ${DOUGH} will be recorded. Left for later: ${PIZZA}.`,
  );
  expect(sent(calls, REVIEW)[0].body).toMatchObject({ scope_ids: ["b"] });
  expect(screen.getByText("Nothing it made is added to stock.")).toBeVisible();
  await user.click(telling());
  expect(entry("Made")).toHaveValue("1000");
  expect(entry("Used now")).toHaveValue("400");
  expect(entry("Kept")).toHaveValue("600");
  expect(entry("Thrown away")).toHaveValue("0");
  expect(foods()).toHaveDisplayValue("Do not add it to stock");
  await user.selectOptions(foods(), "dough");
  expect(screen.getByText("Adds 600 g to Dough in stock.")).toBeVisible();
  await user.click(button("Record what was reviewed"));
  expect(
    await screen.findByText(
      "What you selected is recorded, and its stock is updated. The rest can be recorded later.",
    ),
  ).toBeVisible();
  expect(sent(calls, COMPLETE).map((c) => c.body.outputs)).toEqual([
    [{ scope_id: "b", ...split, credit: { food_id: "dough" } }],
  ]);
  expect(screen.getByRole("heading", { level: 2 })).toHaveFocus();
  expect(screen.getByRole("region", { name: "Cook record" })).toHaveTextContent(
    "Kept 600 g · Thrown away 0 g · Added to stock: Dough 0 g → 600 g",
  );
  // Only the pizza is left, and it is selected again.
  expect(screen.getByText(DOUGH + " · Already recorded")).toBeVisible();
  expect(screen.queryByRole("checkbox", { name: DOUGH })).toBeNull();
  expect(button(new RegExp(`^${DOUGH} · .* · Recorded$`))).toBeVisible();
  expect(pick(PIZZA)).toBeChecked();
  await user.click(button("Review and record the rest of this meal"));
  await screen.findByRole("heading", { name: /^Review what this meal takes/ });
  expect(sent(calls, REVIEW)[1].body).toMatchObject({
    version: 2,
    scope_ids: ["one"],
  });
  expect(
    screen.getByRole("region", { name: "Stock for " + PIZZA }),
  ).toHaveTextContent(
    `Base · Planned to use 400 g from ${DOUGH}. Nothing is taken from stock for it.`,
  );
});

test("an unanswered request that arrived is shown as recorded", async () => {
  const { calls, user } = await doughReviewed({
    [COMPLETE]: inTurn(lost, partial),
    [READ]: inTurn(pizza(), pizza({ version: 2, cook_records: doughRecorded })),
  });
  await user.click(telling());
  await user.selectOptions(foods(), "dough");
  await user.click(button("Record what was reviewed"));
  await screen.findByText(/^No answer came, so it may or may not/);
  expect(document.body).not.toHaveTextContent(/Nothing was recorded/);
  // Coming back to the tab reads the newer version, and the retry still repeats the first request.
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  await screen.findByRole("region", { name: "Cook record" });
  await user.click(button("Record what was reviewed"));
  await screen.findByText(/^What you selected is recorded/);
  const [first, second] = sent(calls, COMPLETE).map((c) => c.body);
  expect(second).toEqual(first);
  expect(document.body).not.toHaveTextContent(/Nothing was recorded/);
});

test("a repeated request shows what happened since", async () => {
  const { calls, user } = await doughReviewed({
    [COMPLETE]: inTurn(lost, partial),
    [READ]: inTurn(
      pizza(),
      pizza({ version: 3, state: "abandoned", cook_records: doughRecorded }),
    ),
  });
  await user.click(button("Record what was reviewed"));
  await screen.findByText(/^No answer came/);
  await user.click(button("Record what was reviewed"));
  expect(await screen.findByText("Abandoned.")).toBeVisible();
  expect(
    await screen.findByText(
      "What you selected is recorded, and its stock is updated.",
    ),
  ).toBeVisible();
  expect(sent(calls, READ)).toHaveLength(2);
});

test("two batches that cannot share a new food both lose that credit", async () => {
  const both = (id: string) =>
    reviewOf(id, doughScope(), {
      ...doughScope({ unit: "ml", stock_unit: "ml" }),
      scope_id: "one",
    });
  const { user } = await doughReviewed({
    [REVIEW]: inTurn(both("r"), both("r2")),
    [COMPLETE]: refuse(422, {
      code: "other_unit",
      message: "Spare cannot be counted in both g and ml.",
      name: "Spare",
    }),
  });
  for (const name of [/^Record how much/, /^Track the new food/])
    for (const index of [0, 1]) {
      if (name.source.includes("Track")) {
        await user.selectOptions(
          screen.getAllByRole("combobox")[index],
          "A new food…",
        );
        await user.type(
          screen.getAllByRole("textbox", { name: /^Name of the new/ })[index],
          index ? "Spare" : " spare ",
        );
      }
      await user.click(screen.getAllByRole("checkbox", { name })[index]);
    }
  await user.click(button("Record this meal"));
  await screen.findByText(/^Spare cannot be counted in both g and ml\./);
  for (const box of screen.getAllByRole("combobox"))
    expect(box).toHaveDisplayValue("Do not add it to stock");
});

test("a changed retry says that the part was already recorded", async () => {
  const { calls, user } = await doughReviewed(
    {
      [COMPLETE]: inTurn(lost, refusedAsRecorded),
      [REVIEW]: inTurn(
        reviewOf("r", pizzaScope, doughScope()),
        reviewOf("rest", pizzaScope),
      ),
    },
    true,
  );
  await user.clear(amount("Butter", PIZZA));
  await user.type(amount("Butter", PIZZA), "80");
  await user.click(telling());
  await user.click(button("Record this meal"));
  await screen.findByText(/^No answer came/);
  await user.clear(entry("Thrown away"));
  await user.type(entry("Thrown away"), "50");
  await user.click(button("Keep the other 550 g for " + DOUGH));
  expect(entry("Kept")).toHaveValue("550");
  await user.click(button("Record this meal"));
  const notice = await screen.findByText(/^Already recorded, so not/);
  await waitFor(() => expect(notice).toHaveTextContent("This is a new review"));
  expect(notice).toHaveTextContent(
    `not recorded again: ${DOUGH}. The cook record on this screen shows what was saved. Not recorded: ${PIZZA}.`,
  );
  expect(document.body).not.toHaveTextContent(/Nothing was recorded/);
  // What is left keeps its edit, and only it is asked for.
  expect(sent(calls, REVIEW)[1].body).toMatchObject({ scope_ids: ["one"] });
  expect(amount("Butter", PIZZA)).toHaveValue("80");
  expect(
    screen.queryByRole("checkbox", { name: /^Record how much/ }),
  ).toBeNull();
  expect(sent(calls, COMPLETE)).toHaveLength(2);
});

test("a refused or unanswered request for one part says what was saved", async () => {
  const waits = "Dough waits for a count. Count it on the Stock screen first.";
  const { calls, user } = await doughReviewed(
    {
      [COMPLETE]: inTurn(
        refuse(409, {
          code: "stock_changed",
          message: waits,
          food_id: "dough",
        }),
        refuse(409, {
          code: "already_exists",
          message: "Exists",
          name: "Pizza dough",
        }),
        refusedAsRecorded,
      ),
      [REVIEW]: inTurn(
        reviewOf("r", pizzaScope, doughScope()),
        reviewOf(
          "r2",
          pizzaScope,
          doughScope({ foods: [food({ needs_count: true })] }),
        ),
        reviewOf("r3", pizzaScope, doughScope()),
        reviewOf("r4", pizzaScope),
      ),
    },
    true,
  );
  await user.clear(amount("Butter", PIZZA));
  await user.type(amount("Butter", PIZZA), "80");
  await user.click(telling());
  await user.clear(entry("Made"));
  await user.type(entry("Made"), "950");
  await user.click(button("Keep the other 550 g for " + DOUGH));
  await user.selectOptions(foods(), "dough");
  await user.click(button("Record this meal"));

  // The food cannot take it, so the credit is gone and the split stays.
  const notice = await screen.findByText(/^Dough waits for a count/);
  await waitFor(() => expect(notice).toHaveTextContent("This is a new review"));
  expect(notice).toHaveTextContent(NOTHING);
  expect(notice).toHaveTextContent("is no longer selected");
  expect(foods()).toHaveDisplayValue("Do not add it to stock");
  expect(entry("Kept")).toHaveValue("550");
  expect(
    within(foods()).getByRole("option", { name: /^Dough/ }),
  ).toBeDisabled();
  expect(amount("Butter", PIZZA)).toHaveValue("80");
  expect(document.body).not.toHaveTextContent(/Recorded\.|is recorded/);

  // A new food whose name is taken by now.
  await user.selectOptions(foods(), "A new food…");
  await user.type(
    screen.getByRole("textbox", { name: "Name of the new food for " + DOUGH }),
    "Pizza dough",
  );
  expect(button("Record this meal")).toHaveAttribute("aria-disabled", "true");
  await user.click(
    screen.getByRole("checkbox", { name: /^Track the new food by quantity/ }),
  );
  await user.click(button("Record this meal"));
  await screen.findByText(/^A food called “Pizza dough” already exists/);
  await waitFor(() => expect(sent(calls, REVIEW)).toHaveLength(3));
  expect(foods()).toHaveDisplayValue("Do not add it to stock");
  expect(sent(calls, COMPLETE)[1].body.outputs).toMatchObject([
    { credit: { new_food: { name: "Pizza dough", mode: "quantity" } } },
  ]);

  // Someone else recorded the dough first.
  await user.click(button("Record this meal"));
  await screen.findByText(/^Already recorded, so not recorded again: Dough/);
  await waitFor(() => expect(sent(calls, REVIEW)).toHaveLength(4));
  expect(sent(calls, REVIEW)[3].body).toMatchObject({
    version: 2,
    scope_ids: ["one"],
  });
  expect(
    await screen.findByRole("region", { name: "Cook record" }),
  ).toBeVisible();
  expect(amount("Butter", PIZZA)).toHaveValue("80");
});

test("a late reply about one part reaches no other account or cook session", async () => {
  let answer!: (reply: unknown) => void;
  const view = await doughReviewed({
    [COMPLETE]: () => new Promise((resolve) => (answer = resolve)),
    "GET /cook-sessions/other": pizza({ id: "other" }),
    "GET /cook-sessions/other/cook-reviews": { cook_reviews: [] },
  });
  await view.user.click(button("Record what was reviewed"));
  view.rerender(<CookSession key="other" id="other" {...view.props} />);
  await screen.findByText(/^Started /);
  await act(async () => answer(partial));
  expect(screen.queryByRole("region", { name: "Cook record" })).toBeNull();
  expect(document.body).not.toHaveTextContent(/is recorded|Already recorded/);
  expect(pick(DOUGH)).toBeChecked();
});

test("each split reads without color and names its batch", async () => {
  const jar = food({
    id: "jar",
    name: "Jarred",
    linked: false,
    counted_in: ["ml"],
  });
  const kept = food({
    id: "keep",
    name: "Freezer dough",
    linked: false,
    planned: true,
  });
  const { user } = await doughReviewed({
    [REVIEW]: reviewOf(
      "r",
      doughScope({
        foods: [
          food({ mode: "untracked", counted_in: [] }),
          jar,
          kept,
          food({
            id: "stale",
            name: "Sourdough",
            linked: false,
            needs_count: true,
          }),
        ],
      }),
    ),
  });
  expect(
    screen.getByText("Planned to make 1000 g, of which this meal uses 400 g."),
  ).toBeVisible();
  await user.click(telling());
  expect(
    screen.getByText(/^You planned to keep some as Freezer dough/),
  ).toBeVisible();
  for (const name of [
    "Dough (this recipe’s own food). Not possible, because it is not tracked by quantity",
    "Jarred. Not possible, because it is counted in ml",
    "Sourdough. Not possible, because it waits for a count on the Stock screen",
  ])
    expect(within(foods()).getByRole("option", { name })).toBeDisabled();
  await user.selectOptions(foods(), "keep");
  expect(
    screen.getByText(/use this food later only if its output is linked/),
  ).toBeVisible();

  const wrong = () => screen.getByText("To put right:").parentElement;
  await user.clear(entry("Kept"));
  await user.type(entry("Kept"), "601");
  expect(wrong()).toHaveTextContent(
    "This does not add up. 400 g used, 601 g kept and 0 g thrown away is 1001 g, which is more than the 1000 g made.",
  );
  expect(button("Record what was reviewed")).toHaveAccessibleDescription(
    `Put the amounts right first for: ${DOUGH}.`,
  );
  await user.clear(entry("Kept"));
  expect(wrong()).toHaveTextContent("Enter each amount");
  await user.type(entry("Kept"), "0");
  await user.clear(entry("Used now"));
  await user.type(entry("Used now"), "1000");
  expect(wrong()).toHaveTextContent("Nothing is kept");
  expect(
    screen.getByText(/^The meal was planned to use 400 g of it/),
  ).toBeVisible();
});

test("an output stock cannot count offers no food", async () => {
  const { user } = await doughReviewed({
    [REVIEW]: reviewOf(
      "r",
      doughScope({ unit: "loaf", stock_unit: null, foods: [] }),
    ),
  });
  await user.click(telling());
  expect(screen.getByText(/^Stock cannot count “loaf”/)).toBeVisible();
  expect(screen.queryByRole("combobox")).toBeNull();
});

test("a waiting review of a recorded part is not offered", async () => {
  await mount({
    [READ]: pizza({ version: 2, cook_records: doughRecorded }),
    [LIST]: {
      cook_reviews: [
        reviewOf("old", pizzaScope, doughScope()),
        { ...reviewOf("rest", pizzaScope), reviewed_by: "mia" },
      ],
    },
    "GET /cook-records/meals/dough-record": doughRecord,
  });
  expect(
    await screen.findByRole("button", { name: /^Open the review by mia/ }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: /^Open the review by alice/ }),
  ).toBeNull();
});
