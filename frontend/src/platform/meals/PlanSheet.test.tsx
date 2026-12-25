import { fireEvent, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { refuse } from "../fakeServer";
import {
  choose,
  cutOff,
  day,
  kitchen,
  mealOf,
  on,
  open,
  pass,
  planOf,
  press,
  recipeOf,
  TODAY,
  unreachable,
  visibility,
} from "./household.fixture";

const RECIPES = [
  recipeOf("Curry", { servings: 4 }),
  recipeOf("Salt", { servings: null }),
];
const sheet = () => screen.getByRole("dialog", { name: /^(Add|Change) / });
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(within(sheet()).getByLabelText(label), {
    target: { value },
  });
const pick = (name: string | RegExp) => press(name, sheet());
const dishes = () =>
  within(within(sheet()).getByRole("list", { name: "Dishes" }))
    .getAllByRole("button")
    .map((dish) => dish.textContent);

test("a recipe, a meal and leftovers", async () => {
  const { writes } = kitchen({
    recipes: RECIPES,
    meals: [mealOf("Sunday lunch", [{}, {}])],
    plans: [
      planOf({ id: "old", title: "Old soup", planned_on: on(17), scale: "2" }),
      planOf({ id: "tacos", title: "Tacos", recipe_id: "tacos" }),
      planOf({ title: "Too old", planned_on: on(16) }),
      planOf({ title: "Rest", kind: "leftovers", scale: null, portions: 1 }),
    ],
  });
  await open();
  await press("Add to today");
  expect(screen.getByRole("button", { name: "Dinner" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(dishes()).toEqual(["Curry", "Salt"]);
  await pick("Saved meal");
  expect(dishes()).toEqual(["Sunday lunchSaved meal, 2 dishes"]);
  await pick(/^Sunday lunch/);
  type("How many times the recipe", "3/2");
  await pick("Lunch");
  await pick("Plan it");
  expect(writes()[0].body).toEqual({
    ...{ operation_id: expect.any(String), planned_on: TODAY, slot: "lunch" },
    ...{ kind: "cook", recipe_id: null, meal_id: "sunday-lunch", scale: "3/2" },
  });
  expect(day("Today")).toHaveTextContent("Sunday lunch × 1½");
  expect(day("Today")).toHaveTextContent("2 dishes");

  await press("Add to today");
  await pick("Leftovers");
  expect(dishes()).toEqual([
    ...["TacosPlanned today", "Sunday lunchPlanned for lunch today"],
    ...["Old soupPlanned on Thursday, December 17"],
    ...["Sunday lunchSaved meal, 2 dishes", "Curry", "Salt"],
  ]);
  await pick(/^Old soup/);
  await pick("Plan it");
  expect(writes()[1].body).toEqual({
    ...{ operation_id: expect.any(String), planned_on: TODAY, slot: "dinner" },
    ...{ kind: "leftovers", recipe_id: "soup", meal_id: null, portions: 2 },
    leftover_of_id: "old",
  });
  // Nothing of what is left over is to cook.
  expect(screen.queryByRole("button", { name: /^Cook Old soup/ })).toBeNull();
});

test("servings as a scale", async () => {
  const { writes } = kitchen({ recipes: RECIPES });
  await open();
  await press("Add to Thursday");
  await pick("Curry");
  expect(within(sheet()).getByLabelText("Servings")).toHaveValue("4");
  type("Servings", "6");
  await pick("Plan it");
  expect(writes()[0].body).toMatchObject({ scale: "3/2", recipe_id: "curry" });
  expect(screen.queryByRole("dialog", { name: /^Add/ })).toBeNull();

  await press("Add to Friday");
  await pick("Salt");
  type("How many times the recipe", "1/2");
  await pick("Plan it");
  expect(writes()[1].body).toMatchObject({ scale: "1/2" });
});

test("amounts that cannot be saved", async () => {
  const { writes } = kitchen({ recipes: RECIPES });
  await open();
  await press("Add to Thursday");
  await pick("Plan it");
  expect(sheet()).toHaveTextContent("Pick what to plan first.");
  await pick("Curry");
  for (const [typed, says] of [
    ["0", "Type more than 0."],
    ["1001", "Type at most 1000."],
    ["abc", "Type a number, such as 2 or 1/2."],
  ]) {
    type("Servings", typed);
    await pick("Plan it");
    expect(sheet()).toHaveTextContent(says);
  }
  await pick("Pick another");
  await pick("Leftovers");
  await pick("Curry");
  expect(within(sheet()).getByLabelText("Portions")).toHaveValue("2");
  for (const typed of ["1/2", "0", "1001"]) {
    type("Portions", typed);
    await pick("Plan it");
  }
  type("Portions", "3");
  type("Day", "");
  await pick("Plan it");
  expect(sheet()).toHaveTextContent("Pick a day.");
  expect(writes()).toEqual([]);
});

test("each refusal keeps the choice", async () => {
  const { world, writes } = kitchen({ recipes: RECIPES });
  await open();
  await press("Add to Thursday");
  await pick("Curry");
  type("Servings", "6");
  const refused = (status: number, code: string, message: string) => {
    world.routes["POST /planned-meals"] = () =>
      refuse(status, { code, message });
  };
  refused(409, "blocked", "This day has 20 planned meals");
  await pick("Plan it");
  expect(sheet()).toHaveTextContent("This day has 20 planned meals");
  type("Day", on(25));
  refused(409, "recipe_archived", "Unarchive this recipe first");
  await pick("Plan it");
  expect(sheet()).toHaveTextContent("Unarchive this recipe first");
  expect(
    screen.getByRole("link", { name: "Open Curry to unarchive it" }),
  ).toHaveAttribute("href", "/recipes/curry");
  refused(404, "not_found", "Not found");
  await pick("Plan it");
  // The dish was deleted, so only another one can be planned, on the same day.
  expect(sheet()).toHaveTextContent(
    "Curry × 1½ is no longer there.Pick another dish.",
  );
  expect(sheet()).not.toHaveTextContent("plan it anew");
  world.routes = {};
  await pick("Salt");
  await pick("Plan it");
  expect(world.plans[0]).toMatchObject({
    ...{ title: "Salt", planned_on: on(25), scale: "1" },
  });
  const keys = writes().map(({ body }) => body.operation_id);
  expect(new Set(keys).size).toBe(4);
});

test("a plan that someone changed or removed meanwhile", async () => {
  const curry = planOf({ title: "Curry", recipe_id: "curry" });
  const { world, writes } = kitchen({ recipes: RECIPES, plans: [curry] });
  await open();
  await choose(/^More for Curry/, "Change day, meal or amount");
  type("Servings", "6");
  world.plans = [{ ...curry, version: 2, slot: "lunch", scale: "2" }];
  await pick("Save");
  expect(sheet()).toHaveTextContent("Curry was changed meanwhile.");
  expect(sheet()).toHaveTextContent("Curry × 2, lunch today");
  expect(within(sheet()).getByLabelText("Servings")).toHaveValue("6");
  expect(
    within(sheet()).getByRole("button", { name: "Lunch" }),
  ).toHaveAttribute("aria-pressed", "true");
  // The lunch of the other one stays.
  await pick("Save");
  expect(writes()[1].body).toEqual({
    ...{ operation_id: expect.any(String), version: 2, scale: "3/2" },
  });

  await pass(1);
  await choose(/^More for Curry/, "Change day, meal or amount");
  type("Servings", "8");
  world.plans = [];
  await pick("Save");
  expect(sheet()).toHaveTextContent(/Curry × 1½ was removed meanwhile/);
  await pick("Plan it");
  expect(world.plans).toMatchObject([
    { title: "Curry", planned_on: TODAY, slot: "lunch", scale: "2" },
  ]);
});

test("nothing in the sheet changes while it saves", async () => {
  const { world, hold } = kitchen({ recipes: [recipeOf("Curry")] });
  await open();
  await press("Add to today");
  await press("Curry", sheet());
  const go = hold("POST /planned-meals");
  await press("Plan it", sheet());
  expect(screen.getByLabelText("Day")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Pick another" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Saving…" })).toHaveFocus();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
  await go();
  expect(screen.queryByRole("dialog", { name: /^Add/ })).toBeNull();
  expect(world.plans).toHaveLength(1);
});

test("a plan and its meal that are both gone", async () => {
  const feast = planOf({ title: "Feast", recipe_id: null, meal_id: "feast" });
  const { world, writes } = kitchen({
    ...{ recipes: RECIPES, plans: [feast], meals: [mealOf("Feast", [{}])] },
  });
  await open();
  await choose(/^More for Feast/, "Change day, meal or amount");
  type("How many times the recipe", "2");
  world.plans = [];
  world.meals = [];
  await pick("Save");
  expect(sheet()).toHaveTextContent("You can plan it anew");
  await pick("Plan it");
  expect(sheet()).toHaveTextContent("Feast × 2 is no longer there.");
  await pick("Recipe");
  await pick("Curry");
  await pick("Plan it");
  expect(writes().map(({ method }) => method)).toEqual([
    ...["PATCH", "POST", "POST"],
  ]);
  expect(world.plans).toMatchObject([{ title: "Curry", planned_on: TODAY }]);
});

test("leftovers say when earlier plans could not load", async () => {
  const { world } = kitchen({
    plans: [planOf({ title: "Old soup", planned_on: on(17) })],
  });
  await open();
  await press("Add to today");
  world.routes["GET /planned-meals"] = () => refuse(500, "Down");
  await pick("Leftovers");
  expect(sheet()).toHaveTextContent("What was planned before could not load.");
  // Any other dish can still be left over.
  expect(dishes()).toContain("Curry");
  world.routes = {};
  await pick("Try again");
  expect(dishes()[0]).toMatch(/^Old soup/);
  // What was read for one day says nothing about another.
  world.routes["GET /planned-meals"] = () => refuse(500, "Down");
  type("Day", on(25));
  await pass(1);
  expect(sheet()).toHaveTextContent("What was planned before could not load.");
  expect(dishes().join()).not.toContain("Old soup");
});

test("opening the sheet says nothing about the connection", async () => {
  const { world } = kitchen({ recipes: RECIPES });
  await open();
  for (const path of ["dinner-ideas", "recipe-summaries", "shopping-offers"])
    world.routes["GET /" + path] = unreachable;
  await visibility("hidden");
  await visibility("visible");
  expect(cutOff()).toBeVisible();
  world.routes["GET /meals"] = () => new Promise(() => {});
  await press("Add to today");
  expect(cutOff()).not.toBeNull();
});

test("a dish that was added and removed before its answer came", async () => {
  const { world, loseReply } = kitchen({ recipes: RECIPES });
  await open();
  await press("Add to today");
  await pick("Curry");
  loseReply("POST /planned-meals");
  await pick("Plan it");
  // Sam removes it. The server has erased its reply with it.
  world.plans = [];
  world.routes["POST /planned-meals"] = () => refuse(410, "It was removed");
  await press("Try again");
  expect(day("Today")).toHaveTextContent("Curry was removed meanwhile.");
  await press("Open it again");
  expect(sheet()).toHaveTextContent("You can plan it anew");
  world.routes = {};
  await pick("Plan it");
  expect(world.plans).toMatchObject([{ title: "Curry" }]);
});

test("a plan that is gone stays gone after another refusal", async () => {
  const { world, writes } = kitchen({ plans: [planOf()] });
  await open();
  await choose(/^More for Soup/, "Change day, meal or amount");
  await pick("Lunch");
  world.plans = [];
  await pick("Save");
  world.routes["POST /planned-meals"] = () => refuse(409, "Full");
  await pick("Plan it");
  world.routes = {};
  type("Day", on(25));
  await pick("Plan it");
  expect(writes().map(({ method }) => method)).toEqual([
    ...["PATCH", "POST", "POST"],
  ]);
  expect(world.plans).toMatchObject([{ planned_on: on(25), slot: "lunch" }]);
});

/** A plan of twice Soup for 4, in a sheet that opened before the recipes were read. */
async function early() {
  const { hold, writes } = kitchen({
    plans: [planOf({ recipe_id: "soup", scale: "2" })],
    recipes: [recipeOf("Soup", { servings: 4 })],
  });
  const go = hold("GET /recipe-summaries");
  await open();
  await choose(/^More for Soup/, "Change day, meal or amount");
  expect(screen.getByLabelText(TIMES)).toHaveValue("2");
  return { go, writes };
}
const TIMES = "How many times the recipe";

test("a sheet opened before the recipes are read counts servings after it", async () => {
  const { go, writes } = await early();
  await go();
  expect(screen.getByLabelText("Servings")).toHaveValue("8");
  type("Servings", "6");
  await pick("Save");
  expect(writes()[0].body.scale).toBe("3/2");
});

test("an amount typed before the recipes are read keeps what it counts", async () => {
  const { go, writes } = await early();
  type(TIMES, "3");
  await go();
  expect(screen.getByLabelText(TIMES)).toHaveValue("3");
  await pick("Save");
  expect(writes()[0].body.scale).toBe("3");
});

/** Soup for 4 is for 6 now, and this page reads it again. */
async function forSix(world: ReturnType<typeof kitchen>["world"]) {
  world.recipes = [recipeOf("Soup", { servings: 6 })];
  await visibility("hidden");
  await visibility("visible");
}

test("the sheet of a plan follows a recipe whose servings change", async () => {
  const { world, writes } = kitchen({
    plans: [planOf({ recipe_id: "soup", scale: "2" })],
    recipes: [recipeOf("Soup", { servings: 4 })],
  });
  await open();
  await choose(/^More for Soup/, "Change day, meal or amount");
  expect(screen.getByLabelText("Servings")).toHaveValue("8");
  await forSix(world);
  expect(screen.getByLabelText("Servings")).toHaveValue("12");
  type("Servings", "9");
  await pick("Save");
  expect(writes()[0].body.scale).toBe("3/2");
});

test("servings that were typed stay when the recipe changes", async () => {
  const { world, writes } = kitchen({
    recipes: [recipeOf("Soup", { servings: 4 })],
  });
  await open();
  await press("Add to Thursday");
  await pick("Soup");
  type("Servings", "3");
  await forSix(world);
  expect(screen.getByLabelText("Servings")).toHaveValue("3");
  await pick("Plan it");
  expect(writes()[0].body.scale).toBe("1/2");
});
