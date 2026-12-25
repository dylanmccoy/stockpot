import { screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { refuse } from "../fakeServer";
import {
  choose,
  day,
  follow,
  kitchen,
  lacksOf,
  mealOf,
  on,
  open,
  pass,
  planOf,
  press,
  recipeOf,
  visibility,
} from "./household.fixture";

const WEEK = "Add what these days need to the shopping list";
const ADD = "POST /shopping-list/recipes";
const wants = (recipe_id: string, scale: string) => ({
  ...{ recipe_id, scale, selections: {}, component_choices: [] },
});

test("scales, other uses and what is left out", async () => {
  const plans = [
    planOf({ scale: "2" }),
    planOf({ title: "Rest", kind: "leftovers", scale: null, portions: 2 }),
    planOf({ title: "Pot", status: "cooking", cook_session_id: "c1" }),
    planOf({ title: "Odd", recipe_id: "odd", planned_on: on(24) }),
    planOf({
      ...{ title: "Feast", recipe_id: null, meal_id: "feast" },
      ...{ planned_on: on(25), scale: "3/2" },
    }),
    planOf({ title: "Curry", recipe_id: "curry", planned_on: on(26) }),
    // Beyond the seven days.
    planOf({ planned_on: on(30) }),
  ];
  const reason = "No steps yet";
  const { asked } = kitchen({
    plans,
    lacks: [lacksOf(plans[3], { status: "not_worked_out", reason })],
    meals: [
      mealOf(
        "Feast",
        [
          { recipe_id: "soup", factor: "1/2" },
          { recipe_id: "tacos", included: false },
          { recipe_id: "pasta" },
        ],
        "2",
      ),
    ],
  });
  await open();
  expect(screen.getByText(/^Left out/)).toHaveTextContent(/: Odd$/);
  await press(WEEK);
  expect(asked(ADD)).toHaveLength(1);
  expect(asked(ADD)[0].body.recipes).toEqual([
    ...[wants("soup", "2"), wants("soup", "3/2")],
    ...[wants("pasta", "3"), wants("curry", "1")],
  ]);

  // One plan takes every other use of its own recipes along.
  await choose(/^More for Soup, Wednesday/, "Add to shopping list");
  expect(asked(ADD)[1].body.recipes).toEqual([
    ...[wants("soup", "2"), wants("soup", "3/2")],
  ]);
  await choose(/^More for Curry/, "Add to shopping list");
  expect(asked(ADD)[2].body.recipes).toEqual([wants("curry", "1")]);
});

test("Undo takes back the whole press", async () => {
  const items = [
    {
      ...{ id: "i1", version: 1, name: "Egg", result: "added", amount: "2" },
      ...{ unit: "each", status: "missing", optional: false },
      food: { id: "egg", name: "Egg", category: null },
    },
  ];
  const { asked } = kitchen({
    plans: [planOf()],
    routes: { [ADD]: () => ({ items }) },
  });
  await open();
  await press(WEEK);
  await press("Undo");
  expect(asked(ADD + "/undo")[0].body.add_operation_id).toBe(
    asked(ADD)[0].body.operation_id,
  );
});

test("words that are not on the list", async () => {
  const remark = "then 2 cups chicken broth";
  const recipes = [
    recipeOf("Soup", {
      unsure: [{ remarks: [remark], text: "chicken" }] as never,
    }),
  ];
  const { world } = kitchen({ plans: [planOf()], recipes });
  await open();
  await press(WEEK);
  expect(
    screen.getAllByText("Nothing to add. Not on the list: " + remark),
  ).not.toEqual([]);
  world.recipes = [recipeOf("Soup")];
});

test("a lost add is sent again as one", async () => {
  const { loseReply, asked } = kitchen({ plans: [planOf()] });
  await open();
  loseReply(ADD);
  await press(WEEK);
  expect(screen.getByText(/^Not saved yet/)).toBeVisible();
  await pass(12);
  const sent = asked(ADD);
  expect(sent.length).toBeGreaterThan(1);
  expect(new Set(sent.map(({ body }) => body.operation_id)).size).toBe(1);
  expect(screen.queryByText(/^Not saved yet/)).toBeNull();
});

test("more than 50 dishes", async () => {
  const { asked } = kitchen({
    plans: [
      planOf({ title: "Feast", recipe_id: null, meal_id: "feast" }),
      planOf(),
    ],
    meals: [
      mealOf(
        "Feast",
        Array.from({ length: 50 }, () => ({})),
      ),
    ],
  });
  await open();
  await press(WEEK);
  expect(asked(ADD)).toEqual([]);
  expect(screen.getByRole("alert")).toHaveTextContent(
    "This is 51 dishes, and at most 50 can be added at once.",
  );
});

test("nothing to buy", async () => {
  kitchen({
    plans: [planOf({ kind: "leftovers", scale: null, portions: 2 })],
  });
  await open();
  expect(screen.queryByRole("button", { name: WEEK })).toBeNull();
});

test("a later plan takes the others of its week along", async () => {
  const { asked } = kitchen({
    plans: [
      planOf({ scale: "2" }),
      planOf({ planned_on: on(30) }),
      planOf({ planned_on: on(31), scale: "3" }),
    ],
  });
  await open("/meals?from=" + on(30));
  await choose(/^More for Soup.*Thursday/, "Add to shopping list");
  expect(asked(ADD)[0].body.recipes).toEqual([
    ...[wants("soup", "3"), wants("soup", "2"), wants("soup", "1")],
  ]);
});

test("words of recipes that came or changed since the page opened", async () => {
  const unsure = (...remarks: string[]) =>
    ({ unsure: [{ remarks, text: "chicken" }] }) as never;
  const { world, asked } = kitchen({ plans: [planOf()] });
  await open();
  const old = recipeOf("Old pie", unsure("then 1 cup milk"));
  world.recipes = [
    recipeOf("Soup", unsure("then salt")),
    recipeOf("New stew", unsure("then 2 cups chicken broth")),
  ];
  // The list has no archived recipe, so it is asked for by itself.
  world.routes["GET /recipe-summaries/old-pie"] = () => old;
  world.meals = [
    mealOf("Feast", [{ recipe_id: "new-stew" }, { recipe_id: "old-pie" }]),
  ];
  world.plans.push(
    planOf({ title: "Feast", recipe_id: null, meal_id: "feast" }),
  );
  await pass(4);
  await press(WEEK);
  expect(asked(ADD)).toHaveLength(1);
  expect(
    screen.getAllByText(
      "Nothing to add. Not on the list: then salt; then 2 cups chicken broth; then 1 cup milk",
    ),
  ).not.toEqual([]);
});

test("nothing is added while nobody can say what is left out", async () => {
  const { world, asked } = kitchen({ plans: [planOf()] });
  await open();
  world.recipes = [];
  await press(WEEK);
  expect(asked(ADD)).toEqual([]);
  expect(screen.getByRole("alert")).toHaveTextContent(/^Nothing was added\./);
});

test("Meals is left before the dishes are read", async () => {
  const { hold, asked } = kitchen({ plans: [planOf()] });
  await open();
  const go = hold("GET /recipe-summaries");
  await press(WEEK);
  await follow("Soup");
  await go();
  expect(asked(ADD)).toEqual([]);
  expect(
    screen.getAllByText(/^Nothing was added to the shopping list, because/),
  ).not.toEqual([]);
});

test("what nobody can work out stays left out without new offers", async () => {
  const plans = [
    planOf(),
    planOf({ title: "Odd", recipe_id: "odd", planned_on: on(24) }),
  ];
  const { world, hold, asked } = kitchen({
    ...{ plans, recipes: [recipeOf("Soup"), recipeOf("Odd")] },
    lacks: [
      lacksOf(plans[0]),
      lacksOf(plans[1], { status: "not_worked_out", reason: "No steps" }),
    ],
  });
  const added = () =>
    (asked(ADD).slice(-1)[0].body.recipes as Array<{ recipe_id: string }>).map(
      ({ recipe_id }) => recipe_id,
    );
  await open();
  world.routes["GET /shopping-offers"] = () => refuse(500, "Down");
  await visibility("hidden");
  await visibility("visible");
  expect(day("Today")).not.toHaveTextContent("You have everything");
  expect(screen.getByText(/^Left out/)).toHaveTextContent(/: Odd$/);
  await press(WEEK);
  expect(added()).toEqual(["soup"]);
  // Someone moves it, and the new offers are on their way.
  world.routes = {};
  hold("GET /shopping-offers");
  world.plans = [plans[0], { ...plans[1], version: 2, slot: "lunch" }];
  await pass(4);
  expect(day("Thursday")).toHaveTextContent("lunch");
  await press(WEEK);
  expect(added()).toEqual(["soup"]);
});
