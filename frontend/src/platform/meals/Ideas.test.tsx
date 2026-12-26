import { createEvent, fireEvent, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { refuse } from "../fakeServer";
import { daysOn } from "./days";
import {
  address,
  connection,
  day,
  ideaOf,
  kitchen,
  on,
  open,
  pass,
  planOf,
  press,
  reduceMotion,
  TODAY,
  visibility,
} from "./household.fixture";

const five = ["Curry", "Pasta", "Tacos", "Soup", "Stew"];
const IDEAS = five.slice(0, 3).map((title) => ideaOf(title));
const ideas = () => screen.getByRole("region", { name: "Ideas for tonight" });
const small = () => screen.getByRole("list", { name: "All ideas" });
/** The one in the card. */
const shown = () =>
  within(small())
    .getAllByRole("button")
    .find((dish) => dish.getAttribute("aria-current"))!
    .getAttribute("aria-label");
const cardOf = (title: string) =>
  within(ideas()).getByRole("heading", { name: title }).closest("div")!;
const say = () => within(ideas()).getByRole("status").textContent;
/** jsdom drops where a pointer is, and React hears of a mouse that comes or goes as it bubbles. */
function pointer(
  type: "pointerDown" | "pointerUp" | "pointerOver" | "pointerOut",
  node: Element,
  [clientX, clientY] = [0, 0],
  pointerType = "touch",
) {
  const event = createEvent[type](node);
  for (const [name, value] of Object.entries({ clientX, clientY, pointerType }))
    Object.defineProperty(event, name, { value });
  fireEvent(node, event);
}

test("the words of the server", async () => {
  kitchen({
    ideas: [
      ideaOf("Curry", {
        ...{ label: "Quick", reasons: ["You have everything", "Ready soon"] },
        total_minutes: 45,
      }),
      ideaOf("Pasta"),
    ],
  });
  await open();
  const card = cardOf("Curry");
  expect(card).toHaveTextContent("Quick");
  expect(
    within(card)
      .getAllByRole("listitem")
      .map((line) => line.textContent),
  ).toEqual(["You have everything", "Ready soon"]);
  expect(card).toHaveTextContent("Start by 5:45 to eat at 6:30");
  expect(within(card).getByRole("link", { name: "Curry" })).toHaveAttribute(
    "href",
    "/recipes/curry",
  );
  expect(cardOf("Pasta")).not.toHaveTextContent("Start by");
  // It goes by itself.
  await pass(5.77 * 3600);
  expect(within(ideas()).getByText(/Start by/)).toHaveClass("invisible");
});

test("one and three ideas", async () => {
  const { world } = kitchen({ ideas: IDEAS });
  const view = await open();
  expect(
    within(small())
      .getAllByRole("button")
      .map((dish) => dish.getAttribute("aria-label")),
  ).toEqual(["Curry", "Pasta", "Tacos"]);
  view.unmount();
  world.ideas = [ideaOf("Curry")];
  await open();
  expect(cardOf("Curry")).toBeVisible();
  expect(screen.queryByRole("list", { name: "All ideas" })).toBeNull();
  for (const name of ["Pause", "Next idea", "Previous idea"])
    expect(screen.queryByRole("button", { name })).toBeNull();
});

test("when ideas are read", async () => {
  const { world, asked } = kitchen({ ideas: IDEAS });
  await open();
  await press("Pasta");
  await press("Pick for me, Thursday");
  await pass(10);
  const reads = () => asked("GET /dinner-ideas?planned_on=" + TODAY).length;
  expect(reads()).toBe(1);
  // The dish in the card stays, although others came before it.
  world.ideas = [ideaOf("Stew"), ...IDEAS];
  await visibility("hidden");
  await visibility("visible");
  expect(reads()).toBe(2);
  expect(shown()).toBe("Pasta");
  await connection(false);
  expect(shown()).toBe("Pasta");
  await connection(true);
  expect(reads()).toBe(3);
});

test.each(["Pause", "nothing"])(
  "the first dish stays when others come, after %s",
  async (pressed) => {
    const { world, writes } = kitchen({ ideas: IDEAS });
    await open();
    if (pressed === "Pause") await press("Pause");
    world.ideas = [ideaOf("Stew"), ...IDEAS];
    await visibility("hidden");
    await visibility("visible");
    expect(shown()).toBe("Curry");
    // Once it is gone, a press that was meant for it does nothing.
    world.ideas = [ideaOf("Stew"), ideaOf("Pasta")];
    await visibility("hidden");
    await visibility("visible");
    expect(shown()).toBe("Stew");
    await press("Cook Stew");
    expect(writes()).toEqual([]);
    await pass(1);
    await press("Cook Stew");
    expect(writes()).toHaveLength(1);
  },
);

test("no ideas, and before they are in", async () => {
  const { world, hold } = kitchen({ ideas: [] });
  const go = hold("GET /dinner-ideas");
  await open();
  expect(screen.getByText("Looking for ideas for tonight…")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Pick for me, today" }),
  ).toBeEnabled();
  await go();
  expect(
    screen.queryByRole("region", { name: "Ideas for tonight" }),
  ).toBeNull();
  expect(screen.getByText(/There are no ideas for tonight/)).toBeVisible();
  const [title, week] = screen.getAllByRole("heading");
  expect(title).toHaveTextContent("What’s for dinner?");
  expect(week).toHaveTextContent("This week");
  expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();

  world.routes["GET /dinner-ideas"] = () => refuse(500, "Down");
  world.ideas = IDEAS;
  await visibility("hidden");
  await visibility("visible");
  expect(screen.getByText(/There are no ideas for tonight/)).toBeVisible();
  world.routes = {};
  await visibility("hidden");
  await visibility("visible");
  expect(shown()).toBe("Curry");
});

test("turns and waits", async () => {
  kitchen({ ideas: IDEAS });
  await open();
  await pass(6.8);
  expect(shown()).toBe("Curry");
  await pass(0.2);
  expect(shown()).toBe("Pasta");
  await pass(7.5);
  expect(shown()).toBe("Tacos");
  await pass(7.5);
  expect(shown()).toBe("Curry");
  for (const place of [cardOf("Curry"), small()]) {
    await press("Curry");
    await press("Play");
    pointer("pointerOver", place, [0, 0], "mouse");
    await pass(20);
    expect(shown()).toBe("Curry");
    pointer("pointerOut", place, [0, 0], "mouse");
    await pass(6.9);
    expect(shown()).toBe("Curry");
    await pass(0.2);
    expect(shown()).toBe("Pasta");
  }
  await press("Curry");
  await press("Play");
  await visibility("hidden");
  await pass(20);
  await visibility("visible");
  expect(shown()).toBe("Curry");
  await pass(7);
  expect(shown()).toBe("Pasta");
});

test("a turn is not read out, an own press is", async () => {
  kitchen({ ideas: IDEAS });
  await open();
  await pass(7.1);
  expect(shown()).toBe("Pasta");
  expect(say()).toBe("");
  expect(document.body).toHaveFocus();
  await press("Next idea");
  expect(shown()).toBe("Tacos");
  expect(say()).toBe("Tacos");
  await press("Curry");
  expect(say()).toBe("Curry");
});

test("what stops it", async () => {
  kitchen({ ideas: IDEAS });
  await open();
  const swipe = (to: [number, number]) => {
    const button = within(cardOf("Curry")).getByRole("button", {
      name: "Cook Curry",
    });
    pointer("pointerDown", button, [100, 100]);
    pointer("pointerUp", button, to);
    fireEvent.click(button);
  };
  const stops: Array<[string, () => Promise<unknown> | void, string]> = [
    ["an arrow", () => press("Previous idea"), "Tacos"],
    ["a small dish", () => press("Pasta"), "Pasta"],
    [
      "focus",
      () => screen.getByRole("link", { name: "Curry" }).focus(),
      "Curry",
    ],
    ["a press", () => void fireEvent.click(cardOf("Curry")), "Curry"],
    ["a swipe", () => swipe([60, 105]), "Pasta"],
    ["a swipe back", () => swipe([140, 95]), "Tacos"],
  ];
  for (const [what, stop, now] of stops) {
    await press("Curry");
    await press("Play");
    await stop();
    await pass(0.05);
    expect([what, shown()]).toEqual([what, now]);
    expect(screen.getByRole("button", { name: "Play" })).toBeVisible();
    await pass(20);
    expect([what, shown()]).toEqual([what, now]);
  }
  // A swipe that starts on a button does not press it.
  expect(address()).toBe("/meals");
});

test("scrolling is no swipe", async () => {
  const { writes } = kitchen({ ideas: IDEAS });
  await open();
  pointer("pointerDown", cardOf("Curry"), [100, 100]);
  pointer("pointerUp", cardOf("Curry"), [150, 300]);
  expect(shown()).toBe("Curry");
  pointer("pointerDown", cardOf("Curry"), [100, 100]);
  pointer("pointerUp", cardOf("Curry"), [61, 100]);
  expect(shown()).toBe("Curry");
  expect(writes()).toEqual([]);
});

test("Pause never starts it", async () => {
  kitchen({ ideas: IDEAS });
  await open();
  const pause = screen.getByRole("button", { name: "Pause" });
  // By keyboard, the focus comes first.
  pause.focus();
  await pass(10);
  expect(shown()).toBe("Curry");
  await press("Pause");
  expect(screen.getByRole("button", { name: "Play" })).toHaveFocus();
  await pass(10);
  expect(shown()).toBe("Curry");
  await press("Play");
  expect(screen.getByRole("button", { name: "Pause" })).toHaveFocus();
  await pass(7);
  expect(shown()).toBe("Pasta");
});

test("reduced motion turned on later", async () => {
  kitchen({ ideas: IDEAS });
  await open();
  reduceMotion(true);
  await pass(20);
  expect(shown()).toBe("Curry");
  expect(screen.queryByRole("button", { name: /Pause|Play/ })).toBeNull();
  await press("Next idea");
  expect(shown()).toBe("Pasta");
});

test("a press just after a turn cooks nothing", async () => {
  const { writes } = kitchen({ ideas: IDEAS });
  await open();
  await pass(7.4);
  const pasta = cardOf("Pasta");
  await press("Cook Pasta", pasta);
  await press(/^Save for/, pasta);
  expect(writes()).toEqual([]);
  // It stopped, so nothing changes under the finger any more.
  await pass(10);
  expect(shown()).toBe("Pasta");
  await press(/^Save for/, pasta);
  expect(writes()).toHaveLength(1);
});

test("a press just after the day changed saves nothing", async () => {
  const { world, writes } = kitchen({ ideas: IDEAS });
  await open();
  await press("Pause");
  world.plans = [planOf({ planned_on: on(24) })];
  await pass(3);
  const save = within(cardOf("Curry")).getByRole("button", { name: /^Save/ });
  expect(save).toHaveTextContent("Save for Fri");
  fireEvent.click(save);
  expect(writes()).toEqual([]);
  await pass(1);
  fireEvent.click(save);
  await pass(0.1);
  expect(world.plans[1].planned_on).toBe(on(25));
});

test("Cook on an idea", async () => {
  const { writes } = kitchen({ ideas: IDEAS });
  await open();
  await press("Cook Curry");
  expect(writes()).toEqual([
    {
      ...{ method: "POST", path: "/cook-sessions" },
      body: {
        ...{ operation_id: expect.any(String), recipe_id: "curry" },
        scale: "1",
      },
    },
  ]);
});

test("Cook uses the plan of tonight", async () => {
  const plan = planOf({ title: "Curry", recipe_id: "curry", scale: "2" });
  const { writes } = kitchen({
    plans: [
      planOf({ title: "Curry", recipe_id: "curry", slot: "lunch" }),
      plan,
    ],
    ideas: IDEAS,
  });
  await open();
  await press("Cook Curry");
  expect(writes()[0].body).toEqual({
    ...{ operation_id: expect.any(String), recipe_id: "curry" },
    planned_meal_id: plan.id,
  });
  expect(address()).toBe("/recipes/curry");
});

test("Save and Undo", async () => {
  const { world, writes, hold } = kitchen({
    plans: [
      planOf({
        ...{ planned_on: on(24), kind: "leftovers", scale: null, portions: 2 },
      }),
      planOf({ planned_on: on(25), slot: "lunch" }),
    ],
    ideas: IDEAS,
  });
  await open();
  const card = within(cardOf("Curry"));
  const save = () => card.getByRole("button", { name: /^(Save|On|Saving)/ });
  expect(save()).toHaveTextContent("Save for Fri");
  const go = hold("POST /planned-meals");
  await press(/^Save for/, cardOf("Curry"));
  expect(save()).toHaveTextContent("Saving…");
  // Whatever it says, its name has the dish.
  expect(save()).toHaveAccessibleName("Saving…: Curry");
  await go();
  expect(writes()[0].body).toMatchObject({
    ...{ planned_on: on(25), slot: "dinner", kind: "cook", scale: "1" },
    recipe_id: "curry",
  });
  expect(save()).toHaveTextContent("On Fri");
  expect(save()).toHaveAccessibleName("On Fri: Curry");
  expect(shown()).toBe("Curry");
  expect(day("Friday")).toHaveTextContent("Curry");
  await press("Undo", screen.getByRole("dialog", { name: /Curry on Friday/ }));
  expect(save()).toHaveTextContent("Save for Fri");
  expect(world.plans).toHaveLength(2);
});

test("days far ahead", async () => {
  const until = (count: number) =>
    daysOn(TODAY, count).map((planned_on) => planOf({ planned_on }));
  const { world } = kitchen({ plans: until(7), ideas: IDEAS });
  const view = await open();
  const save = () =>
    within(cardOf("Curry")).getByRole("button", { name: /^Save/ });
  expect(save()).toHaveTextContent("Save for Wed 30");
  view.unmount();
  world.plans = until(14);
  await open();
  expect(save()).toHaveTextContent("Save for a day");
  await press(/^Save for/, cardOf("Curry"));
  expect(screen.getByRole("dialog")).toHaveTextContent("Curry");
  expect(screen.getByLabelText("Day")).toBeVisible();
});
