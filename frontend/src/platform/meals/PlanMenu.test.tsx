import { fireEvent, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import {
  choose,
  day,
  ideaOf,
  kitchen,
  on,
  open,
  planOf,
  press,
  recipeOf,
  TODAY,
} from "./household.fixture";

const titles = (name: string) =>
  within(day(name))
    .queryAllByRole("link")
    .map((link) => link.textContent);
const undo = (message: RegExp) =>
  press("Undo", screen.getByRole("dialog", { name: message }));
const sheet = () => screen.getByRole("dialog", { name: /^Change/ });

test("move, order and amount with Undo", async () => {
  const [a, b, c] = ["A", "B", "C"].map((title) =>
    planOf({ title, recipe_id: title.toLowerCase(), scale: "2" }),
  );
  const { world, writes } = kitchen({
    plans: [a, b, c],
    recipes: [recipeOf("A"), recipeOf("B", { servings: 4 }), recipeOf("C")],
  });
  await open();
  await choose(/^More for A/, "One place later");
  expect(titles("Today")).toEqual(["B × 2", "A × 2", "C × 2"]);
  await choose(/^More for C/, "One place earlier");
  expect(titles("Today")).toEqual(["B × 2", "C × 2", "A × 2"]);
  await undo(/^Moved C/);
  expect(titles("Today")).toEqual(["B × 2", "A × 2", "C × 2"]);

  await choose(/^More for A/, "Change day, meal or amount");
  fireEvent.change(screen.getByLabelText("Day"), { target: { value: on(25) } });
  await press("Lunch", sheet());
  await press("Save", sheet());
  expect(titles("Today")).toEqual(["B × 2", "C × 2"]);
  expect(world.plans.find(({ id }) => id === a.id)).toMatchObject({
    ...{ planned_on: on(25), slot: "lunch", scale: "2" },
  });
  await undo(/^A is now for lunch on Friday/);
  expect(titles("Today")).toEqual(["B × 2", "A × 2", "C × 2"]);

  await choose(/^More for B/, "Change day, meal or amount");
  expect(screen.getByLabelText("Servings")).toHaveValue("8");
  fireEvent.change(screen.getByLabelText("Servings"), {
    target: { value: "4" },
  });
  await press("Save", sheet());
  expect(titles("Today")[0]).toBe("B");
  await undo(/^B is changed today/);
  expect(titles("Today")[0]).toBe("B × 2");
  // Every change is on the version that the last one left.
  expect(writes().map(({ body }) => body.version)).toEqual([
    ...[1, 1, 2, 2, 3, 1, 2],
  ]);
});

test("remove with and without Undo", async () => {
  const plans = [
    planOf({ title: "A", scale: "2" }),
    planOf({ title: "B", kind: "leftovers", scale: null, portions: 3 }),
    planOf({ title: "C", status: "cooking", cook_session_id: "c1" }),
    planOf({ title: "D", archived: true }),
  ];
  const { world, writes } = kitchen({ plans });
  await open();
  await choose(/^More for A/, "Remove");
  expect(titles("Today")).toEqual(["B", "C", expect.anything(), "D"]);
  await undo(/^Removed A/);
  // The same again in its old place.
  expect(world.plans[0]).toMatchObject({ scale: "2", planned_on: TODAY });
  expect(world.plans[0].id).not.toBe(plans[0].id);
  await choose(/^More for B/, "Remove");
  await undo(/^Removed B/);
  expect(world.plans[1]).toMatchObject({ kind: "leftovers", portions: 3 });

  for (const [name, says] of [
    ["C", "What was cooked stays"],
    ["D", "Its recipe is archived"],
  ]) {
    const before = writes().length;
    await choose(new RegExp("^More for " + name), "Remove");
    const asked = () => screen.getByRole("dialog", { name: `Remove ${name}?` });
    expect(asked()).toHaveTextContent(says);
    await press("Keep it", asked());
    expect(writes()).toHaveLength(before);
    await choose(new RegExp("^More for " + name), "Remove");
    await press("Remove", asked());
    const done = screen.getByRole("dialog", {
      name: new RegExp("^Removed " + name),
    });
    expect(within(done).queryByRole("button", { name: "Undo" })).toBeNull();
  }
  expect(world.plans).toHaveLength(2);
});

test("a dinner that is empty again can be picked", async () => {
  kitchen({ plans: [planOf()], ideas: [ideaOf("Curry")] });
  await open();
  await choose(/^More for Soup/, "Remove");
  expect(
    screen.getByRole("button", { name: "Pick for me, today" }),
  ).toBeVisible();
});
