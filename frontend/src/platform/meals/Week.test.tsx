import { fireEvent, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { refuse } from "../fakeServer";
import {
  address,
  choose,
  connection,
  cutOff,
  day,
  follow,
  ideaOf,
  kitchen,
  lacksOf,
  mealOf,
  missing,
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

const IDEAS = ["Curry", "Pasta", "Tacos"].map((title) => ideaOf(title));
const POST = "POST /planned-meals";
const titles = (name: string) =>
  within(day(name))
    .queryAllByRole("link")
    .map((link) => link.textContent);

test("every plan of a day in order", async () => {
  const soup = planOf({ title: "Soup", scale: "2" });
  const { put } = kitchen({
    plans: [soup],
    recipes: [recipeOf("Soup", { total_minutes: 15 }), recipeOf("Curry")],
    lacks: [lacksOf(soup, missing("Egg"))],
  });
  put(planOf({ title: "Curry", recipe_id: "curry", slot: "lunch" }));
  put(planOf({ title: "Curry", recipe_id: "curry" }));
  await open();
  expect(titles("Today")).toEqual(["Curry", "Soup × 2", "Curry"]);
  expect(day("Today")).toHaveTextContent(/LunchCurry/i);
  expect(day("Today")).toHaveTextContent("15 min. Missing egg");
  expect(screen.getAllByRole("heading", { level: 3 })).toHaveLength(7);
  expect(screen.getAllByRole("link", { name: "Curry" })[0]).toHaveAttribute(
    "href",
    "/recipes/curry",
  );
});

test("dishes show before the stock is checked", async () => {
  const soup = planOf({ title: "Soup" });
  const { hold, asked } = kitchen({
    plans: [soup],
    recipes: [recipeOf("Soup", { total_minutes: 15, servings: 6 })],
  });
  // What each recipe and plan lacks does not come.
  hold("GET /recipe-summaries");
  hold("GET /shopping-offers");
  await open();
  expect(day("Today")).toHaveTextContent("15 min");
  expect(day("Today").querySelector("svg")).not.toBeNull();
  expect(asked("GET /recipe-cards")).toHaveLength(1);
  await press("Add to Thursday");
  const sheet = screen.getByRole("dialog", { name: /^Add/ });
  await press(/^Soup/, sheet);
  expect(within(sheet).getByLabelText("Servings")).toHaveValue("6");
});

test("two quick picks give two dishes", async () => {
  const { world, hold, asked } = kitchen({ ideas: IDEAS });
  await open();
  const go = hold(POST);
  await press("Pick for me, Thursday");
  await press("Pick for me, Friday");
  // A second press on the same day has nothing to press.
  expect(
    screen.queryByRole("button", { name: "Pick for me, Thursday" }),
  ).toBeNull();
  await go();
  expect(
    world.plans.map(({ title, planned_on }) => [title, planned_on]),
  ).toEqual([
    ["Curry", on(24)],
    ["Pasta", on(25)],
  ]);
  expect(asked(POST)).toHaveLength(2);
  expect(titles("Thursday")).toEqual(["Curry"]);
  await press("Undo", screen.getByRole("dialog", { name: /Pasta/ }));
  expect(world.plans.map(({ title }) => title)).toEqual(["Curry"]);
  expect(
    screen.getByRole("button", { name: "Pick for me, Friday" }),
  ).toBeVisible();
});

test("a lost pick repeats its dish", async () => {
  const { world, loseReply, asked } = kitchen({ ideas: IDEAS });
  world.routes["GET /planned-meals"] = () => ({ planned_meals: [] });
  await open();
  loseReply(POST);
  await press("Pick for me, Thursday");
  expect(day("Thursday")).toHaveTextContent("Curry: not saved yet");
  await press("Pick for me, Friday");
  await press("Try again");
  const [first, , again] = asked(POST);
  expect(again.body).toEqual(first.body);
  expect(world.plans.map(({ title }) => title)).toEqual(["Curry", "Pasta"]);
  expect(day("Thursday")).not.toHaveTextContent("not saved");
});

test("no idea left", async () => {
  const { writes } = kitchen({ ideas: [] });
  await open();
  await press("Pick for me, Thursday");
  expect(day("Thursday")).toHaveTextContent("No idea is left for Thursday.");
  expect(writes()).toEqual([]);
});

test("a day that is over takes nothing new", async () => {
  kitchen({ ideas: IDEAS });
  await open("/meals?from=2026-12-20");
  expect(within(day("Tuesday, December 22")).queryByRole("button")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Pick for me, today" }),
  ).toBeEnabled();
});

test("a lunch leaves the dinner open", async () => {
  kitchen({ plans: [planOf({ slot: "lunch" })] });
  await open();
  expect(
    screen.getByRole("button", { name: "Pick for me, today" }),
  ).toBeVisible();
});

test("Undo leaves what someone changed", async () => {
  const { world } = kitchen({ ideas: IDEAS });
  await open();
  await press("Pick for me, Thursday");
  world.plans = [{ ...world.plans[0], version: 2, scale: "3" }];
  await press("Undo");
  expect(world.plans).toHaveLength(1);
  expect(
    screen.getAllByText(
      "Curry stays on Thursday, because someone changed it or began to cook it since",
    ),
  ).not.toEqual([]);
  await pass(3);
  expect(titles("Thursday")).toEqual(["Curry × 3"]);
});

test("Undo of one that is gone counts as undone", async () => {
  const { world } = kitchen({ ideas: IDEAS });
  await open();
  await press("Pick for me, Thursday");
  world.plans = [];
  await press("Undo");
  expect(screen.getAllByText("Took Curry off Thursday again")).not.toEqual([]);
  expect(titles("Thursday")).toEqual([]);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("without an answer", async () => {
  const { world, loseReply, loseRequest, asked } = kitchen({
    plans: [planOf({ planned_on: on(24) })],
  });
  const view = await open();
  loseReply("DELETE");
  await choose(/^More for Soup/, "Remove");
  expect(day("Thursday")).toHaveTextContent("Remove Soup: not saved yet");
  await connection(false);
  await connection(true);
  const [first, second] = asked("DELETE");
  expect(second.body).toEqual(first.body);
  expect(titles("Thursday")).toEqual([]);
  await press("Undo");
  expect(world.plans).toHaveLength(1);

  // After a reload too.
  loseRequest("DELETE");
  await choose(/^More for Soup/, "Remove");
  view.unmount();
  await open();
  expect(world.plans).toEqual([]);
  expect(titles("Thursday")).toEqual([]);
});

test("each lost reply has one effect", async () => {
  const { world, loseReply } = kitchen({ ideas: IDEAS });
  await open();
  loseReply(POST);
  await press("Pick for me, Thursday");
  await visibility("hidden");
  await visibility("visible");
  expect(world.plans).toHaveLength(1);
  loseReply("DELETE");
  await press("Undo");
  await pass(4);
  expect(world.plans).toEqual([]);
  expect(titles("Thursday")).toEqual([]);
  expect(day("Thursday")).not.toHaveTextContent("not saved");
});

test("each part loads apart", async () => {
  const down = () => refuse(500, "Down");
  const { world } = kitchen({
    plans: [planOf()],
    ideas: IDEAS,
    routes: { "GET /shopping-offers": down, "GET /dinner-ideas": down },
  });
  await open();
  expect(titles("Today")).toEqual(["Soup"]);
  expect(day("Today")).not.toHaveTextContent("Missing");
  expect(
    screen.getByText("The ideas for tonight could not load."),
  ).toBeVisible();

  world.routes = { "GET /planned-meals": down };
  await press("Try again");
  expect(screen.getByRole("heading", { name: "Curry" })).toBeVisible();
  // What was there stays.
  await pass(4);
  expect(titles("Today")).toEqual(["Soup"]);
  expect(screen.getByText(/may not be the latest plan/)).toBeVisible();
});

test("the week fails and is read again", async () => {
  const { world } = kitchen({
    plans: [planOf()],
    routes: { "GET /planned-meals": () => refuse(500, "Down") },
  });
  await open();
  expect(screen.getByText("These days could not load.")).toBeVisible();
  world.routes = {};
  await press("Try again");
  expect(titles("Today")).toEqual(["Soup"]);
});

test("polls read no offers", async () => {
  const { world, asked } = kitchen({ plans: [planOf()], ideas: IDEAS });
  await open();
  await pass(10);
  expect(asked("GET /planned-meals?").length).toBeGreaterThan(3);
  expect(asked("GET /shopping-offers")).toHaveLength(1);
  expect(asked("GET /dinner-ideas")).toHaveLength(1);
  // Someone else plans something.
  world.plans = [...world.plans, planOf({ planned_on: on(24) })];
  await pass(4);
  expect(titles("Thursday")).toEqual(["Soup"]);
  expect(asked("GET /shopping-offers")).toHaveLength(2);
  await visibility("hidden");
  const before = asked("GET /planned-meals?").length;
  await pass(10);
  expect(asked("GET /planned-meals?")).toHaveLength(before);
  await visibility("visible");
  expect(asked("GET /planned-meals?")).toHaveLength(before + 1);
});

test("looking saves nothing", async () => {
  const { writes } = kitchen({ plans: [planOf()], ideas: IDEAS });
  await open();
  await press("Next idea");
  await press("Add to Thursday");
  await press(/^Curry/, screen.getByRole("dialog"));
  await press("Cancel");
  await follow("Next week");
  expect(address()).toBe("/meals?from=2026-12-30");
  expect(writes()).toEqual([]);
});

test("late replies", async () => {
  const { hold } = kitchen({
    plans: [planOf(), planOf({ title: "Later", planned_on: "2027-01-10" })],
  });
  await open();
  const go = hold("GET /planned-meals?start_on=2027-01-06");
  await follow("Next week");
  await follow("Next week");
  // Not known yet, and nothing of another week.
  expect(screen.getByText("Loading these days…")).toBeVisible();
  await follow("This week");
  await go();
  expect(titles("Today")).toEqual(["Soup"]);
  expect(screen.queryByText("Later")).toBeNull();
});

test("nothing reads as done before the reply", async () => {
  const { hold } = kitchen({ plans: [planOf({ planned_on: on(24) })] });
  await open();
  const go = hold("DELETE");
  await choose(/^More for Soup/, "Remove");
  expect(titles("Thursday")).toEqual(["Soup"]);
  expect(day("Thursday")).toHaveTextContent("Remove Soup: saving");
  expect(
    screen.getByRole("button", { name: /^More for Soup/ }),
  ).toHaveAttribute("aria-disabled", "true");
  await go();
  expect(titles("Thursday")).toEqual([]);
  expect(screen.getAllByText("Removed Soup from Thursday")).not.toEqual([]);
});

test("states in words", async () => {
  kitchen({
    plans: [
      planOf({ title: "A", status: "cooking", cook_session_id: "c9" }),
      planOf({ title: "B", status: "cooked", cook_session_id: "c8" }),
      planOf({ title: "C", archived: true, recipe_id: "gone" }),
      planOf({ title: "D", kind: "leftovers", scale: null, portions: 2 }),
    ],
  });
  await open();
  expect(
    within(day("Today"))
      .getAllByRole("listitem")
      .map((row) => row.textContent),
  ).toEqual([
    expect.stringContaining("Cooking now"),
    expect.stringContaining("Cooked"),
    expect.stringContaining("Archived"),
    expect.stringContaining("Leftovers, 2 portions"),
  ]);
  expect(
    screen.getByRole("link", { name: "Go on cooking A, Wednesday dinner" }),
  ).toHaveAttribute("href", "/cooking/c9");
  expect(screen.queryByRole("button", { name: /^Cook D/ })).toBeNull();
});

test("why a press is not possible", async () => {
  const { writes } = kitchen({ plans: [planOf()], ideas: IDEAS });
  await open();
  await connection(false);
  for (const name of [
    "Pick for me, Thursday",
    "Add to Thursday",
    "Cook Soup, Wednesday dinner",
  ]) {
    const control = screen.getByRole("button", { name });
    expect(control).toHaveAttribute("aria-disabled", "true");
    expect(control).toHaveAccessibleDescription(
      "You are offline, so this waits for a connection.",
    );
    await press(name);
  }
  expect(writes()).toEqual([]);
});

test("midnight with an open sheet", async () => {
  // A whole evening would be thousands of polls.
  vi.setSystemTime(new Date(2026, 11, 23, 23, 59));
  const { asked } = kitchen({ ideas: IDEAS });
  await open();
  await press("Add to Thursday");
  await press(/^Curry/, screen.getByRole("dialog"));
  await pass(90);
  const heading = (day: string) => document.getElementById("day-" + day);
  expect(heading(TODAY)).toBeNull();
  expect(heading(on(24))).toHaveTextContent("Today");
  expect(heading(on(30))).toHaveTextContent("Wed");
  expect(asked("GET /dinner-ideas")[1].path).toContain(on(24));
  // Its day and dish stay.
  expect(screen.getByLabelText("Day")).toHaveValue(on(24));
  expect(screen.getByRole("dialog")).toHaveTextContent("Curry");
});

test("nothing about food that was worked out for another amount", async () => {
  const soup = planOf();
  const { world, hold } = kitchen({
    ...{ plans: [soup], lacks: [lacksOf(soup)] },
  });
  await open();
  expect(day("Today")).toHaveTextContent("You have everything");
  world.routes["GET /shopping-offers"] = () => refuse(500, "Down");
  await choose(/^More for Soup/, "Change day, meal or amount");
  const sheet = screen.getByRole("dialog", { name: /^Change/ });
  fireEvent.change(within(sheet).getByRole("textbox"), {
    target: { value: "4" },
  });
  await press("Save", sheet);
  expect(day("Today")).toHaveTextContent("Soup × 4");
  expect(day("Today")).not.toHaveTextContent("You have everything");
  world.routes = {};
  await visibility("hidden");
  await visibility("visible");
  expect(day("Today")).toHaveTextContent("You have everything");
  // Someone doubles it, and the new offers are on their way.
  const go = hold("GET /shopping-offers");
  world.plans = [{ ...world.plans[0], version: 9, scale: "8" }];
  await pass(4);
  expect(day("Today")).toHaveTextContent("Soup × 8");
  expect(day("Today")).not.toHaveTextContent("You have everything");
  await go();
  expect(day("Today")).toHaveTextContent("You have everything");
});

test("no answer for a day that is not on screen", async () => {
  const { world, loseReply, loseRequest } = kitchen();
  await open();
  await press("Add to today");
  const sheet = screen.getByRole("dialog", { name: /^Add/ });
  await press("Curry", sheet);
  fireEvent.change(within(sheet).getByLabelText("Day"), {
    target: { value: "2027-02-10" },
  });
  loseReply(POST);
  await press("Plan it", sheet);
  expect(screen.queryByRole("dialog", { name: /^Add/ })).toBeNull();
  const words = "Curry: not saved yet. It is sent again by itself.";
  expect(screen.getAllByText(words)).not.toEqual([]);
  await visibility("hidden");
  await visibility("visible");
  expect(world.plans).toHaveLength(1);

  // Undo after Meals was left.
  await press("Add to today");
  await press("Curry", screen.getByRole("dialog", { name: /^Add/ }));
  await press("Plan it", screen.getByRole("dialog", { name: /^Add/ }));
  await follow("Saved meals");
  loseRequest("DELETE");
  await press("Undo", screen.getByRole("dialog", { name: /Curry today/ }));
  expect(
    screen.getAllByText(
      "Undo for Curry: not saved yet. It is sent again by itself.",
    ),
  ).not.toEqual([]);
});

test("a dish of the week that could not load is read again", async () => {
  const feast = { title: "Feast", recipe_id: null, meal_id: "feast" };
  const brunch = { title: "Brunch", recipe_id: null, meal_id: "brunch" };
  const { world } = kitchen({
    plans: [planOf(feast), planOf(brunch)],
    meals: [mealOf("Feast", [{}, {}]), mealOf("Brunch", [{}, {}, {}])],
    routes: { "GET /meals/feast": () => refuse(500, "Down") },
  });
  await open();
  expect(day("Today")).not.toHaveTextContent("2 dishes");
  // It hides nothing of the other one.
  expect(day("Today")).toHaveTextContent("3 dishes");
  expect(screen.getByText(/^Some dishes could not load/)).toBeVisible();
  world.routes = {};
  await press("Try again");
  expect(day("Today")).toHaveTextContent("2 dishes");
  expect(screen.queryByText(/^Some dishes could not load/)).toBeNull();
});

test("a dish that nobody could read is read again with the connection", async () => {
  const feast = { title: "Feast", recipe_id: null, meal_id: "feast" };
  const brunch = { title: "Brunch", recipe_id: null, meal_id: "brunch" };
  const { world, asked } = kitchen({
    plans: [planOf(feast), planOf(brunch)],
    meals: [mealOf("Feast", [{}, {}]), mealOf("Brunch", [{}, {}, {}])],
    routes: { "GET /meals/feast": unreachable },
  });
  await open();
  expect(day("Today")).toHaveTextContent("3 dishes");
  expect(cutOff()).toBeVisible();
  world.routes = {};
  const before = asked("GET /meals/feast").length;
  await press("Retry connection");
  expect(asked("GET /meals/feast")).toHaveLength(before + 1);
  expect(day("Today")).toHaveTextContent("2 dishes");
  expect(cutOff()).toBeNull();
  // What was read stays, and what was deleted meanwhile leaves.
  world.routes = {
    "GET /meals/feast": unreachable,
    "GET /meals/brunch": () => refuse(404, "Gone"),
  };
  await visibility("hidden");
  await visibility("visible");
  expect(day("Today")).toHaveTextContent("2 dishes");
  expect(day("Today")).not.toHaveTextContent("3 dishes");
  expect(cutOff()).toBeVisible();
});
