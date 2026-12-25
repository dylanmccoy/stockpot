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
import { isSize, plannedAmount } from "./Row";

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
    workOf(),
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
    workOf(),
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
  expect(rebase(mine, chosen(theirs), workOf(), theirs).differs).toEqual([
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

test("an estimate says that it is one", () => {
  expect(plannedAmount("100 g", true)).toBe("about 100 g");
  expect(plannedAmount("100 g", false)).toBe("100 g");
  expect(plannedAmount("about 100 g", true)).toBe("about 100 g");
});

test("the size of one piece is no amount", () => {
  const read = (text: string, value: string) => {
    const amount = { kind: "measured", value, unit: "unit" };
    const line = {
      ...{ id: "line-fat", text },
      interpretation: {
        requirements: [{ id: "fat", choices: [{ id: "butter", amount }] }],
      },
    };
    const recipe = {
      ...pasta,
      document: { ...pasta.document, ingredients: [line] },
    } as unknown as typeof pasta;
    return isSize(recipe, plan().requirements[0]);
  };
  expect(read("9-inch pie crust", "9")).toBe(true);
  expect(read("9 pie crusts", "9")).toBe(false);
});
