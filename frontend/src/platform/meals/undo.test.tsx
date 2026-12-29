import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { refuse } from "../fakeServer";
import {
  address,
  choose,
  cookIsFor,
  day,
  follow,
  ideaOf,
  kitchen,
  lacksOf,
  missing,
  on,
  open,
  pass,
  planOf,
  press,
  recipeOf,
  TODAY,
  visibility,
} from "./household.fixture";
import type { Plan } from "./planWords";

const POST = "POST /planned-meals";
const curry = (over: Partial<Plan> = {}) =>
  planOf({
    ...{ title: "Curry", recipe_id: "curry", planned_on: on(24), scale: "2" },
    ...over,
  });
const rows = (name = "Thursday") => within(day(name)).queryAllByRole("link");
const titles = (name?: string) => rows(name).map((link) => link.textContent);
const pick = (name = "Thursday") =>
  screen.queryByRole("button", { name: "Pick for me, " + name });
const message = (words: RegExp) => screen.getByRole("dialog", { name: words });
const undo = (words: RegExp) => press("Undo", message(words));
const more = () => screen.getByRole("button", { name: /^More for Curry/ });
const sheet = () => screen.getByRole("dialog", { name: /^Change/ });
const fill = (label: string | RegExp, value: string) =>
  fireEvent.change(within(sheet()).getByLabelText(label), {
    target: { value },
  });
const save = () => press("Save", sheet());

test("back at once, as saving", async () => {
  const { hold, writes } = kitchen({ plans: [curry()] });
  await open();
  await choose(/^More for Curry/, "Remove");
  expect(pick()).toBeVisible();
  const go = hold(POST);
  await undo(/^Removed Curry/);
  expect(titles()).toEqual(["Curry × 2"]);
  expect(day("Thursday")).toHaveTextContent("Saving…");
  expect(day("Thursday")).not.toHaveTextContent("Undo for");
  expect(pick()).toBeNull();
  expect(screen.queryByText(/is back/)).toBeNull();
  await go();
  expect(day("Thursday")).not.toHaveTextContent("Saving…");
  expect(titles()).toEqual(["Curry × 2"]);
  expect(screen.getAllByText(/^Curry × 2 is back on Thursday/)).not.toEqual([]);
  expect(writes()).toHaveLength(2);
});

test("a lunch comes back before the dinner", async () => {
  const { hold } = kitchen({
    plans: [curry({ slot: "lunch" }), planOf({ planned_on: on(24) })],
  });
  await open();
  await choose(/^More for Curry/, "Remove");
  const go = hold(POST);
  await undo(/^Removed Curry/);
  expect(titles()).toEqual(["Curry × 2", "Soup"]);
  await go();
  expect(titles()).toEqual(["Curry × 2", "Soup"]);
});

test("what each Undo shows while it saves: a pick", async () => {
  const { hold } = kitchen({ ideas: [ideaOf("Curry")] });
  await open();
  await press("Pick for me, Thursday");
  const go = hold("DELETE");
  await undo(/^Planned Curry/);
  expect(titles()).toEqual(["Curry"]);
  expect(day("Thursday")).toHaveTextContent("Taking it off…");
  expect(day("Thursday")).not.toHaveTextContent("Undo for");
  expect(pick()).toBeNull();
  await go();
  expect(titles()).toEqual([]);
  expect(pick()).toBeVisible();
});

test("what each Undo shows while it saves: another day, meal and amount", async () => {
  const { hold } = kitchen({ plans: [curry()] });
  await open();
  await choose(/^More for Curry/, "Change day, meal or amount");
  fill("Day", on(25));
  await press("Lunch", sheet());
  fill(/servings|amount|times/i, "3");
  await save();
  expect(titles()).toEqual([]);
  expect(titles("Friday")).toEqual(["Curry × 3"]);
  const go = hold("PATCH");
  await undo(/Curry/);
  expect(titles("Friday")).toEqual([]);
  expect(titles()).toEqual(["Curry × 2"]);
  expect(day("Thursday")).toHaveTextContent("Saving…");
  expect(day("Thursday")).not.toHaveTextContent(/lunch/i);
  await go();
  expect(titles()).toEqual(["Curry × 2"]);
  expect(titles("Friday")).toEqual([]);
});

test("what each Undo shows while it saves: another place", async () => {
  const { hold } = kitchen({
    plans: [curry(), planOf({ planned_on: on(24) })],
  });
  await open();
  await choose(/^More for Curry/, "One place later");
  expect(titles()).toEqual(["Soup", "Curry × 2"]);
  const go = hold("PATCH");
  await undo(/^Moved Curry/);
  expect(titles()).toEqual(["Curry × 2", "Soup"]);
  await go();
  expect(titles()).toEqual(["Curry × 2", "Soup"]);
});

/** Soup instead of the curry, which stands before the pasta. */
async function swap() {
  await choose(/^More for Curry/, "Change dish");
  const sheet = screen.getByRole("dialog", { name: /^Another dish/ });
  await press("Soup", sheet);
  await press("Change dish", sheet);
}
const pasta = () =>
  planOf({ title: "Pasta", recipe_id: "pasta", planned_on: on(24) });

test("what each Undo shows while it saves: another dish", async () => {
  const { hold } = kitchen({ plans: [curry(), pasta()] });
  await open();
  await swap();
  expect(titles()).toEqual(["Soup", "Pasta"]);
  const takenOff = hold("DELETE");
  const back = hold(POST);
  await undo(/to Soup/);
  expect(titles()).toEqual(["Curry × 2", "Pasta"]);
  await takenOff();
  expect(titles()).toEqual(["Curry × 2", "Pasta"]);
  expect(day("Thursday")).toHaveTextContent("Saving…");
  await back();
  expect(titles()).toEqual(["Curry × 2", "Pasta"]);
  expect(day("Thursday")).not.toHaveTextContent("Saving…");
});

test("nothing acts on a plan that is being saved", async () => {
  const soup = planOf({ planned_on: TODAY });
  const { hold, writes } = kitchen({
    plans: [curry({ planned_on: TODAY, scale: "1" }), soup],
    recipes: [recipeOf("Curry"), recipeOf("Soup")],
  });
  await open();
  await choose(/^More for Curry/, "Remove");
  const go = hold(POST);
  await undo(/^Removed Curry/);
  const before = writes().length;
  for (const name of [
    "Cook Curry, Wednesday dinner",
    "More for Curry, Wednesday dinner",
  ]) {
    const control = screen.getByRole("button", { name });
    expect(control).toHaveAttribute("aria-disabled", "true");
    expect(control).toHaveAccessibleDescription("Saving…");
    await press(name);
  }
  expect(screen.queryByRole("menu")).toBeNull();
  expect(rows("Today")[0]).toHaveAttribute("href", "/recipes/curry");
  // The server has only the soup, so that one is the first of its meal.
  await press(/^More for Soup/);
  expect(screen.queryByRole("menuitem", { name: /^One place/ })).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await pass(0.3);
  expect(writes()).toHaveLength(before);
  await go();
  for (const name of [/^Cook Curry, Wed/, /^More for Curry, Wed/])
    expect(screen.getByRole("button", { name })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
});

test("Cook on the page of its recipe is not for a plan that is being saved", async () => {
  const { world, hold } = kitchen({ plans: [curry({ scale: "1" })] });
  const view = await open();
  await choose(/^More for Curry/, "Remove");
  const go = hold(POST);
  await undo(/^Removed Curry/);
  fireEvent.click(rows()[0]);
  await pass(0.1);
  expect(address()).toBe("/recipes/curry");
  expect(cookIsFor()).toBe("");
  await go();
  view.unmount();
  await open();
  fireEvent.click(rows()[0]);
  await pass(0.1);
  expect(cookIsFor()).toBe(world.plans[0].id);
});

test("the list waits for the only plan of the week", async () => {
  const { hold } = kitchen({ plans: [curry()] });
  await open();
  const shop = () => screen.getByRole("button", { name: /^Add what these/ });
  await choose(/^More for Curry/, "Remove");
  const go = hold(POST);
  await undo(/^Removed Curry/);
  expect(shop()).toHaveAttribute("aria-disabled", "true");
  expect(shop()).toHaveAccessibleDescription(
    "This waits until the week is saved.",
  );
  await go();
  expect(shop()).not.toHaveAttribute("aria-disabled", "true");
});

test("what a plan lacks keeps its room until the plan is taken off", async () => {
  const { world, hold } = kitchen({
    ideas: [ideaOf("Curry")],
    recipes: [recipeOf("Curry", { total_minutes: 15 })],
  });
  await open();
  await press("Pick for me, Thursday");
  world.lacks = [lacksOf(world.plans[0])];
  await visibility("hidden");
  await visibility("visible");
  hold("DELETE");
  await undo(/^Planned Curry/);
  // Nobody sees or hears it.
  expect(day("Thursday")).not.toHaveTextContent("You have everything");
  expect(day("Thursday").querySelector("[data-room]")).toHaveAttribute(
    "data-room",
    "15 min. You have everything",
  );
  expect(screen.getByText("Taking it off…")).toBeVisible();
});

const refused = async (words: RegExp, reason: string) => {
  await undo(words);
  const day24 = day("Thursday");
  expect(within(day24).getByRole("alert")).toHaveTextContent(reason);
  await press("Close", day24);
  expect(day24).not.toHaveTextContent(reason);
};
test("each refusal shows what the server has: a dish that was deleted", async () => {
  const { world } = kitchen({ plans: [curry({ scale: "1" })] });
  await open();
  await choose(/^More for Curry/, "Remove");
  world.recipes = world.recipes.filter(({ id }) => id !== "curry");
  await refused(/^Removed Curry/, "Curry is no longer there.");
  expect(titles()).toEqual([]);
  expect(pick()).toBeVisible();
});

test("each refusal shows what the server has: a pick that someone changed", async () => {
  const { world } = kitchen({ ideas: [ideaOf("Curry")] });
  await open();
  await press("Pick for me, Thursday");
  world.plans = [{ ...world.plans[0], version: 2, scale: "2" }];
  await undo(/^Planned Curry/);
  expect(titles()).toEqual(["Curry"]);
  expect(more()).not.toHaveAttribute("aria-disabled", "true");
  expect(
    screen.getAllByText(/^Curry stays on Thursday, because someone changed/),
  ).not.toEqual([]);
  await pass(4);
  expect(titles()).toEqual(["Curry × 2"]);
});

test("each refusal shows what the server has: a plan that someone moved", async () => {
  const { world } = kitchen({ plans: [curry({ scale: "1" })] });
  await open();
  await choose(/^More for Curry/, "Change day, meal or amount");
  fill("Day", on(25));
  await save();
  world.plans = [{ ...world.plans[0], version: 9, planned_on: on(26) }];
  await refused(/Curry/, "Curry was changed meanwhile.");
  expect(titles()).toEqual([]);
  expect(titles("Friday")).toEqual([]);
  expect(titles("Saturday")).toEqual(["Curry"]);
});

test("each refusal shows what the server has: another dish", async () => {
  const { world } = kitchen({ plans: [curry({ scale: "1" })] });
  await open();
  await swap();
  world.plans = [{ ...world.plans[0], version: 2 }];
  await undo(/to Soup/);
  expect(titles()).toEqual(["Soup"]);
  expect(screen.getAllByText(/^Soup stays on Thursday/)).not.toEqual([]);
});

test("each refusal shows what the server has: half of another dish", async () => {
  const { world } = kitchen({ plans: [curry({ scale: "1" })] });
  await open();
  await swap();
  world.recipes = world.recipes.filter(({ id }) => id !== "curry");
  await refused(/to Soup/, "Curry is no longer there.");
  expect(titles()).toEqual([]);
  expect(pick()).toBeVisible();
});

test("without an answer the row stays", async () => {
  const { world, loseRequest, loseReply, asked } = kitchen({
    plans: [curry({ scale: "1" })],
  });
  const view = await open();
  await choose(/^More for Curry/, "Remove");
  loseReply(POST);
  await undo(/^Removed Curry/);
  expect(titles()).toEqual(["Curry"]);
  expect(day("Thursday")).toHaveTextContent("Not saved yet");
  expect(day("Thursday")).toHaveTextContent("Undo for Curry: not saved yet");
  // The server has it. After a reload the page cannot know that yet, and shows one all the same.
  view.unmount();
  world.routes = { [POST]: () => refuse(500, "Down") };
  await open();
  expect(titles()).toEqual(["Curry"]);
  expect(day("Thursday")).toHaveTextContent("Not saved yet");
  world.routes = {};
  await press("Try again");
  expect(titles()).toEqual(["Curry"]);
  expect(day("Thursday")).not.toHaveTextContent(/not saved/i);
  expect(world.plans).toHaveLength(1);
  const keys = asked(POST).map(({ body }) => body.operation_id);
  expect(new Set(keys).size).toBe(1);

  await choose(/^More for Curry/, "Change dish");
  const sheet = screen.getByRole("dialog", { name: /^Another dish/ });
  await press("Soup", sheet);
  await press("Change dish", sheet);
  loseRequest("DELETE");
  await undo(/to Soup/);
  expect(titles()).toEqual(["Curry"]);
});

test("one that is not taken off yet", async () => {
  const { world } = kitchen({ ideas: [ideaOf("Curry")] });
  await open();
  await press("Pick for me, Thursday");
  const path = "DELETE /planned-meals/" + world.plans[0].id;
  world.routes = { [path]: () => refuse(500, "Down") };
  await undo(/^Planned Curry/);
  expect(titles()).toEqual(["Curry"]);
  expect(day("Thursday")).toHaveTextContent("Not taken off yet");
  world.routes = {};
  await press("Try again");
  expect(titles()).toEqual([]);
});

test("a read during Undo shows one row", async () => {
  const { world, hold } = kitchen({ plans: [curry({ scale: "1" })] });
  await open();
  await choose(/^More for Curry/, "Remove");
  // It began before the press, and ends after it.
  const early = hold("GET /planned-meals?");
  await pass(4);
  const go = hold(POST);
  await undo(/^Removed Curry/);
  await early();
  expect(titles()).toEqual(["Curry"]);
  expect(world.plans).toHaveLength(1);
  // This one has the new plan already.
  await pass(4);
  expect(titles()).toEqual(["Curry"]);
  expect(day("Thursday")).toHaveTextContent("Saving…");
  await go();
  expect(titles()).toEqual(["Curry"]);
  await pass(4);
  expect(titles()).toEqual(["Curry"]);
});

/** Removes the first of several plans with the same name. */
async function removeFirst() {
  fireEvent.click(screen.getAllByRole("button", { name: /^More for/ })[0]);
  await pass(0.05);
  fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
  await pass(0.3);
}
test("the same dish twice at one meal stays two rows", async () => {
  const { hold } = kitchen({
    plans: [curry({ scale: "1" }), curry({ scale: "3" })],
  });
  await open();
  await removeFirst();
  const go = hold(POST);
  await undo(/^Removed Curry/);
  expect(titles()).toEqual(["Curry", "Curry × 3"]);
  await pass(4);
  expect(titles()).toEqual(["Curry", "Curry × 3"]);
  await go();
  expect(titles()).toEqual(["Curry", "Curry × 3"]);
});

test("two Undos in a row, with the replies in either order", async () => {
  const rice = planOf({
    title: "Tacos",
    recipe_id: "tacos",
    planned_on: on(24),
  });
  const { world, hold } = kitchen({ plans: [curry({ scale: "1" }), rice] });
  await open();
  await choose(/^More for Curry/, "Remove");
  await choose(/^More for Tacos/, "Remove");
  expect(titles()).toEqual([]);
  const go = hold(POST);
  await undo(/^Removed Tacos/);
  await undo(/^Removed Curry/);
  expect(titles()).toEqual(["Curry", "Tacos"]);
  expect(within(day("Thursday")).getAllByText("Saving…")).toHaveLength(2);
  await pass(4);
  expect(titles()).toEqual(["Curry", "Tacos"]);
  await go();
  expect(titles()).toEqual(["Curry", "Tacos"]);
  expect(within(day("Thursday")).queryByText("Saving…")).toBeNull();
  expect(world.plans.map(({ title }) => title)).toEqual(["Curry", "Tacos"]);
  await pass(4);
  expect(titles()).toEqual(["Curry", "Tacos"]);
});

test("two Undos of the same dish, one saved before the other", async () => {
  const { hold } = kitchen({
    plans: [curry({ scale: "1" }), curry({ scale: "1" })],
  });
  await open();
  await removeFirst();
  await removeFirst();
  const first = hold(POST);
  const second = hold(POST);
  for (const message of screen.getAllByRole("dialog", { name: /^Removed/ }))
    await press("Undo", message);
  expect(titles()).toEqual(["Curry", "Curry"]);
  await first();
  await pass(4);
  expect(titles()).toEqual(["Curry", "Curry"]);
  expect(within(day("Thursday")).getAllByText("Saving…")).toHaveLength(1);
  await second();
  expect(titles()).toEqual(["Curry", "Curry"]);
});

test("a later Undo waits for one without an answer", async () => {
  const tacos = planOf({
    ...{ title: "Tacos", recipe_id: "tacos", planned_on: on(24) },
  });
  const { world } = kitchen({ plans: [curry({ scale: "1" }), tacos] });
  await open();
  await choose(/^More for Curry/, "Remove");
  await choose(/^More for Tacos/, "Remove");
  world.routes = { [POST]: () => refuse(500, "Down") };
  await undo(/^Removed Tacos/);
  await undo(/^Removed Curry/);
  expect(titles()).toEqual(["Curry", "Tacos"]);
  expect(within(day("Thursday")).getAllByText("Not saved yet")).toHaveLength(2);
  world.routes = {};
  // “Try again” of the later one sends both, in their order.
  const again = screen.getAllByRole("button", { name: "Try again" });
  fireEvent.click(again[1]);
  await pass(1);
  expect(titles()).toEqual(["Curry", "Tacos"]);
  expect(world.plans.map(({ title }) => title)).toEqual(["Curry", "Tacos"]);
  expect(day("Thursday")).not.toHaveTextContent(/saving|not saved/i);
});

test("away from Meals each Undo without an answer says so", async () => {
  const tacos = planOf({
    ...{ title: "Tacos", recipe_id: "tacos", planned_on: on(24) },
  });
  const { world } = kitchen({ plans: [curry({ scale: "1" }), tacos] });
  await open();
  await choose(/^More for Curry/, "Remove");
  await choose(/^More for Tacos/, "Remove");
  await follow("Saved meals");
  world.routes = { [POST]: () => refuse(500, "Down") };
  await undo(/^Removed Tacos/);
  await undo(/^Removed Curry/);
  for (const dish of ["Tacos", "Curry"])
    expect(
      message(new RegExp(`^Undo for ${dish}: not saved yet`)),
    ).toBeVisible();
});

test("the same dish from another device stays a row of its own", async () => {
  const { world } = kitchen({ plans: [curry({ scale: "1" })] });
  await open();
  await choose(/^More for Curry/, "Remove");
  world.routes = { [POST]: () => refuse(500, "Down") };
  await undo(/^Removed Curry/);
  world.plans = [curry({ scale: "3" })];
  await pass(5);
  expect(titles()).toEqual(["Curry", "Curry × 3"]);
  expect(within(day("Thursday")).getAllByText("Not saved yet")).toHaveLength(1);
});

test("the row that is saved keeps the room of its own day", async () => {
  const { world } = kitchen({
    plans: [curry(), curry({ planned_on: on(25) })],
    recipes: [recipeOf("Curry", { total_minutes: 15 })],
  });
  const [thursday, friday] = world.plans;
  world.lacks = [lacksOf(thursday), lacksOf(friday, missing("Rice"))];
  await open();
  await choose(/^More for Curry.*Thu/, "Remove");
  world.routes = { [POST]: () => refuse(500, "Down") };
  await undo(/^Removed Curry/);
  expect(day("Thursday").querySelector("[data-room]")).toHaveAttribute(
    "data-room",
    "15 min. You have everything",
  );
});

test("the reply keeps the row and the focus", async () => {
  const { hold } = kitchen({ plans: [curry()] });
  await open();
  await choose(/^More for Curry/, "Remove");
  const go = hold(POST);
  await undo(/^Removed Curry/);
  const [link] = rows();
  link.focus();
  const button = more();
  await go();
  expect(rows()[0]).toBe(link);
  expect(link).toHaveFocus();
  expect(more()).toBe(button);
  await pass(4);
  expect(link).toHaveFocus();
});

test("after Undo by keyboard the focus is at the day", async () => {
  const { hold } = kitchen({ plans: [curry()] });
  await open();
  await choose(/^More for Curry/, "Remove");
  const go = hold(POST);
  const button = within(message(/^Removed Curry/)).getByRole("button", {
    name: "Undo",
  });
  act(() => button.focus());
  await undo(/^Removed Curry/);
  expect(screen.getByRole("heading", { name: "Thursday" })).toHaveFocus();
  await go();
  expect(screen.getByRole("heading", { name: "Thursday" })).toHaveFocus();
});
