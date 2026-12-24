import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { RequestError } from "./api";
import { CookReviewPanel } from "./CookReviewPanel";
import { renderPanel, scripted, sent, serve } from "./fakeServer";

const MEALS = "/cook-records/meals?recipe_id=recipe";
const request = scripted({ [MEALS]: { cook_records: [] } });
const review = {
  id: "review",
  revision_id: "revision",
  unresolved: [],
  rows: [
    {
      requirement_id: "flour",
      food: "Wheat flour",
      unit: "g",
      requested: "800",
      estimated: false,
      default_skip: false,
      included: true,
      status: "sufficient",
    },
  ],
};
const result = {
  id: "cook",
  revision_id: "revision",
  effects: [
    {
      requirement_id: "flour",
      food: "Wheat flour",
      unit: "g",
      requested: "800",
      actual: "800",
      reason: "Deducted",
      note: "",
    },
  ],
  rating: 4,
  feedback: "Good",
  discrepancies: "",
  retained: "",
};
beforeEach(() => {
  sessionStorage.setItem("platform-token", "token");
});
test("review records feedback and resets fields for the next cook", async () => {
  request
    .mockResolvedValueOnce({ cook_records: [] })
    .mockResolvedValueOnce({ cook_reviews: [] })
    .mockResolvedValueOnce(review)
    .mockResolvedValueOnce(result)
    .mockResolvedValueOnce(review);
  const user = userEvent.setup();
  renderPanel(
    <CookReviewPanel
      recipeId="recipe"
      revision="revision"
      currentRevision="revision"
      version={0}
      choices={{ flour: ["choice", "food:flour"] }}
      disabled={false}
      onPropose={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Mark as cooked" }));
  await screen.findByLabelText("Feedback");
  await user.type(screen.getByLabelText("Feedback"), "Good");
  await user.selectOptions(screen.getByLabelText("Rating"), "4");
  await user.click(screen.getByLabelText("Deduct stock"));
  await user.click(screen.getByRole("button", { name: "Save cook record" }));
  await screen.findByText("Cook record saved");
  await user.click(screen.getByRole("button", { name: "Close result" }));
  await user.click(screen.getByRole("button", { name: "Mark as cooked" }));
  await screen.findByLabelText("Feedback");
  expect(screen.getByLabelText("Feedback")).toHaveValue("");
  expect(screen.getByLabelText("Rating")).toHaveValue("");
  expect(screen.getByLabelText("Deduct stock")).toBeChecked();
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/recipes/recipe/cook-reviews",
      "POST",
      expect.objectContaining({ choices: { flour: ["choice", "food:flour"] } }),
    ),
  );
});

test("an archived recipe can resume its pinned review without starting a new cook", async () => {
  request
    .mockResolvedValueOnce({ cook_records: [] })
    .mockResolvedValueOnce({ cook_reviews: [review] });
  const user = userEvent.setup();
  renderPanel(
    <CookReviewPanel
      recipeId="recipe"
      revision="revision"
      currentRevision="revision"
      version={0}
      choices={{ flour: ["choice", "food:flour"] }}
      disabled
      onPropose={vi.fn()}
    />,
  );
  const resume = await screen.findByRole("button", {
    name: "Resume cook review 1",
  });
  expect(screen.getByRole("button", { name: "Mark as cooked" })).toBeDisabled();
  await user.click(resume);
  expect(screen.getByLabelText("Actual requested amount (g)")).toHaveValue(
    "800",
  );
});

test("clears send empty string, results show before/after balances, and archived disables propose", async () => {
  const resultWithChanges = {
    ...result,
    revision_id: "revision",
    effects: [
      {
        ...result.effects[0],
        changes: [
          {
            id: "c1",
            unit: "g",
            before: "1000",
            after: "200",
            amount: "800",
            estimated: false,
          },
        ],
      },
    ],
  };
  const skippedReview = {
    id: "review-skip",
    revision_id: "revision",
    unresolved: [],
    rows: [{ ...review.rows[0], default_skip: true }],
  };
  request
    .mockResolvedValueOnce({ cook_records: [] })
    .mockResolvedValueOnce({ cook_reviews: [skippedReview] })
    .mockResolvedValueOnce(resultWithChanges);
  const user = userEvent.setup();
  renderPanel(
    <CookReviewPanel
      recipeId="recipe"
      revision="revision"
      currentRevision="revision"
      version={0}
      choices={{ flour: ["choice", "food:flour"] }}
      disabled
      onPropose={vi.fn()}
    />,
  );
  await user.click(
    await screen.findByRole("button", { name: "Resume cook review 1" }),
  );
  expect(screen.getByText(/Skipped by default/)).toBeInTheDocument();
  const amount = screen.getByLabelText("Actual requested amount (g)");
  await user.clear(amount);
  await user.click(screen.getByRole("button", { name: "Save cook record" }));
  await screen.findByText(/1000 → 200 g/);
  expect(
    screen.getByRole("button", { name: "Propose a recipe revision" }),
  ).toBeDisabled();
  expect(request).toHaveBeenCalledWith(
    "/cook-records",
    "POST",
    expect.objectContaining({
      edits: [expect.objectContaining({ requirement_id: "flour", amount: "" })],
    }),
  );
});

test("surfaces load error and 401 unauthorized", async () => {
  request
    .mockRejectedValueOnce(new RequestError("Unauthorized", 401))
    .mockResolvedValueOnce({ cook_reviews: [] });
  const { signOut } = renderPanel(
    <CookReviewPanel
      recipeId="recipe"
      revision="revision"
      currentRevision="revision"
      version={0}
      choices={{ flour: ["choice", "food:flour"] }}
      disabled={false}
      onPropose={vi.fn()}
    />,
  );
  await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
});

test("surfaces non-401 history load error", async () => {
  request
    .mockRejectedValueOnce(new Error("Network down"))
    .mockResolvedValueOnce({ cook_reviews: [] });
  renderPanel(
    <CookReviewPanel
      recipeId="recipe"
      revision="revision"
      currentRevision="revision"
      version={0}
      choices={{ flour: ["choice", "food:flour"] }}
      disabled={false}
      onPropose={vi.fn()}
    />,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("Network down");
});

test("a rounded amount left alone records the exact one", async () => {
  const cups = "473176473/1000000";
  const row = { ...review.rows[0], unit: "ml", requested: cups };
  request
    .mockResolvedValueOnce({ cook_records: [] })
    .mockResolvedValueOnce({ cook_reviews: [] })
    .mockResolvedValueOnce({ ...review, rows: [row] })
    .mockResolvedValueOnce({
      ...result,
      effects: [
        { ...result.effects[0], unit: "ml", requested: cups, actual: cups },
      ],
    });
  const user = userEvent.setup();
  renderPanel(
    <CookReviewPanel
      recipeId="recipe"
      revision="revision"
      currentRevision="revision"
      version={0}
      choices={{}}
      disabled={false}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Mark as cooked" }));
  expect(
    await screen.findByLabelText("Actual requested amount (ml)"),
  ).toHaveValue("473");
  await user.click(screen.getByRole("button", { name: "Save cook record" }));
  expect(
    await screen.findByText(/Requested 473 · Actual 473 ml/),
  ).toBeVisible();
  expect(request).toHaveBeenLastCalledWith(
    "/cook-records",
    "POST",
    expect.objectContaining({
      edits: [expect.objectContaining({ amount: cups })],
    }),
  );
});

const portion = {
  requirement_id: "sauce",
  prepared: true,
  recipe: "Pie › Sauce",
  original: "Filling",
  food: "Red sauce",
  unit: "g",
  requested: "120",
  estimated: false,
  estimated_stock: true,
  default_skip: false,
  included: true,
};

test("a prepared portion is reviewed before the ingredients and recorded like one", async () => {
  const calls = serve({
    "GET /recipes/recipe/cook-records": { cook_records: [] },
    "GET /recipes/recipe/cook-reviews": {
      cook_reviews: [
        {
          ...review,
          rows: [portion, ...review.rows],
          not_taken: [
            {
              recipe: "Sauce",
              original: "Left",
              food: "Red sauce",
              unit: "g",
              requested: "40",
              reason: "Planned to be bought, so nothing is taken",
            },
            {
              recipe: "Stock cubes",
              original: "Stock cubes",
              food: "Stock cubes",
              unit: "unit",
              requested: null,
              reason: "Its recipe could not be worked out, so nothing is taken",
            },
          ],
          expansion: { complete: false, problem: null },
        },
      ],
    },
    ["GET " + MEALS]: { cook_records: [] },
    "POST /cook-records": {
      ...result,
      effects: [
        {
          ...result.effects[0],
          ...portion,
          requested: "100",
          actual: "100",
          changes: [
            {
              id: "c",
              unit: "g",
              before: "250",
              after: "150",
              amount: "100",
              estimated: true,
            },
          ],
        },
        ...result.effects,
      ],
    },
  });
  const user = userEvent.setup();
  renderPanel(
    <CookReviewPanel
      recipeId="recipe"
      revision="revision"
      currentRevision="revision"
      version={0}
      choices={{}}
      disabled={false}
      onPropose={vi.fn()}
    />,
  );
  await user.click(
    await screen.findByRole("button", { name: "Resume cook review 1" }),
  );
  const groups = screen.getAllByRole("group");
  const names = groups.map((each) => each.querySelector("legend")!.textContent);
  expect(names).toEqual([
    "Review cooking effects",
    "Red sauce · Prepared portion of Pie › Sauce (Filling)",
    "Wheat flour · sufficient",
  ]);
  const sauce = within(groups[1]);
  // It has no ingredient line of this recipe to reword.
  expect(sauce.queryByLabelText(/Suggested ingredient wording/)).toBeNull();
  expect(
    sauce.getByText(/^Estimated quantity requires approval/),
  ).toBeVisible();
  const untaken = screen.getByRole("region", {
    name: "Portions that take nothing from stock",
  });
  expect(
    within(untaken)
      .getAllByRole("listitem")
      .map((each) => each.textContent),
  ).toEqual([
    "Red sauce · Sauce (Left) · 40 g · Not taken from stock. Planned to be bought, so nothing is taken.",
    "Stock cubes · Not taken from stock. Its recipe could not be worked out, so nothing is taken.",
  ]);

  const amount = sauce.getByLabelText("Actual requested amount (g)");
  await user.clear(amount);
  await user.type(amount, "100");
  await user.click(sauce.getByLabelText("Accept estimates"));
  await user.type(sauce.getByLabelText("Actual correction or note"), "Thick");
  await user.click(screen.getByRole("button", { name: "Save cook record" }));
  expect(
    await screen.findByText(
      /^Red sauce · Prepared portion of Pie › Sauce \(Filling\) · Requested 100 · Actual 100 g/,
    ),
  ).toHaveTextContent("250 → 150 g");
  const [{ body }] = sent(calls, "POST /cook-records");
  expect((body as { edits: unknown[] }).edits[0]).toEqual({
    requirement_id: "sauce",
    amount: "100",
    accept_estimate: true,
    skip: false,
    note: "Thick",
    proposed_text: "",
  });
});

test("a review says when its links could not be worked out", async () => {
  serve({
    "GET /recipes/recipe/cook-records": { cook_records: [] },
    "GET /recipes/recipe/cook-reviews": {
      cook_reviews: [
        {
          ...review,
          not_taken: [],
          expansion: { complete: false, problem: "too_many_paths" },
        },
      ],
    },
    ["GET " + MEALS]: { cook_records: [] },
  });
  renderPanel(
    <CookReviewPanel
      recipeId="recipe"
      revision="revision"
      currentRevision="revision"
      version={0}
      choices={{}}
      disabled={false}
    />,
  );
  await userEvent.click(
    await screen.findByRole("button", { name: "Resume cook review 1" }),
  );
  expect(
    screen.getByText(
      "This plan links to too many recipes to work out, so nothing is taken from stock for any linked recipe.",
    ),
  ).toBeVisible();
  expect(
    screen.queryByRole("region", {
      name: "Portions that take nothing from stock",
    }),
  ).toBeNull();
});

test("cook history shows meals and earlier retained outputs", async () => {
  const meal = {
    id: "m",
    cook_session_id: "k",
    created_at: "2026-12-23T18:00:00+00:00",
    recorded_by: "mia",
    meal_name: "Sunday",
    deducted: true,
  };
  const line = {
    line_id: "l",
    kind: "raw",
    original: "100 g butter",
    food: "Butter",
    unit: "g",
    requested: "100",
    actual: "60",
    unused: [],
    optional: false,
    estimated: false,
    estimate_accepted: false,
    note: "Cold",
    reason: "Current stock limited deduction",
    changes: [
      {
        id: "c",
        food_id: "food:butter",
        unit: "g",
        state: "",
        basis: "",
        before: "60",
        after: "0",
        amount: "60",
        estimated: false,
      },
    ],
  };
  const scope = {
    scope_id: "one",
    dish_id: "one",
    batch_id: null,
    dish_title: "Toast",
    dish_number: 1,
    fresh: [],
    output: null,
  };
  const calls = serve({
    "GET /recipes/recipe/cook-records": {
      cook_records: [{ ...result, retained: "Two jars" }],
    },
    "GET /recipes/recipe/cook-reviews": { cook_reviews: [] },
    ["GET " + MEALS]: {
      cook_records: [
        {
          ...meal,
          dish_titles: ["Toast", "Soup"],
          batch_titles: ["Sauce"],
          partial: false,
        },
      ],
    },
    "GET /cook-records/meals/m": {
      ...meal,
      expansion: { complete: true, problem: null },
      scopes: [
        { ...scope, title: "Toast", lines: [line] },
        {
          ...scope,
          scope_id: "b",
          batch_id: "b",
          title: "Sauce",
          lines: [{ ...line, line_id: "p", kind: "prepared" }],
        },
        {
          ...scope,
          scope_id: "two",
          dish_id: "two",
          title: "Soup",
          dish_title: "Soup",
          dish_number: 2,
          lines: [],
        },
      ],
    },
  });
  renderPanel(
    <CookReviewPanel
      recipeId="recipe"
      revision="revision"
      currentRevision="revision"
      version={0}
      choices={{}}
      disabled={false}
    />,
  );
  const user = userEvent.setup();
  expect(await screen.findByText("Retained outputs · Two jars")).toBeVisible();
  await user.click(await screen.findByRole("button", { name: /^Sunday, / }));
  const toast = await screen.findByRole("region", { name: "Dish 1: Toast" });
  expect(toast).toHaveTextContent(
    "Butter · 100 g butter · Requested 100 g · Taken 60 g · Stock 60 g → 0 g · Current stock limited deduction · Note: Cold",
  );
  expect(
    screen.getByRole("region", { name: "Sauce batch in Dish 1: Toast" }),
  ).toHaveTextContent("Prepared portion");
  expect(
    screen.getByRole("region", { name: "Dish 2: Soup" }),
  ).toHaveTextContent("It uses nothing from stock.");
  expect(screen.getByText(/^Sunday · Recorded .* by mia\./)).toBeVisible();
  expect(sent(calls, "GET /cook-records/meals/m")).toHaveLength(1);
});

test("cook history names the batch a record holds", async () => {
  const listed = (id: string, over: object) => ({
    id,
    cook_session_id: "k",
    created_at: "2026-12-23T18:00:00+00:00",
    recorded_by: "mia",
    meal_name: null,
    deducted: true,
    dish_titles: [],
    batch_titles: [],
    partial: true,
    ...over,
  });
  const batch = {
    scope_id: "b",
    dish_id: "one",
    batch_id: "b",
    title: "Dough",
    dish_title: "Pizza",
    dish_number: 1,
    lines: [],
    fresh: [],
    output: {
      unit: "g",
      planned_amount: "1000",
      needed_amount: "400",
      actual_amount: "1000",
      used_amount: "400",
      retained_amount: "600",
      discarded_amount: "0",
      credit: {
        food_id: "dough",
        food: "Pizza dough",
        new_food: true,
        unit: "g",
        amount: "600",
        before: "0",
        after: "600",
        stock_change_id: "c",
      },
    },
  };
  serve({
    "GET /recipes/recipe/cook-records": { cook_records: [] },
    "GET /recipes/recipe/cook-reviews": { cook_reviews: [] },
    ["GET " + MEALS]: {
      cook_records: [
        listed("rest", { meal_name: "Friday", dish_titles: ["Pizza"] }),
        listed("dough", { batch_titles: ["Dough"] }),
        ...Array.from({ length: 9 }, (_, i) =>
          listed("old" + i, { dish_titles: ["Old"], partial: false }),
        ),
      ],
    },
    "GET /cook-records/meals/dough": {
      ...listed("dough", {}),
      expansion: { complete: true, problem: null },
      scopes: [batch],
    },
    "GET /cook-records/meals/rest": {
      ...listed("rest", { meal_name: "Friday" }),
      expansion: { complete: true, problem: null },
      scopes: [
        {
          ...batch,
          scope_id: "one",
          batch_id: null,
          title: "Pizza",
          fresh: [{ batch_id: "b", label: "Base", amount: "400", unit: "g" }],
          output: null,
        },
      ],
    },
  });
  renderPanel(
    <CookReviewPanel
      recipeId="recipe"
      revision="revision"
      currentRevision="revision"
      version={0}
      choices={{}}
      disabled={false}
    />,
  );
  const user = userEvent.setup();
  expect(
    await screen.findByRole("button", { name: /^Friday, only Pizza, / }),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: /^Dough batch, / }));
  expect(
    await screen.findByRole("region", { name: "Dough batch in Dish 1: Pizza" }),
  ).toHaveTextContent(
    "Made 1000 g · Used now 400 g · Kept 600 g · Thrown away 0 g · Added to stock: Pizza dough (new food) 0 g → 600 g",
  );
  // It cannot tell whether the batch was recorded, or how much of it was used.
  await user.click(screen.getByRole("button", { name: /^Friday, / }));
  expect(
    await screen.findByRole("region", { name: "Dish 1: Pizza" }),
  ).toHaveTextContent(
    "Base · Planned to use 400 g from a batch that is not in this record. Nothing is taken from stock for it.",
  );
  await user.click(
    screen.getByRole("button", { name: "Show 1 earlier record" }),
  );
  expect(screen.getAllByRole("button", { name: /^Old, / })).toHaveLength(9);
});

test.each([
  ["available", "On hand"],
  ["low", "Running low"],
  ["out", "Out"],
])("a status is not a level (%s)", async (status, words) => {
  const row = { ...review.rows[0], requested: null, status };
  request
    .mockResolvedValueOnce({ cook_records: [] })
    .mockResolvedValueOnce({ cook_reviews: [{ ...review, rows: [row] }] });
  const user = userEvent.setup();
  renderPanel(
    <CookReviewPanel
      recipeId="recipe"
      revision="revision"
      currentRevision="revision"
      version={0}
      choices={{ flour: ["choice", "food:flour"] }}
      disabled={false}
      onPropose={vi.fn()}
    />,
  );
  await user.click(
    await screen.findByRole("button", { name: "Resume cook review 1" }),
  );
  expect(
    screen.getByRole("group", { name: "Wheat flour · " + words }),
  ).toBeVisible();
});
