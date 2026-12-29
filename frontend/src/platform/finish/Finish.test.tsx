import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeAudio } from "../cooking/audio.fixture";
import { listedCook, timerOf } from "../cooking/cooking.fixture";
import { held as heldBack, inTurn, lost, refuse } from "../fakeServer";
import {
  address,
  button,
  curry,
  CURRY,
  dinner,
  finishing,
  foodOf,
  FRIDAY,
  lineOf,
  open,
  page,
  part,
  pass,
  press,
  said,
  stock,
  tick,
  title,
  type,
} from "./finish.fixture";
import { NOTHING, type Review } from "./answers";
import { RecordView } from "./RecordView";
import { StockList } from "./StockList";

beforeEach(() => {
  vi.useFakeTimers({ now: FRIDAY });
  fakeAudio();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const CLEAN = "Clean plates for Weeknight chicken curry";
const AGAIN = "Not again for Weeknight chicken curry";
const COMPLETE = "POST /cook-sessions/c1/complete";
const REVIEW = "POST /cook-sessions/c1/cook-reviews";
const shown = (words: string | RegExp) => screen.queryByText(words);
const main = () => screen.getByRole("main").textContent;
/** Closes the page and opens it again in the same tab. */
const reload = async () => {
  cleanup();
  await open(window.location.pathname);
};

test("the title of one dish", async () => {
  const { world } = finishing();
  await open();
  expect(title()).toHaveTextContent("How was the curry?");
  // Another cook that ends in the same word comes along.
  world.others = [listedCook({ id: "c2", dish_titles: ["Red curry"] })];
  await pass(5);
  expect(title()).toHaveTextContent("How was Weeknight chicken curry?");
});

test("a meal asks for each dish", async () => {
  finishing({
    cook: dinner({
      parts: [
        part("Curry"),
        part("Rice"),
        part("Soup", { scope_id: "s1", dish_id: "s1" }),
        part("Soup", { scope_id: "s2", dish_id: "s2" }),
        part("Dough", { scope_id: "b", dish_id: "rice", batch_id: "b" }),
      ],
    }),
  });
  await open();
  expect(title()).toHaveTextContent("How was the meal?");
  for (const dish of ["Curry", "Rice", "Soup, 1 of 2", "Soup, 2 of 2"]) {
    expect(button("Clean plates for " + dish)).toBeVisible();
    expect(button("More leftovers of " + dish)).toBeVisible();
    expect(screen.getByLabelText("Note for " + dish)).toBeVisible();
  }
  expect(screen.queryByRole("button", { name: /Dough/ })).toBeNull();
});

test("a face pressed twice", async () => {
  const { dones } = finishing();
  await open();
  for (const face of [CLEAN, /^It was fine/, AGAIN])
    expect(button(face)).toHaveAttribute("aria-pressed", "false");
  await press(CLEAN);
  expect(button(CLEAN)).toHaveAttribute("aria-pressed", "true");
  await press(CLEAN);
  expect(button(CLEAN)).toHaveAttribute("aria-pressed", "false");
  await press("Done");
  expect(dones()[0]).toMatchObject({ dishes: [], ran_out: [], leftovers: [] });
});

test("Done beside an unsaved check", async () => {
  const { dones } = finishing({ cook: curry({ timers: [timerOf()] }) });
  await open();
  await press("Done");
  expect(dones()).toHaveLength(1);
  expect(address()).toBe("/meals");
});

test("each state of the amounts", async () => {
  const slow = heldBack();
  const { world } = finishing({
    routes: { [REVIEW]: inTurn(slow.route, refuse(500, "Out of order")) },
  });
  await open();
  // Only the faces can be used, for 2 seconds at most.
  expect(main()).toContain("Working out what leaves stock…");
  expect(button(CLEAN)).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
  await pass(2);
  expect(button("Done")).toHaveAttribute("aria-disabled", "true");
  expect(button("Done")).toHaveAccessibleDescription(/until it is known/);
  await slow.answer(refuse(503, "Too busy"));
  await pass();
  expect(main()).toContain("What leaves stock could not load");
  expect(button("Done")).toHaveAttribute("aria-disabled", "true");
  await press("Try again");
  expect(main()).toContain("Out of order");
  expect(world.records).toHaveLength(0);
});

/** What the server says of three foods, without an amount that leaves stock. */
const THREE = {
  ...{ id: "rev1", cook_session_id: "c1", pins: [], warnings: [] },
  ...{ foods: ["Chicken", "Basil", "Garlic"].map((food) => foodOf(food)) },
  ...{ meal_name: null, scopes: [] },
  expansion: { complete: true, problem: null },
};
/** The row that the foods stand behind. */
const row = () => screen.getByText(ASKS).closest("details")!;
const ASKS = "Did anything run out?";

test("a late review waits behind its row", async () => {
  const slow = heldBack();
  finishing({ routes: { [REVIEW]: slow.route } });
  await open();
  await pass(2);
  await type(/^Note for next time/, "Less salt");
  await press(CLEAN);
  const summary = row().querySelector("summary")!;
  expect(summary).toHaveAttribute("aria-disabled", "true");
  expect(summary).toHaveTextContent("Still being worked out");
  fireEvent.click(summary);
  expect(row().open).toBe(false);
  summary.focus();
  await pass(3);
  await slow.answer(THREE);
  await pass();
  expect(row().open).toBe(false);
  expect(row().querySelector("summary")).toBe(summary);
  expect(summary).toHaveFocus();
  expect(summary).not.toHaveAttribute("aria-disabled");
  expect(button(CLEAN)).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByLabelText(/^Note for next time/)).toHaveValue("Less salt");
  fireEvent.click(summary);
  await pass();
  await press("Basil");
  expect(summary).toHaveTextContent("1 chosen");
});

test("a late review without a food asks nothing", async () => {
  const slow = heldBack();
  finishing({ routes: { [REVIEW]: slow.route } });
  await open();
  await pass(2);
  await slow.answer({ ...THREE, foods: [] });
  await pass();
  expect(row().querySelector("summary")).toHaveTextContent("Nothing to choose");
  expect(row().querySelector("summary")).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

test("a refused review shows the rest at once, and its foods come behind a row", async () => {
  finishing({
    routes: { [REVIEW]: inTurn(refuse(503, "Too busy"), THREE) },
  });
  await open();
  expect(main()).toContain("What leaves stock could not load");
  expect(row().querySelector("summary")).toHaveTextContent("Could not load");
  await press("Try again");
  expect(row().open).toBe(false);
  expect(row().querySelector("summary")).toHaveTextContent("Tap to choose");
});

test("what was shown is not held back again", async () => {
  const slow = heldBack();
  let hold = false;
  const { world } = finishing({
    cook: dinner(),
    routes: {
      [REVIEW]: (body: Record<string, unknown>) =>
        hold ? slow.route(body) : { ...THREE, scopes: world.reviews },
    },
  });
  await open();
  await type("Note for Curry", "Less salt");
  hold = true;
  await tick("Rice");
  // It waits for a new review, and all of it stays.
  expect(button("Done")).toHaveAccessibleDescription(/until it is known/);
  expect(screen.getByLabelText("Note for Curry")).toHaveValue("Less salt");
  expect(button("Basil")).toBeVisible();
  await slow.answer(THREE);
  await pass();
  expect(button("Done")).toBeEnabled();
});

/** Where the button is on the screen, as this test says. */
const standsAt = (control: HTMLElement, top: () => number) =>
  vi
    .spyOn(control, "getBoundingClientRect")
    .mockImplementation(() => new DOMRect(16, top(), 300, 56));

test("a Done that moved takes no press for a second", async () => {
  const slow = heldBack();
  const { dones } = finishing({ routes: { [REVIEW]: slow.route } });
  await open();
  await pass(2);
  standsAt(button("Done"), () => (stock()!.includes("Nothing") ? 640 : 600));
  await slow.answer(THREE);
  await pass();
  expect(stock()).toContain("Nothing leaves stock");
  expect(button("Done")).toHaveAttribute("aria-disabled", "true");
  expect(button("Done")).toHaveAccessibleDescription(
    "One moment, this has just moved.",
  );
  await press("Done");
  expect(dones()).toHaveLength(0);
  await pass(1);
  await press("Done");
  expect(dones()).toHaveLength(1);
});

test("a Done that words above it moved takes no press for a second", async () => {
  const slow = heldBack();
  const { dones } = finishing({
    routes: { [REVIEW]: inTurn(THREE, slow.route) },
  });
  await open();
  await press("Garlic");
  await reload();
  await pass(2);
  standsAt(button("Done"), () => (screen.queryByRole("alert") ? 700 : 600));
  const foods = [foodOf("Chicken"), foodOf("Basil"), foodOf("Garlic", "50")];
  await slow.answer({ ...THREE, foods });
  await pass();
  const MOVED = "One moment, this has just moved.";
  expect(said()).toContain("The stock of Garlic changed");
  expect(button("Done")).toHaveAccessibleDescription(MOVED);
  await press("Done");
  expect(dones()).toHaveLength(0);
  await pass(1);
  expect(button("Done")).toBeEnabled();
  // So do the words about a Done that was not sent.
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  standsAt(button("Done"), () =>
    said()?.includes("no connection") ? 640 : 600,
  );
  await press("Done");
  expect(button("Done")).toHaveAccessibleDescription(MOVED);
});

test("the focus goes to the row about stock when what had it leaves", async () => {
  const { world } = finishing({
    cook: dinner(),
    routes: {
      [REVIEW]: inTurn(
        refuse(503, "Too busy"),
        { ...THREE, scopes: [] },
        { ...THREE, scopes: [], foods: [] },
      ),
    },
  });
  await open();
  const about = () =>
    screen.getByText(/leaves? stock/, { selector: "summary *" });
  button("Try again").focus();
  await press("Try again");
  expect(about().closest("summary")).toHaveFocus();
  fireEvent.click(row().querySelector("summary")!);
  await pass();
  button("Garlic").focus();
  // Someone finished the rice, and the other dish has no foods.
  world.cook = {
    ...world.cook,
    version: world.cook.version + 1,
    parts: world.cook.parts.map((each, index) => ({
      ...each,
      recorded: index === 1,
    })),
  };
  await pass(10);
  expect(screen.queryByRole("button", { name: "Garlic" })).toBeNull();
  expect(about().closest("summary")).toHaveFocus();
});

test("a field of the stock list keeps the focus when a review is lost", async () => {
  const { world, dones } = finishing({ cook: dinner() });
  await open();
  fireEvent.click(screen.getByText(/leaves? stock/, { selector: "summary *" }));
  await type(/^Note of Chicken/, "From the freezer");
  const field = screen.getByLabelText(/^Note of Chicken/);
  field.focus();
  // Someone finished the rice, and the review after that fails.
  world.refused = refuse(503, "Too busy");
  world.cook = {
    ...world.cook,
    version: world.cook.version + 1,
    parts: world.cook.parts.map((each, index) => ({
      ...each,
      recorded: index === 1,
    })),
  };
  await pass(10);
  expect(main()).toContain("What leaves stock could not load");
  expect(field).toHaveFocus();
  expect(field).toHaveValue("From the freezer");
  expect(button("Done")).toHaveAccessibleDescription(/Try again above/);
  await press("Done");
  expect(dones()).toHaveLength(0);
  // Once it works again nothing that was typed is lost.
  world.refused = null;
  await press("Try again");
  expect(field).toHaveValue("From the freezer");
  expect(button("Done")).toBeEnabled();
});

test("other foods take no press for a second", async () => {
  const lines = { curry: [], rice: [] };
  const { world } = finishing({ cook: dinner(), lines });
  await open();
  world.foods = [foodOf("Garlic"), foodOf("Basil")];
  await tick("Rice");
  await press("Garlic");
  expect(button("Garlic")).toHaveAttribute("aria-pressed", "false");
  await pass(0.8);
  // They move once more, and the second starts again.
  world.foods = [foodOf("Basil"), foodOf("Garlic")];
  await tick("Rice");
  await pass(0.5);
  await press("Garlic");
  expect(button("Garlic")).toHaveAttribute("aria-pressed", "false");
  await pass(1);
  await press("Garlic");
  expect(button("Garlic")).toHaveAttribute("aria-pressed", "true");
});

test("the line about stock", async () => {
  const { world, dones } = finishing();
  await open();
  expect(stock()).toContain("8 amounts leave stock, 2 of them estimates");
  await tick("Lower stock by what was used");
  expect(stock()).toContain("This cook does not lower stock");
  expect(shown(/Stock goes down by what/)).toBeNull();
  await press("Done");
  expect(dones()[0]).toMatchObject({ deduct: false });
  expect(world.records[0].deducted).toBe(false);
});

test.each([
  [[lineOf("Basil", "10")], "1 amount leaves stock"],
  [[], "Nothing leaves stock"],
  [
    [lineOf("Oil", "5", { estimated: true })],
    "1 amount leaves stock, and it is an estimate",
  ],
])("the line about stock with few amounts", async (lines, words) => {
  finishing({ lines: { curry: lines } });
  await open();
  expect(stock()).toContain(words);
});

test("what ran out leaves stock too", async () => {
  finishing({ lines: { curry: [] } });
  await open();
  await press("Basil");
  expect(stock()).toContain("Only what ran out leaves stock");
  expect(main()).toContain(
    "Basil ran out, so stock has none of it after Done.",
  );
  await tick("Lower stock by what was used");
  expect(stock()).toContain(
    "This cook does not lower stock, apart from what ran out",
  );
});

const held = (mode: string, ...values: string[]) => ({
  ...{ ...foodOf("Basil"), mode: mode as "quantity" },
  stock: values.flatMap((value) => foodOf("Basil", value).stock),
});
test.each([
  [held("quantity", "30"), true],
  [held("quantity", "0", "30"), true],
  [held("quantity", "0"), false],
  [held("quantity"), false],
  [held("presence", "low"), true],
  [held("presence"), true],
  [held("presence", "out"), false],
  [held("always"), false],
  [held("untracked"), false],
])("only what stock counts leaves it when it ran out", async (food, leaves) => {
  finishing({ lines: { curry: [] }, foods: [food] });
  await open();
  await press("Basil");
  expect(stock()).toContain(
    leaves ? "Only what ran out leaves stock" : "Nothing leaves stock",
  );
  expect(!!shown(/^Basil ran out/)).toBe(leaves);
  await tick("Lower stock by what was used");
  expect(stock()!.includes("apart from what ran out")).toBe(leaves);
});

test("a record says what ran out took from stock", async () => {
  const place = { unit: "g", state: "", basis: "" };
  const made = finishing().record("sam", ["curry"]);
  render(
    <RecordView
      record={{
        ...{ ...made, deducted: false },
        ran_out: [
          {
            ...{ food_id: "garlic", food: "Garlic", mode: "quantity" },
            shopping_item_id: "item",
            stock_changes: [
              { id: "c", ...place, before: "500", after: "0" },
              { id: "d", ...place, state: "frozen", before: "0", after: "0" },
            ],
          },
          {
            ...{ food_id: "basil", food: "Basil", mode: "presence" },
            shopping_item_id: null,
            stock_changes: [
              {
                id: "e",
                ...place,
                unit: "presence",
                before: "low",
                after: "out",
              },
            ],
          },
        ],
        leftovers: [
          {
            ...{ scope_id: "curry", portions: 2, planned_on: "2026-12-26" },
            ...{ slot: "lunch", planned_meal_id: null, leftover_of_id: null },
            ...{ problem: "day_full", reason: "That day already holds 20" },
          },
        ],
      }}
    />,
  );
  expect(
    shown("This cook did not lower stock by what was used."),
  ).toBeVisible();
  expect(shown("Stock of Garlic went from 500 g to 0 g")).toBeVisible();
  expect(shown(/from 0 g/)).toBeNull();
  expect(shown("Stock of Basil was set to out")).toBeVisible();
  expect(shown(/That day was full, so they were not planned$/)).toBeVisible();
});

test.each([
  ["about 150 g", { actual: "150" }, { before: "150", before_estimated: true }],
  ["260 g", { actual: "260" }, { before: "260" }],
  [
    "about 106 g",
    { actual: "106", estimated: true },
    { before: "200", unit: "ml", measure_estimated: true },
  ],
  // An exact bag, used up by a line in cups.
  [
    "200 g",
    { actual: "200", estimated: true, amount_estimated: true },
    { before: "1", unit: "bag", basis: "200 g" },
  ],
  ["about 300 g", { actual: "300", amount_estimated: true }, { before: "500" }],
] as const)("the record says %s", (words, line, change) => {
  const made = finishing().record("sam", ["curry"]);
  const place = { unit: "g", state: "", basis: "", food_id: "flour" };
  const taken = lineOf("Flour", "300", {
    ...line,
    changes: [{ id: "c", ...place, after: "0", amount: "0", ...change }],
  } as never);
  const [scope] = made.scopes;
  render(
    <RecordView
      record={{ ...made, scopes: [{ ...scope, lines: [taken] }] } as never}
    />,
  );
  // `shown` finds words of one element, and these are of several.
  const page = document.body.textContent;
  expect(page).toContain(`Flour ${words}`);
  const before = {
    "1": "1 bag",
    "150": "about 150 g",
    "200": "200 ml",
    "260": "260 g",
    "500": "500 g",
  }[change.before];
  expect(page).toContain(`went from ${before}`);
});

test.each([
  ["about 206 g", { unit: "ml", value: "200", measure_estimated: true }],
  ["200 g", { unit: "bag", basis: "200 g", value: "1" }],
])("a line and its details both say %s", (words, balance) => {
  const amount = words.replace(/\D/g, "");
  const line = lineOf("Flour", "300", {
    ...{ available: amount, taken: amount, actual: "0", estimated: true },
    on_hand: [{ state: "", basis: "", estimated: false, ...balance }],
  } as never);
  const review = {
    ...{ id: "rev", foods: [], expansion: { problem: null } },
    scopes: [{ scope_id: "a", batch_id: null, lines: [line], fresh: [] }],
  } as unknown as Review;
  render(
    <StockList
      review={review}
      answers={NOTHING}
      nameOf={() => "Bread"}
      onLine={() => {}}
      onSplit={() => {}}
    />,
  );
  const shownText = document.body.textContent;
  expect(shownText).toContain(`Flour ${words}, an estimate`);
  expect(shownText).toContain(`It asks for 300 g, and ${words} can be used.`);
});

test("a declined estimate", async () => {
  const { dones } = finishing();
  await open();
  await tick(/^Take it although it is an estimate of Oil/);
  expect(stock()).toContain("7 amounts leave stock, 1 of them an estimate");
  await press("Done");
  expect(dones()[0]).toMatchObject({
    edits: [{ line_id: "oil", accept_estimate: false }],
  });
});

test("an untouched line sends no edit", async () => {
  const { dones } = finishing();
  await open();
  await type(/^Amount used \(g\) of Chicken/, "40");
  await type(/^Amount used \(g\) of Chicken/, "50");
  await press("Done");
  expect(dones()[0]).toMatchObject({ edits: [] });
});

test("the list says what each line takes and why it is less", async () => {
  const reason = "Current stock limited deduction";
  finishing({
    lines: {
      curry: [
        lineOf("Butter", "50", { taken: "20", available: "20", reason }),
        lineOf("Salt", "5", {
          ...{ available: "0", taken: "0", on_hand: [], reason },
        }),
        lineOf("Water", "5", {
          ...{ available: null, requested: null, taken: "0" },
          reason: "Not tracked in stock",
        }),
      ],
    },
  });
  await open();
  expect(main()).toContain("Butter 20 g");
  expect(main()).toContain("That is all there was");
  expect(main()).toContain("Nothing counted in stock for this");
  expect(main()).toContain("Not tracked in stock");
  expect(stock()).toContain("1 amount leaves stock");
});

test("an optional line says so once", async () => {
  finishing({
    lines: {
      curry: [
        lineOf("Basil", "5", { optional: true }),
        lineOf("Lime", "6", {
          optional: true,
          original: "6 g lime (optional)",
        }),
      ],
    },
  });
  await open();
  expect(main()).toContain("The recipe says: 5 g basil (optional)");
  expect(main()).toContain("The recipe says: 6 g lime (optional)");
  expect(main()).not.toContain("(optional) (optional)");
});

test("a wrong amount stops Done and says why", async () => {
  const { dones } = finishing();
  await open();
  await type(/^Amount used \(g\) of Chicken/, "lots");
  expect(button("Done")).toHaveAccessibleDescription(
    "Chicken needs an amount, such as 80 or 1/2.",
  );
  await press("Done");
  expect(dones()).toHaveLength(0);
});

test("an amount that is left out needs no number", async () => {
  const { dones } = finishing();
  await open();
  await type(/^Amount used \(g\) of Chicken/, "");
  await tick(/^Leave this out of Chicken/);
  await press("Done");
  expect(dones()[0]).toMatchObject({ edits: [{ amount: null, skip: true }] });
});

test("offline", async () => {
  const { dones } = finishing();
  await open();
  await press(CLEAN);
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await press("Done");
  online.mockRestore();
  expect(said()).toContain("There is no connection");
  expect(dones()).toHaveLength(0);
  expect(button(CLEAN)).toHaveAttribute("aria-pressed", "true");
});

test("the foods of the review", async () => {
  const { dones } = finishing();
  await open();
  const group = screen.getByRole("group", { name: "Did anything run out?" });
  const foods = within(group).getAllByRole("button");
  expect(foods.map((each) => each.textContent)).toEqual([
    "Chicken",
    "Basil",
    "Garlic",
  ]);
  for (const food of foods)
    expect(food).not.toHaveAttribute("aria-pressed", "true");
  await press("Basil");
  await press("Done");
  expect(dones()[0]).toMatchObject({ ran_out: ["basil"] });
});

test("without foods nothing asks what ran out", async () => {
  finishing({ foods: [] });
  await open();
  expect(shown("Did anything run out?")).toBeNull();
  expect(button("Done")).toBeEnabled();
});

const DOUGH = {
  ...{ unit: "g", stock_unit: "g" },
  ...{ planned_amount: "1000", needed_amount: "400" },
  foods: [
    {
      ...{ id: "dough", name: "Dough", mode: "quantity" as const },
      ...{ needs_count: false, linked: true, planned: false },
      counted_in: ["g"],
    },
  ],
};
const withDough = (over: Parameters<typeof finishing>[0] = {}) =>
  finishing({
    cook: curry({
      parts: [
        part("Pizza", { scope_id: "curry", dish_id: "curry" }),
        part("Dough", { scope_id: "b", dish_id: "curry", batch_id: "b" }),
      ],
    }),
    foods: [foodOf("Dough"), foodOf("Basil")],
    outputs: { b: DOUGH },
    ...over,
  });

test("kept and gone exclude each other", async () => {
  const { dones } = withDough();
  await open();
  await tick(/^Add what you kept to stock of Dough/);
  expect(button("Dough")).toBeDisabled();
  expect(button("Dough")).toHaveAccessibleDescription(/you add what you kept/);
  await type(/^Thrown away \(g\) of Dough/, "50");
  expect(main()).toContain("550 g left to keep");
  await tick(/^Add what you kept to stock of Dough/);
  await press("Dough");
  await tick(/^Add what you kept to stock of Dough/);
  expect(
    screen.getByRole("option", { name: /because you said that it ran out/ }),
  ).toBeDisabled();
  expect(button("Done")).toHaveAccessibleDescription(
    /Choose what to keep it as/,
  );
  await press("Done");
  expect(dones()).toHaveLength(0);
});

test("a food that cannot take it", async () => {
  const { dones } = withDough({
    routes: {
      [COMPLETE]: refuse(409, {
        ...{ code: "other_unit", food_id: "dough" },
        message: "Dough is counted in ml",
      }),
    },
  });
  await open();
  await press("Clean plates for Pizza");
  await tick(/^Add what you kept to stock of Dough/);
  await press("Done");
  expect(dones()[0]).toMatchObject({
    outputs: [
      {
        ...{ actual_amount: "1000", retained_amount: "600" },
        credit: { food_id: "dough" },
      },
    ],
  });
  expect(said()).toContain("Dough is counted in ml");
  expect(screen.getByLabelText(/^Keep it as/)).toHaveValue("");
  expect(button("Clean plates for Pizza")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("the first portion goes to tomorrow's lunch", async () => {
  const { dones } = finishing();
  await open();
  expect(shown("None")).toBeVisible();
  await press("More leftovers of Weeknight chicken curry");
  expect(shown("Goes to Saturday lunch")).toBeVisible();
  await press(/^Change the day/);
  await type(/^Day/, "2027-01-03");
  await type(/^Meal/, "dinner");
  expect(shown("Goes to dinner on 3 January")).toBeVisible();
  await press("Done");
  expect(dones()[0].leftovers).toEqual([
    {
      ...{ scope_id: "curry", portions: 1 },
      ...{ planned_on: "2027-01-03", slot: "dinner" },
    },
  ]);
});

test("a day that has passed", async () => {
  finishing();
  await open();
  await press("More leftovers of Weeknight chicken curry");
  cleanup();
  vi.setSystemTime(FRIDAY + 2 * 86_400_000);
  await open();
  expect(shown("Goes to Saturday lunch. This day has passed")).toBeVisible();
});

test("the whole meal or its dishes", async () => {
  const { dones } = finishing({ cook: dinner() });
  await open();
  await press("More leftovers of Rice");
  expect(button("More leftovers of the whole meal")).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect(
    button("More leftovers of the whole meal"),
  ).toHaveAccessibleDescription("You chose leftovers of Rice");
  await press("Fewer leftovers of Rice");
  await press("More leftovers of the whole meal");
  expect(button("More leftovers of Rice")).toHaveAccessibleDescription(
    "You chose leftovers of the whole meal",
  );
  await press("Done");
  expect(dones()[0].leftovers).toMatchObject([{ scope_id: null, portions: 1 }]);
});

const FULL =
  "That day already holds 20 planned meals, so the leftovers were not planned";
test("a full day", async () => {
  const { world } = finishing();
  world.planned = { planned_meal_id: null, problem: "day_full", reason: FULL };
  await open();
  await press("More leftovers of Weeknight chicken curry");
  await press("Done");
  expect(shown("Saved. " + FULL)).toBeVisible();
});

test.each([
  [[], "Saved. Basil added to Shopping"],
  [["basil"], "Saved. Basil is already on the list"],
])("the message after Done", async (listed, words) => {
  const { world } = finishing();
  world.listed = listed;
  await open();
  await press("Basil");
  await press("Done");
  expect(shown(words)).toBeVisible();
  expect(address()).toBe("/meals");
});

test("Curry now and Rice later", async () => {
  const { dones } = finishing({ cook: dinner() });
  await open();
  await press("Not again for Rice");
  await tick("Rice");
  expect(main()).toContain(
    "Done saves Curry. Rice stays open, with your answers.",
  );
  await tick("Curry");
  expect(button("Done")).toHaveAccessibleDescription(
    "Choose at least one dish to finish.",
  );
  await tick("Curry");
  await press("Done");
  expect(shown("Saved for Curry. Rice is still open")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(address()).toBe("/cooking/c1");
  expect(dones()[0].dishes).toEqual([]);
  cleanup();
  await open();
  expect(button("Not again for Rice")).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByRole("button", { name: /for Curry$/ })).toBeNull();
  await press("Done");
  expect(dones()[1].dishes).toMatchObject([{ scope_id: "rice", rating: 1 }]);
  expect(address()).toBe("/meals");
  // The server takes back no cook that has two records.
  expect(shown("Saved")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

test("leftovers of the whole meal wait for the Done that ends it", async () => {
  const { dones } = finishing({ cook: dinner() });
  await open();
  await press("More leftovers of the whole meal");
  await tick("Rice");
  await press("Done");
  expect(dones()[0].leftovers).toEqual([]);
  cleanup();
  await open();
  expect(button("More leftovers of Rice")).toHaveAccessibleDescription(
    "You chose leftovers of the whole meal",
  );
  await press("Done");
  expect(dones()[1].leftovers).toMatchObject([{ scope_id: null, portions: 1 }]);
});

test("leftovers of the whole meal and of a dish never meet", async () => {
  finishing({ cook: dinner() });
  await open();
  await press("More leftovers of the whole meal");
  await tick("Rice");
  await press("More leftovers of Curry");
  expect(button("More leftovers of Curry")).toHaveAccessibleDescription(
    "You chose leftovers of the whole meal",
  );
  expect(button("Fewer leftovers of Curry")).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  expect(button("More leftovers of the whole meal")).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await press("Fewer leftovers of the whole meal");
  await press("More leftovers of Curry");
  await tick("Rice");
  expect(
    button("More leftovers of the whole meal"),
  ).toHaveAccessibleDescription("You chose leftovers of Curry");
  await press("Fewer leftovers of Curry");
  expect(button("More leftovers of the whole meal")).not.toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

test("leftovers of the whole meal show while only a batch is open", async () => {
  const made = finishing({
    cook: dinner({
      parts: [
        part("Curry"),
        part("Rice"),
        part("Dough", { scope_id: "b", dish_id: "rice", batch_id: "b" }),
      ],
    }),
  });
  await open();
  await press("More leftovers of the whole meal");
  await tick("Dough for Rice");
  await press("Done");
  cleanup();
  await open();
  expect(main()).toContain("Leftovers of the whole meal");
  await press("Done");
  expect(made.dones()[1].leftovers).toMatchObject([{ scope_id: null }]);
});

test("what someone else finished keeps no food from being gone", async () => {
  const made = withDough();
  await open();
  await tick(/^Add what you kept to stock of Dough/);
  expect(button("Dough")).toBeDisabled();
  made.record("sam", ["b"]);
  await pass(8);
  expect(button("Dough")).toBeEnabled();
});

test("only a batch is still open", async () => {
  const made = withDough();
  made.record("sam", ["curry"]);
  await open();
  expect(title()).toHaveTextContent("Finish Dough for Pizza");
  expect(screen.queryByRole("button", { name: /^Clean plates/ })).toBeNull();
});

test("the same amounts are sent again", async () => {
  const { world, dones } = finishing();
  await open();
  await press(CLEAN);
  let first = true;
  // Sam put butter in stock, so the first one is refused.
  const complete = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    const reply = await (first && String(url).endsWith("/complete")
      ? ((first = false),
        world.reviews.push({ ...world.reviews[0], id: "gone" }),
        refuse(409, { code: "stock_changed", message: "Stock changed" }))
      : complete(url, init));
    return reply;
  });
  await press("Done");
  expect(dones()).toHaveLength(1);
  expect(dones()[0].review_id).toBe("rev3");
  expect(world.records).toHaveLength(1);
  expect(address()).toBe("/meals");
});

/** Refuses the first Done, because of what `change` did to stock. */
function refusedOnce(change: () => void) {
  const answer = vi.mocked(fetch).getMockImplementation()!;
  let first = true;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (!first || !String(url).endsWith("/complete")) return answer(url, init);
    first = false;
    change();
    return refuse(409, { code: "stock_changed", message: "Stock changed" });
  });
}

test("a smaller amount waits for another press", async () => {
  const { world, dones } = finishing();
  await open();
  refusedOnce(() => {
    world.lines = {
      curry: CURRY.curry.map((line) =>
        line.food === "Butter"
          ? { ...line, available: "20", taken: "20" }
          : line,
      ),
    };
  });
  await press("Done");
  expect(said()).toContain("Butter: 20 g, was 50 g");
  expect(said()).toContain("Nothing is saved yet");
  expect(world.records).toHaveLength(0);
  await press("Done");
  expect(dones()).toHaveLength(1);
  expect(world.records).toHaveLength(1);
});

test("a refused Done whose new amounts are lost says that nothing is saved", async () => {
  const { world, dones } = finishing();
  await open();
  await press(CLEAN);
  const answer = vi.mocked(fetch).getMockImplementation()!;
  let refused = false;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (refused && String(url).endsWith("/cook-reviews")) return lost();
    if (refused || !String(url).endsWith("/complete")) return answer(url, init);
    refused = true;
    return refuse(409, { code: "stock_changed", message: "Stock changed" });
  });
  await press("Done");
  expect(said()).toContain("Nothing is saved yet. The server gave no answer.");
  expect(button(CLEAN)).toHaveAttribute("aria-pressed", "true");
  vi.mocked(fetch).mockImplementation(answer);
  await press("Done");
  expect(dones()).toHaveLength(1);
  expect(world.records).toHaveLength(1);
});

test("a food that someone bought", async () => {
  const { world, dones } = finishing();
  await open();
  await press("Basil");
  refusedOnce(() => {
    world.foods = [foodOf("Chicken"), foodOf("Basil", "80"), foodOf("Garlic")];
  });
  await press("Done");
  expect(said()).toContain("The stock of Basil changed");
  expect(button("Basil")).toHaveAttribute("aria-pressed", "false");
  await press("Done");
  expect(dones()[0]).toMatchObject({ ran_out: [] });
});

test("an amount in another unit", async () => {
  const butter = (unit: string, requested: string) =>
    lineOf("Butter", requested, { unit });
  const { world, dones } = finishing({
    lines: { curry: [butter("ml", "100")] },
  });
  await open();
  await type(/^Amount used \(ml\) of Butter/, "200");
  refusedOnce(() => {
    world.lines = { curry: [butter("g", "91")] };
  });
  await press("Done");
  expect(said()).toContain(
    "Butter is measured in g now, so your 200 ml became 182 g.",
  );
  expect(world.records).toHaveLength(0);
  await press("Done");
  expect(dones()[0]).toMatchObject({ edits: [{ amount: "182" }] });
});

/** The first Done arrives, or not, and gets no answer. */
function losing(arrives: boolean) {
  const answer = vi.mocked(fetch).getMockImplementation()!;
  const sent: unknown[] = [];
  let first = true;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (!String(url).endsWith("/complete")) return answer(url, init);
    sent.push(JSON.parse(String(init!.body)));
    if (!first) return answer(url, init);
    first = false;
    if (arrives) await answer(url, init);
    return lost();
  });
  return sent;
}

test.each([true, false])(
  "a lost Done is sent again as it was, arrived: %s",
  async (arrived) => {
    const made = finishing();
    await open();
    await press(CLEAN);
    const sent = losing(arrived);
    await press("Done");
    expect(shown(/^Saved/)).toBeNull();
    if (!arrived) {
      expect(said()).toContain("this cook may not be saved");
      await reload();
      expect(button(CLEAN)).toHaveAttribute("aria-pressed", "true");
      expect(said()).toContain("this cook may not be saved");
      await press("Done");
    }
    await pass(5);
    // Opening the page again asked for a new review, so one that never arrived is refused then.
    expect(sent).toHaveLength(arrived ? 2 : 3);
    expect(sent[1]).toEqual(sent[0]);
    expect(made.world.records).toHaveLength(1);
    expect(made.world.records[0].scopes[0].rating).toBe(5);
    expect(main()).not.toContain("not saved");
  },
);

test("other answers after a lost Done", async () => {
  const made = finishing();
  await open();
  await press(CLEAN);
  const sent = losing(true);
  await press("Done");
  // Before this page hears that it had arrived.
  await press(AGAIN);
  await type(/^Note for next time/, "Less salt");
  await press("Done");
  await pass(5);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(made.world.records).toHaveLength(1);
  expect(made.world.records[0].scopes[0].rating).toBe(5);
  expect(said()).toContain("Your first Done had arrived. Saved.");
  expect(said()).toContain("Weeknight chicken curry: Not again");
  expect(said()).toContain("“Less salt”");
  expect(main()).toContain("alice finished this cook");
  expect(button(/^Undo/)).toBeVisible();
  expect(address()).toBe("/cooking/c1/finish");
});

test("two Dones at once", async () => {
  const made = finishing();
  await open();
  await press(AGAIN);
  await type(/^Note for next time/, "Less salt");
  const answer = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (String(url).endsWith("/complete") && !made.world.records.length)
      made.record("Sam", ["curry"]);
    return answer(url, init);
  });
  await press("Done");
  await pass(5);
  expect(main()).toContain("Sam finished this cook on Friday 25 December");
  expect(main()).toContain("Your answers are not saved:");
  expect(main()).toContain("Weeknight chicken curry: Not again");
  expect(main()).toContain("“Less salt”");
  expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
  expect(made.world.records).toHaveLength(1);
});

test("dropped elsewhere", async () => {
  const { world } = finishing();
  await open();
  await press(CLEAN);
  world.ended = { state: "abandoned", cook_records: [] };
  await pass(5);
  expect(main()).toContain("This cook was dropped");
  expect(main()).toContain("Weeknight chicken curry: Clean plates");
  expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
});

test("a cook that was taken back", async () => {
  const { world } = finishing();
  world.ended = {
    ...{ state: "completed", cook_records: [] },
    undone: {
      ...{ undone_by: "Sam", undone_at: "" },
      cook_session_id: "c2",
    },
  };
  await open();
  expect(main()).toContain("Sam took this cook back");
  expect(screen.getByRole("link", { name: "Go on with it" })).toHaveAttribute(
    "href",
    "/cooking/c2/finish",
  );
  cleanup();
  await open("/cooking/c1");
  expect(main()).toContain("Sam took this cook back.");
  expect(shown("Recorded.")).toBeNull();
});

test("an old address of the form leads to the page", async () => {
  finishing();
  window.history.replaceState(null, "", "/");
  await open("/cooking/c1#finish");
  expect(address()).toBe("/cooking/c1/finish");
  expect(window.location.hash).toBe("");
});

test("a late reply moves no one", async () => {
  const slow = heldBack();
  const made = finishing({ routes: { [COMPLETE]: slow.route } });
  await open();
  await press("Done");
  fireEvent.click(screen.getAllByRole("link", { name: "Shopping" })[0]);
  await pass();
  await slow.answer(made.complete);
  await pass();
  expect(shown("Saved")).toBeVisible();
  expect(address()).toBe("/shopping");
});

const UNDO = "POST /cook-records/meals/rec1/undo";
const copy = () => ({
  ...{ id: "c2", kept: [] },
});
test.each([
  [
    refuse(409, {
      code: "already_closed",
      message: "Sam took this cook back already",
      cook_session_id: "c2",
    }),
    "Sam took this cook back already.",
    "/cooking/c2/finish",
  ],
  [
    refuse(409, "Undo the newer cook first"),
    "Undo the newer cook first.",
    "/meals",
  ],
])("a refused Undo", async (reply, words, at) => {
  finishing({ routes: { [UNDO]: () => reply } });
  await open();
  await press("Done");
  await press("Undo");
  expect(shown(words)).toBeVisible();
  expect(address()).toBe(at);
});

const goingBack = () => screen.queryByText("Taking it back…");
test("Undo says that it is on its way", async () => {
  const slow = heldBack();
  const made = finishing({ routes: { [UNDO]: slow.route } });
  await open();
  await press("Done");
  await press("Undo");
  expect(goingBack()).toBeVisible();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  // It outlasts other messages, and the page.
  await pass(15);
  expect(goingBack()).toBeVisible();
  fireEvent.click(screen.getAllByRole("link", { name: "Shopping" })[0]);
  await pass();
  expect(goingBack()).toBeVisible();
  expect(address()).toBe("/shopping");
  made.world.others = [curry({ id: "c2" })];
  await slow.answer(copy);
  await pass();
  expect(address()).toBe("/cooking/c2/finish");
  expect(title()).toHaveTextContent("How was the curry?");
  await pass(1);
  expect(goingBack()).toBeNull();
});

test("the page opens without the list of cooks", async () => {
  let down = false;
  finishing({
    routes: {
      [UNDO]: () => {
        down = true;
        return copy();
      },
      "GET /cook-sessions": () =>
        down ? new Promise(() => undefined) : { cook_sessions: [curry()] },
    },
  });
  await open();
  await press("Done");
  await press("Undo");
  expect(address()).toBe("/meals");
  expect(goingBack()).toBeVisible();
  await pass(2);
  expect(address()).toBe("/cooking/c2/finish");
  expect(title()).toHaveTextContent("Finish");
});

test("the next person reads nothing of an Undo", async () => {
  const slow = heldBack();
  finishing({ routes: { [UNDO]: slow.route } });
  await open();
  await press("Done");
  await press("Undo");
  fireEvent.click(screen.getAllByRole("link", { name: "Settings" })[0]);
  await pass();
  fireEvent.click(button("Sign out"));
  await pass(1);
  expect(goingBack()).toBeNull();
  await slow.answer(copy);
  await pass(3);
  expect(address()).not.toMatch(/finish/);
  expect(goingBack()).toBeNull();
});

test("a lost Undo", async () => {
  const { undos } = finishing({ routes: { [UNDO]: inTurn(lost, copy) } });
  await open();
  await press("Done");
  await press("Undo");
  expect(
    shown(/^No answer came, so this cook may not be taken back/),
  ).toBeVisible();
  await pass(1);
  expect(goingBack()).toBeNull();
  await press("Undo");
  expect(address()).toBe("/cooking/c2/finish");
  expect(undos()).toHaveLength(2);
  expect(undos()[1].body).toEqual(undos()[0].body);
});

test("signing out clears the answers", async () => {
  const slow = heldBack();
  const made = finishing({ routes: { [COMPLETE]: slow.route } });
  await open();
  await press(CLEAN);
  await press("Done");
  const kept = () =>
    Object.keys(sessionStorage).filter((key) => key.includes("finish"));
  expect(kept()).not.toEqual([]);
  fireEvent.click(screen.getAllByRole("link", { name: "Settings" })[0]);
  await pass();
  fireEvent.click(button("Sign out"));
  await pass();
  expect(kept()).toEqual([]);
  await slow.answer(made.complete);
  await pass();
  expect(shown(/^Saved/)).toBeNull();
  expect(kept()).toEqual([]);
});

type Edit = { amount?: string; skip?: boolean; note?: string };
/**
 * A copy that an Undo opened. Butter was counted in ml then, and the recipe asked 100 ml. As the server
 * does, the record has what someone typed as `requested`. Now butter is counted in `unit`.
 */
const afterUndo = (
  edit: Edit,
  { asked = true, unit = "g", now = "91", more = {} } = {},
) => {
  const record = finishing().record("alice", ["curry"]);
  const line = { scope_id: "curry", line_id: "butter" };
  return finishing({
    lines: { curry: [lineOf("Butter", now, { unit })] },
    over: {
      answers: {
        ...{ deduct: true, outputs: [], ran_out: [], leftovers: [] },
        ...{ dishes: [], edits: [{ ...line, ...edit }], ...more },
      },
      asked:
        asked && edit.amount ? [{ ...line, unit: "ml", amount: "100" }] : [],
      snapshot: { undone_record_id: "rec0" },
    } as never,
    routes: {
      "GET /cook-records/meals/rec0": {
        ...record,
        ran_out: [{ food_id: "basil", food: "Basil" }],
        scopes: [
          {
            ...record.scopes[0],
            lines: [
              {
                ...record.scopes[0].lines[4],
                ...{ unit: "ml", requested: edit.amount ?? "100" },
              },
            ],
          },
        ],
      },
    },
  });
};

test("answers of a cook that was taken back come with their units", async () => {
  const { dones } = afterUndo(
    { amount: "200", skip: false, note: "" },
    {
      more: {
        ran_out: ["basil"],
        dishes: [{ scope_id: "curry", rating: 3, note: "Less salt" }],
      },
    },
  );
  await open();
  expect(main()).toContain("This cook was taken back");
  expect(button("It was fine for Weeknight chicken curry")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(button("Basil")).toHaveAttribute("aria-pressed", "true");
  expect(said()).toContain("your 200 ml became 182 g");
  await press("Done");
  expect(dones()[0]).toMatchObject({
    ...{ edits: [{ amount: "182" }], ran_out: ["basil"] },
    dishes: [{ rating: 3, note: "Less salt" }],
  });
});

test("half of what the recipe asks stays half after an Undo", async () => {
  const { dones } = afterUndo({ amount: "50" });
  await open();
  expect(said()).toContain("your 50 ml became 45.5 g");
  await press("Done");
  expect(dones()[0].edits).toMatchObject([{ amount: "45.5" }]);
});

test("an amount from before an Undo that nobody can convert is asked again", async () => {
  const { dones } = afterUndo({ amount: "50" }, { asked: false });
  await open();
  expect(said()).toContain(
    "Butter is measured in g now, so enter your amount again",
  );
  await press("Done");
  expect(dones()[0].edits).toEqual([]);
});

test("an amount in the same unit stays as it was typed after an Undo", async () => {
  // Even when nothing tells what the recipe asked then.
  const { dones } = afterUndo(
    { amount: "50" },
    { asked: false, unit: "ml", now: "100" },
  );
  await open();
  expect(said()).toBe("");
  await press("Done");
  expect(dones()[0].edits).toMatchObject([{ amount: "50" }]);
});

test.each([{ skip: true }, { note: "Salted" }])(
  "a line without a typed amount needs no conversion after an Undo: %o",
  async (edit) => {
    const { dones } = afterUndo(edit);
    await open();
    expect(said()).toBe("");
    await press("Done");
    expect(dones()[0].edits).toMatchObject([{ ...edit, amount: null }]);
  },
);

/** A copy that an Undo opened, with a face and a note from before. */
const broughtBack = () => {
  const record = finishing().record("alice", ["curry"]);
  return finishing({
    over: {
      answers: {
        ...{ deduct: true, outputs: [], ran_out: [], leftovers: [], edits: [] },
        dishes: [{ scope_id: "curry", rating: 5, note: "Less salt" }],
      },
      snapshot: { undone_record_id: "rec0" },
    } as never,
    routes: { "GET /cook-records/meals/rec0": record },
  });
};

test.each([true, false])(
  "a lost Done after an Undo misses no answer, with a reload: %s",
  async (reloaded) => {
    const { world } = broughtBack();
    await open();
    expect(button(CLEAN)).toHaveAttribute("aria-pressed", "true");
    losing(true);
    await press("Done");
    if (reloaded) await reload();
    await pass(8);
    expect(world.records).toHaveLength(1);
    expect(main()).not.toContain("not saved");
  },
);

test("answers that an Undo brought back are listed when somebody drops the cook", async () => {
  const { world } = broughtBack();
  await open();
  world.ended = { state: "abandoned", cook_records: [] };
  await pass(8);
  expect(main()).toContain("This cook was dropped");
  expect(main()).toContain("Weeknight chicken curry: Clean plates");
  expect(main()).toContain("“Less salt”");
});

test("the page says nothing of a cook that is not there", async () => {
  finishing({
    routes: { "GET /cook-sessions/c1": refuse(404, "Cook session not found") },
  });
  await open();
  expect(page().getByRole("heading", { level: 1 })).toHaveTextContent(
    /not|nothing/i,
  );
  expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
});
