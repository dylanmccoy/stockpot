import { screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { refuse } from "../fakeServer";
import {
  address,
  choose,
  cookOf,
  day,
  ideaOf,
  kitchen,
  mealOf,
  on,
  open,
  pass,
  planOf,
  press,
  visibility,
} from "./household.fixture";

const COOK = "POST /cook-sessions";
const DINNER = "Cook Soup, Wednesday dinner";
const LUNCH = "Cook Soup, Wednesday lunch";
const ASKS = /^No answer came, so your last press may not have arrived/;

test("a plan cooks as it was planned", async () => {
  const soup = planOf({ scale: "2" });
  const feast = planOf({
    ...{ title: "Feast", planned_on: on(25), scale: "3/2" },
    ...{ recipe_id: null, meal_id: "feast" },
  });
  const { writes } = kitchen({
    plans: [soup, feast],
    meals: [mealOf("Feast", [{}], "2")],
  });
  const view = await open();
  await press(DINNER);
  expect(writes()[0].body).toEqual({
    ...{ operation_id: expect.any(String), recipe_id: "soup" },
    planned_meal_id: soup.id,
  });
  expect(address()).toBe("/recipes/soup");
  view.unmount();
  await open();
  await choose(/^More for Feast/, "Cook now");
  expect(writes()[1].body).toEqual({
    ...{ operation_id: expect.any(String), meal_id: "feast" },
    planned_meal_id: feast.id,
  });
  expect(address()).toMatch(/^\/cooking\/cook\d+$/);
});

test("a lost Cook is settled by its plan", async () => {
  const { world, loseRequest, asked } = kitchen({
    plans: [planOf({ slot: "lunch" }), planOf()],
  });
  const view = await open();
  loseRequest(COOK);
  await press(DINNER);
  expect(address()).toBe("/meals");
  expect(day("Today")).toHaveTextContent(/No answer came/);
  // Sam starts the soup of lunch, which is not this one.
  world.cooks = [cookOf("c7", "soup")];
  world.plans[0] = {
    ...{ ...world.plans[0], status: "cooking", cook_session_id: "c7" },
    version: 2,
  };
  await pass(8);
  expect(screen.getByText(ASKS)).toBeVisible();
  // It is never sent by itself, also not after a reload.
  view.unmount();
  await open();
  await visibility("hidden");
  await visibility("visible");
  expect(asked(COOK)).toHaveLength(1);
  expect(screen.getByText(ASKS)).toBeVisible();
  await press(DINNER);
  const [first, second] = asked(COOK);
  expect(second.body).toEqual(first.body);
  expect(world.cooks).toHaveLength(2);
});

test("a lost reply is settled once the plan is cooking", async () => {
  const { loseReply, asked } = kitchen({ plans: [planOf()] });
  await open();
  loseReply(COOK);
  await press(DINNER);
  await pass(4);
  expect(screen.queryByText(ASKS)).toBeNull();
  expect(
    screen.getByRole("link", { name: "Go on cooking Soup, Wednesday dinner" }),
  ).toBeVisible();
  expect(asked(COOK)).toHaveLength(1);
});

test("a forgotten cook goes on", async () => {
  const { writes } = kitchen({
    plans: [planOf({ status: "cooking", cook_session_id: "c1" })],
    cooks: [cookOf("c1", "soup", { forgotten: true })],
  });
  await open();
  const row = within(day("Today"));
  expect(row.getByRole("link", { name: /^Go on cooking/ })).toHaveAttribute(
    "href",
    "/cooking/c1",
  );
  expect(row.queryByRole("button", { name: /^Cook/ })).toBeNull();
  expect(writes()).toEqual([]);
});

test("two plans of one soup", async () => {
  const { world } = kitchen({ plans: [planOf({ slot: "lunch" }), planOf()] });
  const view = await open();
  await press(LUNCH);
  view.unmount();
  await open();
  await press(DINNER);
  expect(world.cooks).toHaveLength(2);
  const cooks = world.plans.map((plan) => plan.cook_session_id);
  expect(new Set(cooks).size).toBe(2);
});

test("a cook without a plan goes on", async () => {
  const { world } = kitchen({
    plans: [planOf()],
    ideas: [ideaOf("Curry")],
    cooks: [cookOf("c1", "soup"), cookOf("c2", "curry")],
  });
  const view = await open();
  await press(DINNER);
  const says = "Already cooking, started by sam";
  expect(screen.getAllByText(says)).not.toEqual([]);
  expect(world.plans[0].cook_session_id).toBe("c1");
  expect(address()).toBe("/recipes/soup");
  view.unmount();
  await open();
  await press("Cook Curry");
  expect(screen.getAllByText(says)).not.toEqual([]);
  expect(world.cooks).toHaveLength(2);
});

test("a refused Cook says why", async () => {
  const dish = { title: "Rice", document: null };
  kitchen({
    plans: [planOf({ title: "Feast", recipe_id: null, meal_id: "feast" })],
    meals: [
      mealOf("Feast", [
        {
          id: "d1",
          current: { ...dish, revision_id: "r", number: 1 } as never,
        },
      ]),
    ],
    routes: {
      [COOK]: () =>
        refuse(409, {
          ...{ code: "recipe_archived", dish_id: "d1" },
          message: "This recipe is archived",
        }),
    },
  });
  await open();
  await press("Cook Feast, Wednesday dinner");
  expect(day("Today")).toHaveTextContent(
    "Nothing started. Rice: This recipe is archived.",
  );
  expect(address()).toBe("/meals");
});
