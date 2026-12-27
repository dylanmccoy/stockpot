import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { lost, refuse } from "../fakeServer";
import { fakeAudio } from "./audio.fixture";
import { curryDocument, listedCook, partAt, timerOf } from "./cooking.fixture";
import { around, bar, household, NOON, pass } from "./household.fixture";

beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  fakeAudio();
});
afterEach(() => vi.useRealTimers());

const open = async () => {
  render(around(<p>Any page</p>));
  await pass(0.1);
};
const press = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));
const running = timerOf();
const done = timerOf({
  ...{ deadline_at: "2026-12-25T11:59:20+00:00", status: "overdue" },
});

test("nothing cooks, so there is no bar", async () => {
  household();
  await open();
  expect(bar()).toBeNull();
});

test("a row for each cook, newest first, with its timers", async () => {
  const soup = { ...partAt(curryDocument(), 1), title: "Soup" };
  const paused = timerOf({
    ...{ id: "t2", label: "Rest", state: "paused", status: "paused" },
    ...{ deadline_at: null, remaining_seconds: 90 },
  });
  household({
    cooks: [
      listedCook({ timers: [running, paused] }),
      listedCook({
        ...{ id: "c2", meal_name: "Sunday dinner" },
        dish_titles: ["Soup", "Curry"],
        parts: [soup, { ...soup, scope_id: "b", dish_id: "b" }],
      }),
    ],
  });
  await open();
  const [first, second] = within(bar()!)
    .getAllByRole("listitem")
    .filter((row) => within(row).queryByRole("link"));
  expect(within(first).getByRole("link")).toHaveTextContent("Cooking Curry");
  expect(within(first).getByRole("link")).toHaveAttribute(
    "href",
    "/recipes/r1",
  );
  expect(
    within(first)
      .getAllByRole("button")
      .map((each) => each.textContent),
  ).toEqual(["Cook onion 8:00", "Rest 1:30 · paused"]);
  expect(within(second).getByRole("link")).toHaveTextContent("Sunday dinner");
  expect(within(second).getByRole("link")).toHaveAttribute(
    ...(["href", "/cooking/c2"] as const),
  );
});

test("a clock that is wrong", async () => {
  // The server is 5 minutes behind this device, and the timer started 2 minutes ago there.
  const deadline_at = new Date(NOON - 300_000 + 360_000).toISOString();
  household({
    cooks: [listedCook({ timers: [timerOf({ deadline_at })] })],
    ahead: -300,
  });
  await open();
  expect(bar()).toHaveTextContent("6:00");
  await pass(359);
  expect(bar()).toHaveTextContent("Cook onion 0:01");
  await pass(1);
  expect(bar()).toHaveTextContent("Cook onion is done");
});

test("an ended timer stays until someone stops it", async () => {
  const { world, sent } = household({
    cooks: [listedCook({ timers: [done] })],
    routes: {
      "POST /cook-sessions/c1/timers/t1/acknowledge": () => {
        world.cooks = [listedCook({ version: 2 })];
        return { ...world.cooks[0], checks_version: 1 };
      },
    },
  });
  await open();
  expect(screen.getByRole("alert")).toHaveTextContent("Cook onion is done");
  expect(bar()).toHaveTextContent("40 s ago");
  expect(within(bar()!).getAllByRole("button")).toHaveLength(1);
  await pass(600);
  expect(bar()).toHaveTextContent("10 min ago");
  press("Stop Cook onion");
  await pass(0.1);
  expect(sent()).toHaveLength(1);
  expect(bar()).not.toHaveTextContent("Cook onion");
});

test("a stopped timer leaves its room for a moment", async () => {
  const eggs = { ...done, id: "t2", label: "Eggs" };
  const without = (...timers: Array<typeof done>) => ({
    "POST /cook-sessions/c1/timers/t2/acknowledge": () => {
      world.cooks = [listedCook({ version: 2, timers })];
      return { ...world.cooks[0], checks_version: 1 };
    },
  });
  const { world } = household({
    cooks: [listedCook({ timers: [done, eggs] })],
    routes: without(done),
  });
  await open();
  const rooms = () => bar()!.querySelectorAll("li[aria-hidden]").length;
  press("Stop Eggs");
  await pass(0.1);
  // The other alarm still rings, and its Stop has to stay where it is.
  await pass(4);
  expect(rooms()).toBe(1);
  // But not for as long as nobody stops it.
  await pass(2);
  expect(rooms()).toBe(0);
  expect(bar()).toHaveTextContent("Cook onion is done");
});

test("a Stop without an answer is quiet here and can be pressed again", async () => {
  const audio = fakeAudio();
  let reply: unknown = lost;
  household({
    cooks: [listedCook({ timers: [done] })],
    routes: {
      "POST /cook-sessions/c1/timers/t1/acknowledge": () =>
        typeof reply === "function" ? reply() : reply,
    },
  });
  await open();
  const before = audio.tones();
  expect(before).toBeGreaterThan(0);
  press("Stop Cook onion");
  await pass(15);
  expect(bar()).toHaveTextContent("Not stopped yet");
  expect(audio.tones()).toBe(before);
  // Somebody else was first, which is no error.
  reply = refuse(409, { code: "wrong_state", message: "It is stopped" });
  press("Stop Cook onion");
  await pass(0.1);
  expect(bar()).not.toHaveTextContent("Not stopped yet");
  expect(bar()).not.toHaveTextContent("It is stopped");
});

test("a press meant for the running timer does not stop it", async () => {
  const deadline_at = new Date(NOON + 5000).toISOString();
  const { sent } = household({
    cooks: [listedCook({ timers: [timerOf({ deadline_at })] })],
  });
  await open();
  await pass(5);
  press("Stop Cook onion");
  await pass(0.5);
  expect(sent()).toEqual([]);
});

test("no connection", async () => {
  let offline = false;
  const { world } = household({
    cooks: [listedCook({ timers: [running] })],
    routes: {
      "GET /cook-sessions": () =>
        offline
          ? lost()
          : {
              cook_sessions: world.cooks,
              read_at: new Date().toISOString(),
            },
    },
  });
  await open();
  expect(bar()).not.toHaveTextContent("out of date");
  offline = true;
  await pass(10);
  expect(bar()).toHaveTextContent("No answer, so this may be out of date");
  expect(bar()).toHaveTextContent("7:50");
  await pass(470);
  expect(bar()).toHaveTextContent("Cook onion is done");
});

test("still cooking, finish or drop it", async () => {
  const { world, sent } = household({
    cooks: [listedCook({ forgotten: true })],
    routes: {
      "POST /cook-sessions/c1/still-cooking": () => {
        world.cooks = [listedCook({ version: 2 })];
        return { ...world.cooks[0], checks_version: 1 };
      },
      "POST /cook-sessions/c1/abandon": refuse(409, "Someone finished it"),
    },
  });
  await open();
  expect(bar()).toHaveTextContent("Still cooking Curry?");
  expect(screen.getByRole("link", { name: "Finish" })).toHaveAttribute(
    ...(["href", "/cooking/c1/finish"] as const),
  );
  press("Drop it");
  await pass(0.1);
  expect(sent()).toEqual([]);
  press("Yes, drop it");
  await pass(0.1);
  expect(sent()[0].body).toMatchObject({ version: 1 });
  expect(screen.getByRole("alert")).toHaveTextContent("Someone finished it");
  press("Keep it");
  await pass(0.1);
  screen.getByRole("button", { name: "Still cooking" }).focus();
  press("Still cooking");
  await pass(0.1);
  // Its button is gone, and the next key goes on from the bar.
  await pass(0.1);
  expect(bar()).toHaveFocus();
  expect(bar()).not.toHaveTextContent("Still cooking");
  expect(bar()).toHaveTextContent("Cooking Curry");
});

test("a refused drop is said in the bar once its question was closed", async () => {
  let refused!: () => void;
  household({
    cooks: [listedCook({ forgotten: true })],
    routes: {
      "POST /cook-sessions/c1/abandon": () =>
        new Promise((resolve) => {
          refused = () => resolve(refuse(409, "Someone finished it"));
        }),
    },
  });
  await open();
  press("Drop it");
  await pass(0.1);
  press("Yes, drop it");
  await pass(0.1);
  press("Keep it");
  await pass(0.1);
  refused();
  await pass(0.1);
  expect(within(bar()!).getByRole("alert")).toHaveTextContent(
    "Someone finished it",
  );
  press("Drop it");
  await pass(0.1);
  expect(screen.queryByText("Someone finished it")).toBeNull();
});

test("the focus stays in the bar when a dropped cook leaves it", async () => {
  const { world } = household({
    cooks: [listedCook({ forgotten: true }), listedCook({ id: "c2" })],
    routes: {
      "POST /cook-sessions/c1/abandon": () => {
        world.cooks = [listedCook({ id: "c2" })];
        return { ...listedCook({ version: 2 }), checks_version: 1 };
      },
    },
  });
  await open();
  press("Drop it");
  await pass(0.1);
  press("Yes, drop it");
  await pass(0.1);
  // Once the row is gone.
  await pass(0.1);
  expect(bar()).toHaveFocus();
});

test("the focus goes to the page when the last cook ends elsewhere", async () => {
  const { world } = household({ cooks: [listedCook({ timers: [done] })] });
  render(around(<h1>Any page</h1>));
  await pass(0.1);
  screen.getByRole("button", { name: "Stop Cook onion" }).focus();
  world.cooks = [];
  await pass(3.1);
  await pass(0.1);
  expect(bar()).toBeNull();
  expect(screen.getByRole("heading")).toHaveFocus();
  // Also from the bar itself.
  world.cooks = [listedCook()];
  await pass(3.1);
  bar()!.focus();
  world.cooks = [];
  await pass(3.1);
  await pass(0.1);
  expect(screen.getByRole("heading")).toHaveFocus();
});

test("a later answer to the same question is a new one", async () => {
  const { sent } = household({
    cooks: [listedCook({ forgotten: true })],
    routes: { "POST /cook-sessions/c1/still-cooking": lost },
  });
  await open();
  press("Still cooking");
  await pass(1);
  press("Still cooking");
  await pass(0.1);
  const [first, second] = sent().map(({ body }) => body.operation_id);
  expect(second).not.toBe(first);
});

test("sound that waits for a press, and none at all", async () => {
  const audio = fakeAudio();
  audio.block();
  household({ cooks: [listedCook({ timers: [running] })] });
  await open();
  expect(bar()).toHaveTextContent("Tap to turn on sound");
  expect(bar()).toHaveTextContent("8:00");
  audio.allow();
  press("Tap to turn on sound");
  await pass(0.1);
  expect(bar()).not.toHaveTextContent("Tap to turn on sound");
});

test("a browser without sound says so", async () => {
  vi.stubGlobal("AudioContext", undefined);
  household({ cooks: [listedCook({ timers: [running] })] });
  await open();
  expect(bar()).toHaveTextContent("This browser cannot make a sound");
});
