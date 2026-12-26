import { expect, test } from "vitest";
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
