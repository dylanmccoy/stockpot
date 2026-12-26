import { describe, expect, test } from "vitest";
import {
  carryOver,
  chosen,
  planShown,
  rebase,
  requestOf,
  revisionOf,
  sameFoods,
  type Plan,
} from "./choices";
import { besideSaved, besideText } from "./cookBeside";
import { pasta, picked, planOfWork } from "./plan.fixture";
import { plannedAmount } from "./Row";

const oil = { ...picked("oil"), explicit: true };
const plan = (selections: object = {}, over: object = {}) =>
  planOfWork(
    {
      selections: {
        fat: picked("butter"),
        parsley: picked("parsley"),
        ...selections,
      },
    },
    over as Record<string, unknown>,
  ) as unknown as Plan;
const workOf = (selections: object = {}) => chosen(plan(selections));

test("a food that stock picked is no choice", () => {
  const byStock = {
    ...{ ...picked("oil"), explicit: false, stock_food_id: "food:olive-oil" },
  };
  expect(sameFoods(workOf(), workOf({ fat: byStock }))).toBe(true);
  expect(sameFoods(workOf(), workOf({ fat: oil }))).toBe(false);
});

test("two devices that changed different things both count", () => {
  const theirs = plan({ parsley: { ...picked("parsley"), included: false } });
  const { work, differs } = rebase(
    workOf({ fat: oil }),
    chosen(theirs),
    [workOf()],
    theirs,
  );
  expect(differs).toEqual([]);
  expect(work.selections).toMatchObject({
    fat: { choice_id: "oil", explicit: true },
    parsley: { included: false },
  });
});

test.each([
  [{ substitute: "ghee", explicit: true }, "ghee"],
  [
    { substitute: "ghee", substitution_factor: "3/4", explicit: true },
    "ghee at 3/4 of the amount",
  ],
  [{ explicit: true, stock_food_id: "food:margarine" }, "margarine"],
])("the same food chosen twice is named with both sides (%#)", (mine, here) => {
  const theirs = plan({ fat: oil });
  const { work, differs } = rebase(
    workOf({ fat: { ...picked("butter"), ...mine } }),
    chosen(theirs),
    [workOf()],
    theirs,
  );
  expect(differs).toEqual([{ food: "butter", there: "olive oil", here }]);
  expect(work.selections.fat).toMatchObject(mine);
});

test("a typed food is told from the same one of the recipe", () => {
  const typed = {
    ...picked("butter"),
    explicit: true,
    substitute: "olive oil",
  };
  const differ = (mine: object, there: object) => {
    const theirs = plan({ fat: there });
    const work = workOf({ fat: mine });
    return rebase(work, chosen(theirs), [workOf()], theirs).differs;
  };
  expect(differ(typed, oil)).toEqual([
    { food: "butter", there: "olive oil", here: "olive oil (typed in)" },
  ]);
  expect(differ(oil, typed)).toEqual([
    { food: "butter", there: "olive oil (typed in)", here: "olive oil" },
  ]);
});

test("linked recipes that two devices chose differently are named too", () => {
  const use = { path: ["u"], label: "Red sauce", title: "Red sauce" };
  const choice = {
    ...{ path: ["u"], revision_id: "r1", output_id: "red", separate: false },
    ...{ selections: {}, measurement_context: "" },
  };
  const theirs = plan(
    {},
    {
      uses: [use],
      component_choices: [{ ...choice, sourcing: "buy" }],
    },
  );
  const mine = { ...workOf(), choices: [{ ...choice, stock_amount: "80" }] };
  expect(rebase(mine, chosen(theirs), [workOf()], theirs).differs).toEqual([
    {
      food: "Red sauce",
      there: "buy what is missing",
      here: "make what is missing, 80 from stock",
    },
  ]);
});

test("choices move to a newer recipe, and those that lost their food are named", () => {
  const old = plan(
    {
      fat: { ...oil, scale_mode: "fixed" },
      parsley: { ...picked("chives"), explicit: true },
      gone: { ...picked("x"), explicit: true },
    },
    { version: 3 },
  );
  old.requirements.push({
    ...old.requirements[0],
    ...{ id: "gone", choices: [{ id: "x", food: "saffron", food_id: null }] },
  } as unknown as Plan["requirements"][number]);
  const now = plan({}, { revision_id: "rev2", current_revision: "rev2" });
  const { work, lost } = carryOver(chosen(old), old, now);
  expect(lost).toEqual(["parsley", "saffron"]);
  expect(work.selections).toEqual({
    fat: { ...oil, scale_mode: "fixed" },
    parsley: picked("parsley"),
  });
});

test("a request names the plan and the recipe it was made on", () => {
  const saved = plan({}, { version: 3 });
  expect(revisionOf(saved)).toBe("rev1:3");
  expect(requestOf(chosen(saved), revisionOf(saved), "3/2")).toMatchObject({
    ...{ base_revision: "rev1", version: 3, scale: "3/2" },
  });
  expect(planShown(pasta, saved)).toEqual({
    version: 3,
    base_revision: "rev1",
  });
  // Not read yet: whatever is saved counts.
  expect(planShown(pasta, null)).toEqual({ version: null });
});

test.each([
  [
    "another line of it",
    { lines: { butter: { scale_mode: "fixed" } } },
    { lines: { flour: { scale_mode: "fixed" } } },
    "make what is missing, amounts of its own: fixed",
  ],
  [
    "another version",
    { sourcing: "buy", revision_id: "s2" },
    { sourcing: "buy" },
    "buy what is missing",
  ],
  [
    "a factor that does nothing",
    { lines: { butter: { custom_factor: "2" } } },
    { lines: { butter: { custom_factor: "3" } } },
    null,
  ],
])("a linked recipe on two devices: %s", (_, mine, theirs, here) => {
  const use = { path: ["a"], label: "Sauce", title: "Sauce" };
  const linked = ({
    lines = {},
    ...choice
  }: {
    lines?: Record<string, object>;
    sourcing?: string;
    revision_id?: string;
  }) =>
    plan(
      {},
      {
        uses: [use],
        component_choices: [
          {
            ...{ path: ["a"], revision_id: "s1", output_id: "o1" },
            ...{ separate: false, measurement_context: "" },
            selections: Object.fromEntries(
              Object.entries(lines).map(([id, line]) => [
                id,
                { ...picked(id), ...line },
              ]),
            ),
            ...choice,
          },
        ],
      },
    );
  const latest = linked(theirs);
  const { work, differs } = rebase(
    chosen(linked(mine)),
    chosen(latest),
    [workOf()],
    latest,
  );
  expect(differs).toEqual(
    here ? [{ food: "Sauce", there: "chosen differently", here }] : [],
  );
  expect(work.choices).toEqual(chosen(linked(mine)).choices);
});

test("the amount of a row", () => {
  const says = (
    original: string,
    display: string,
    [value, scale_factor]: [string, string],
    estimated = false,
  ) => {
    const amount = { kind: "measured", value, unit: "unit" };
    return plannedAmount(original, {
      ...{ display, estimated, amount, scale_factor },
    });
  };
  expect(says("6 eggs", "9 unit", ["9", "3/2"])).toBe("9");
  expect(says("6 eggs", "9 unit", ["9", "3/2"], true)).toBe("about 9");
  expect(says("6 eggs", "about 9 unit", ["9", "3/2"], true)).toBe("about 9");
  // A size is no amount, at any scale.
  expect(says("9-inch pie crust", "9 unit", ["9", "1"])).toBe("");
  expect(says("9-inch pie crust", "18 unit", ["18", "2"])).toBe("");
  expect(says("2 9-inch pie crusts", "4 unit", ["4", "2"])).toBe("4");
});

describe("what a cook takes beside the saved choices", () => {
  type Lines = Record<string, object>;
  /** A plan whose lines say the food that they take, as the server's do. `byStock` is what it picked. */
  const took = (lines: Lines = {}, over: object = {}, byStock?: string) => {
    const made = plan(lines, { version: 3, ...over });
    return {
      ...made,
      requirements: made.requirements.map((need) => {
        const { selection } = need;
        const choices = need.choices.map(({ id, food }) => ({ id, food }));
        const { food: own } = choices.find(
          ({ id }) => id === selection.choice_id,
        )!;
        const food =
          (need.id === "fat" && byStock) ||
          selection.stock_food_id?.slice("food:".length) ||
          own;
        return {
          ...{ ...need, choices, food: selection.substitute ?? food },
          choice: { food_id: "food:" + food, food },
          source_choice: { food_id: "food:" + own, food: own },
        };
      }),
    } as unknown as Plan;
  };
  const says = (saved: Plan | null, cooked: Plan | null) => {
    const beside = besideSaved(saved, cooked as never);
    return beside && besideText(beside);
  };
  const oil = { ...picked("oil"), explicit: true };
  const butter = { ...picked("butter"), explicit: true };
  const noParsley = {
    ...{ ...picked("parsley"), included: false, inclusion_explicit: true },
  };
  const NOT_ALL = "This cook does not use all of your saved choices.";
  const FOLLOWS =
    "This cook follows the recipe as it is written, and not your saved choices.";
  const linked = (over: object = {}) => ({
    component_choices: [
      {
        ...{ path: ["use"], revision_id: "s1", output_id: "o1" },
        ...{ separate: false, selections: {}, measurement_context: "" },
        ...over,
      },
    ],
  });

  test.each<[string, Plan | null, Plan | null]>([
    ["nothing is saved", took({}, { version: 0 }), took()],
    ["the saved choices are not known", null, took()],
    ["the cook is not known", took({ fat: oil }), null],
    ["the cook uses them", took({ fat: oil }), took({ fat: oil })],
    [
      "only servings and ticks",
      took({}, { scale: "2", checked: ["a"] }),
      took(),
    ],
    [
      "nobody decided about the parsley",
      took({ fat: oil }),
      took({
        fat: oil,
        parsley: { ...picked("parsley"), inclusion_explicit: true },
      }),
    ],
    ["stock picked the oil for the cook", took(), took({ fat: picked("oil") })],
    [
      "stock picked the same oil by itself",
      took({ fat: oil }),
      took({ fat: picked("oil") }),
    ],
    [
      "the cook used the saved butter while there was only margarine",
      took({ fat: butter }),
      took({ fat: butter }, {}, "margarine"),
    ],
    [
      "stock has only margarine for the butter, now as then",
      took({ fat: butter }, {}, "margarine"),
      took({}, {}, "margarine"),
    ],
    [
      "the choices are for an earlier recipe",
      took({ fat: oil }, { current_revision: "rev2" }),
      took(),
    ],
    [
      "the cook is of an earlier recipe",
      took({ fat: oil }),
      took({}, { revision_id: "rev0" }),
    ],
    [
      "a linked recipe has a newer version",
      took({}, linked()),
      took({}, linked({ revision_id: "s2" })),
    ],
  ])("nothing when %s", (_, saved, cooked) =>
    expect(says(saved, cooked)).toBeNull(),
  );

  test("the food of the recipe instead of the saved one", () =>
    expect(says(took({ fat: oil }), took())).toBe(
      "This cook uses butter, as the recipe is written, and not your saved choices.",
    ));

  test("each of several foods", () =>
    expect(says(took({ fat: oil, parsley: noParsley }), took())).toBe(
      "This cook uses butter and parsley, as the recipe is written, and not your saved choices.",
    ));

  test.each<[string, Plan, Plan]>([
    [
      "an amount",
      took({ fat: { ...picked("butter"), scale_mode: "fixed" } }),
      took(),
    ],
    ["a linked recipe", took({}, linked({ sourcing: "buy" })), took()],
  ])("%s that differs", (_, saved, cooked) =>
    expect(says(saved, cooked)).toBe(FOLLOWS),
  );

  const ghee = { ...picked("butter"), explicit: true, substitute: "ghee" };
  test.each<[string, Plan, Plan]>([
    ["ghee of someone else", took({ fat: oil }), took({ fat: ghee })],
    ["oil that was chosen since", took({ fat: oil }), took({ fat: ghee })],
    [
      "other choices for another line",
      took({ fat: oil }),
      took({ parsley: noParsley }),
    ],
    [
      "a food that is left out for me",
      took({ parsley: { ...picked("parsley"), inclusion_explicit: true } }),
      took({ parsley: noParsley }),
    ],
    [
      "margarine that stock picked for butter",
      took({ fat: butter }),
      took({}, {}, "margarine"),
    ],
    [
      "margarine that someone else picked for butter",
      took({ fat: butter }),
      took({ fat: { ...butter, stock_food_id: "food:margarine" } }),
    ],
  ])("%s", (_, saved, cooked) => expect(says(saved, cooked)).toBe(NOT_ALL));
});
