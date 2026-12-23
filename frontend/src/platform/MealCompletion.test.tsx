import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { CookSession } from "./CookSession";
import { inTurn, lost, refuse, renderPanel, sent, serve } from "./fakeServer";

const scopes = [
  { scope_id: "one", dish_id: "one", batch_id: null, title: "Pastry" },
  { scope_id: "two", dish_id: "two", batch_id: null, title: "Potatoes" },
];
const progress = (over: object = {}) => ({
  id: "k",
  version: 1,
  state: "active",
  checks: [],
  checks_version: 1,
  paused_at: null,
  timers: [],
  ...over,
});
const session = (over: object = {}) => ({
  ...progress(),
  read_at: new Date().toISOString(),
  started_at: "2026-12-23T10:00:00+00:00",
  started_by: "alice",
  cook_record_id: null,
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
    { ...scopes[0], lines: first },
    { ...scopes[1], lines: second },
  ],
});
const record = {
  ...review("record"),
  created_at: "2026-12-23T18:05:00+00:00",
  recorded_by: "alice",
  deducted: true,
};
const done = {
  ...progress({ version: 2, state: "completed" }),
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
    onList: vi.fn(),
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
    },
  ]);
  expect(screen.getByRole("region", { name: "Cook record" })).toBeVisible();
  expect(screen.getByRole("heading", { level: 2 })).toHaveFocus();
  expect(screen.queryByRole("button", { name: /Abandon|Record/ })).toBeNull();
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
      session({ version: 2, state: "completed", cook_record_id: "record" }),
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
