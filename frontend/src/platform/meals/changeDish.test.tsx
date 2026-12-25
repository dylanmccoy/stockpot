import { screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { refuse } from "../fakeServer";
import {
  choose,
  day,
  kitchen,
  mealOf,
  open,
  pass,
  planOf,
  press,
} from "./household.fixture";

const titles = () =>
  within(day("Today"))
    .queryAllByRole("link")
    .map((link) => link.textContent);
const sheet = () => screen.getByRole("dialog", { name: /^Another dish/ });
const soup = () => planOf({ slot: "lunch", scale: "2" });
/** Curry instead of the soup, which stands before the pasta. */
async function swap() {
  await choose(/^More for Soup/, "Change dish");
  await press("Curry", sheet());
  await press("Change dish", sheet());
}
const undo = () => press("Undo", screen.getByRole("dialog", { name: /Curry/ }));
function setUp() {
  const pasta = { title: "Pasta", recipe_id: "pasta", slot: "lunch" } as const;
  return kitchen({ plans: [soup(), planOf(pasta)] });
}

test("both and one Undo", async () => {
  const { world, writes } = setUp();
  await open();
  await swap();
  expect(titles()).toEqual(["Curry", "Pasta"]);
  expect(world.plans[0]).toMatchObject({ slot: "lunch", scale: "1" });
  expect(writes().map(({ method }) => method)).toEqual(["POST", "DELETE"]);
  expect(
    screen.getAllByText("Changed Soup to Curry for lunch today"),
  ).not.toEqual([]);
  await undo();
  expect(titles()).toEqual(["Soup × 2", "Pasta"]);
});

test("what cooks cannot be another dish", async () => {
  kitchen({ plans: [planOf({ status: "cooking", cook_session_id: "c1" })] });
  await open();
  await press(/^More for Soup/);
  expect(screen.queryByRole("menuitem", { name: "Change dish" })).toBeNull();
});

test("a refused add removes nothing", async () => {
  const { world, writes } = setUp();
  await open();
  world.routes["POST /planned-meals"] = () =>
    refuse(409, { code: "blocked", message: "This day has 20 planned meals" });
  await swap();
  expect(sheet()).toHaveTextContent("This day has 20 planned meals");
  expect(writes()).toHaveLength(1);
  expect(world.plans).toHaveLength(2);
});

test("only the add arrived", async () => {
  const { loseReply, asked } = setUp();
  const view = await open();
  loseReply("DELETE");
  await swap();
  expect(titles()).toEqual(["Curry", "Soup × 2", "Pasta"]);
  expect(day("Today")).toHaveTextContent("Soup × 2 is not removed yet");
  // Also after a reload, and then only the removal.
  loseReply("DELETE");
  view.unmount();
  await open();
  expect(titles()).toEqual(["Curry", "Pasta"]);
  expect(asked("POST")).toHaveLength(1);
  const keys = asked("DELETE").map(({ body }) => body.operation_id);
  expect(keys).toEqual([keys[0], keys[0], keys[0]]);
});

test("changed meanwhile", async () => {
  const { world, hold } = setUp();
  await open();
  const go = hold("POST /planned-meals");
  await swap();
  world.plans = world.plans.map((plan) =>
    plan.title === "Soup" ? { ...plan, version: 2 } : plan,
  );
  await go();
  expect(titles()).toEqual(["Curry", "Soup × 2", "Pasta"]);
  const says =
    /^Added Curry. Soup × 2 stays for lunch today, because someone changed it/;
  expect(screen.getAllByText(says)).not.toEqual([]);
  await undo();
  expect(titles()).toEqual(["Soup × 2", "Pasta"]);
});

test("Undo leaves a new dish that someone changed", async () => {
  const { world, writes } = setUp();
  await open();
  await swap();
  world.plans = world.plans.map((plan) =>
    plan.title === "Curry" ? { ...plan, version: 2 } : plan,
  );
  const before = writes().length;
  await undo();
  expect(titles()).toEqual(["Curry", "Pasta"]);
  expect(screen.getAllByText(/^Curry stays for lunch today/)).not.toEqual([]);
  expect(writes()).toHaveLength(before + 1);
});

test("half an Undo", async () => {
  const { world, loseReply, hold } = setUp();
  await open();
  await swap();
  loseReply("POST /planned-meals");
  const go = hold("GET /planned-meals?");
  await undo();
  expect(day("Today")).toHaveTextContent("Soup × 2 is not back yet");
  await press("Try again");
  await go();
  await pass(4);
  expect(titles()).toEqual(["Soup × 2", "Pasta"]);
  expect(world.plans).toHaveLength(2);
});

test("another dish that was deleted meanwhile", async () => {
  const { world, writes } = setUp();
  await open();
  world.recipes = world.recipes.filter(({ id }) => id !== "curry");
  await swap();
  expect(sheet()).toHaveTextContent("Curry is no longer there.");
  expect(within(sheet()).queryByRole("button", { name: "Curry" })).toBeNull();
  // It still changes the soup, in its place.
  await press("Tacos", sheet());
  await press("Change dish", sheet());
  expect(titles()).toEqual(["Tacos", "Pasta"]);
  expect(writes().map(({ method }) => method)).toEqual([
    ...["POST", "POST", "DELETE"],
  ]);
});

test("the new dish or the old one was removed before its answer came", async () => {
  const { world, loseReply } = setUp();
  const lose = async (press: () => Promise<void>, title: string) => {
    loseReply("POST /planned-meals");
    await press();
    world.plans = world.plans.filter((plan) => plan.title !== title);
    world.routes["POST /planned-meals"] = () => refuse(410, "It was removed");
    await pressAgain();
    world.routes = {};
  };
  const pressAgain = () => press("Try again");
  await open();
  await lose(swap, "Curry");
  await press("Open it again");
  expect(sheet()).toHaveTextContent("Curry was removed meanwhile.");
  await press("Change dish", sheet());
  expect(titles()).toEqual(["Curry", "Pasta"]);
  await lose(undo, "Soup");
  expect(day("Today")).toHaveTextContent("Soup × 2 was removed meanwhile.");
});

test("a saved meal with an archived dish comes back", async () => {
  const feast = { title: "Feast", recipe_id: null, meal_id: "feast" };
  const { world } = kitchen({
    plans: [planOf({ ...feast, slot: "lunch", archived: true })],
    meals: [mealOf("Feast", [{ recipe_id: "bread" }])],
  });
  await open();
  await choose(/^More for Feast/, "Remove");
  expect(screen.queryByRole("dialog", { name: /^Remove Feast/ })).toBeNull();
  expect(titles()).toEqual([]);
  await press("Undo");
  expect(titles()).toEqual(["Feast"]);
  await choose(/^More for Feast/, "Change dish");
  await press("Curry", sheet());
  await press("Change dish", sheet());
  await undo();
  expect(titles()).toEqual(["Feast"]);
  expect(world.plans).toMatchObject([{ meal_id: "feast", slot: "lunch" }]);
});

test("an archived dish has no Undo, because it cannot come back", async () => {
  const { world } = kitchen({ plans: [{ ...soup(), archived: true }] });
  await open();
  await swap();
  expect(titles()).toEqual(["Curry"]);
  expect(
    screen.getAllByText("Changed Soup to Curry for lunch today"),
  ).not.toEqual([]);
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(world.plans).toHaveLength(1);
});
