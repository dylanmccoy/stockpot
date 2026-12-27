import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readPrivateDraft, writePrivateDraft } from "../draftStorage";
import { held, lost, refuse } from "../fakeServer";
import { tabToken } from "../signIn";
import { fakeAudio } from "./audio.fixture";
import {
  curryDocument,
  listedCook,
  partAt,
  readCook,
  timerOf,
} from "./cooking.fixture";
import type { Cook } from "./cooks";
import { FinishTogether } from "./FinishTogether";
import type { Press } from "./presses";
import { useCooking } from "./useCooking";
import {
  around,
  bar,
  household,
  NOON,
  openPage,
  panel,
  pass,
} from "./household.fixture";

let audio: ReturnType<typeof fakeAudio>;
beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  audio = fakeAudio();
});
afterEach(() => {
  vi.useRealTimers();
  show(true);
});

const QUESTION = "may not have arrived";
const ARRIVED = "Your press arrived, but this page could not load";
const page = () => screen.getByRole("article");
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await pass(0.1);
};
const tapTime = async (words = "8 minutes") => {
  const steps = screen.getByRole("region", { name: "Steps" });
  fireEvent.click(
    within(steps).getByRole("button", { name: "Start a timer of " + words }),
  );
  await pass(0.1);
};
const show = (visible: boolean) => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: visible ? "visible" : "hidden",
  });
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
};
const at = (step: number, over: Partial<Cook> = {}) =>
  listedCook({ parts: [partAt(curryDocument(), step)], ...over });
const START = "POST /cook-sessions";
const TIMERS = "POST /cook-sessions/c1/timers";
const own = timerOf({ id: "own" });

test("the same key after a reload, and one cook", async () => {
  let answer: unknown = lost;
  const { world, sent } = household({
    routes: {
      [START]: () => (typeof answer === "function" ? answer() : answer),
    },
  });
  await openPage();
  await press("Cook");
  expect(page()).toHaveTextContent(QUESTION);
  // Nothing is sent again by itself.
  await pass(60);
  expect(sent()).toHaveLength(1);
  cleanup();
  await openPage();
  expect(page()).toHaveTextContent(QUESTION);
  answer = () => {
    world.cooks = [at(1)];
    return { ...readCook(at(1)), reused: false, timer_id: null };
  };
  await press("Cook");
  expect(sent()).toHaveLength(2);
  expect(sent()[1].body).toEqual(sent()[0].body);
  expect(page()).not.toHaveTextContent(QUESTION);
  expect(panel()).toHaveTextContent("Step 1 of 8");
});

test("a read that shows the cook answers the question", async () => {
  const { world, sent } = household({ routes: { [START]: lost } });
  await openPage();
  await press("Cook");
  world.cooks = [at(1)];
  await pass(3.1);
  expect(page()).not.toHaveTextContent(QUESTION);
  expect(panel()).not.toBeNull();
  expect(sent()).toHaveLength(1);
});

test("a timer like it from another device", async () => {
  const { world, sent } = household({
    cooks: [at(4)],
    routes: { [TIMERS]: lost },
  });
  await openPage();
  await tapTime();
  expect(page()).toHaveTextContent(QUESTION);
  world.cooks = [at(4, { version: 2, timers: [own] })];
  await pass(3.1);
  expect(page()).not.toHaveTextContent(QUESTION);
  expect(sent()).toHaveLength(1);
  // So the next press is a new one.
  await tapTime();
  expect(sent()[1].body.operation_id).not.toBe(sent()[0].body.operation_id);
});

test("a timer that ran before does not answer for a lost one", async () => {
  household({
    cooks: [at(4, { timers: [own] })],
    routes: { [TIMERS]: lost },
  });
  await openPage();
  await tapTime();
  await pass(10);
  expect(page()).toHaveTextContent(QUESTION);
});

test("the question of a lost timer goes once that timer would be over", async () => {
  const { sent } = household({ cooks: [at(4)], routes: { [TIMERS]: lost } });
  await openPage();
  await tapTime();
  await pass(300);
  expect(page()).toHaveTextContent(QUESTION);
  // The same press again, also after a reload, sends the same and asks for as long again.
  cleanup();
  await openPage();
  expect(page()).toHaveTextContent(QUESTION);
  await tapTime();
  expect(sent()[1].body).toEqual(sent()[0].body);
  await pass(470);
  expect(page()).toHaveTextContent(QUESTION);
  await pass(20);
  expect(page()).not.toHaveTextContent(QUESTION);
  await tapTime();
  expect(sent()[2].body.operation_id).not.toBe(sent()[0].body.operation_id);
});

test("the question stays while the cooks cannot be read", async () => {
  const lists = listOf(() => ({ cooks: [at(4)] }));
  household({ routes: { "GET /cook-sessions": lists.answer, [TIMERS]: lost } });
  await openPage();
  await tapTime();
  lists.net.offline = true;
  await pass(500);
  expect(page()).toHaveTextContent(QUESTION);
  lists.net.offline = false;
  await pass(20);
  expect(page()).not.toHaveTextContent(QUESTION);
});

test("a lost time that should have started the cook", async () => {
  household({ routes: { [START]: lost } });
  await openPage();
  await tapTime();
  await pass(470);
  expect(page()).toHaveTextContent(QUESTION);
  await pass(20);
  expect(page()).not.toHaveTextContent(QUESTION);
});

test("a lost Cook without a time is asked about until an answer", async () => {
  household({ routes: { [START]: lost } });
  await openPage();
  await press("Cook");
  await pass(3600);
  expect(page()).toHaveTextContent(QUESTION);
});

test("a lost timer that an older build kept is asked about until an answer", async () => {
  household({ cooks: [at(4)], routes: { [TIMERS]: lost } });
  await openPage();
  await tapTime();
  cleanup();
  const kept = readPrivateDraft<Press[]>("cooking", "", tabToken())!.value;
  writePrivateDraft(
    "cooking",
    "",
    tabToken(),
    kept.map((press) => ({ ...press, pressedAt: undefined })),
  );
  await openPage();
  await pass(600);
  expect(page()).toHaveTextContent(QUESTION);
});

test("a press that no read can show yet stays, and says so", async () => {
  let offline = false;
  const { world, sent } = household({
    cooks: [at(4)],
    routes: {
      "GET /cook-sessions": () =>
        offline
          ? lost()
          : {
              cook_sessions: world.cooks,
              read_at: new Date().toISOString(),
            },
      [TIMERS]: () => {
        offline = true;
        return { ...readCook(at(4, { timers: [own] })), timer_id: "own" };
      },
    },
  });
  await openPage();
  await tapTime();
  // The server has it, so the page does not call it lost.
  expect(page()).not.toHaveTextContent(QUESTION);
  expect(page()).toHaveTextContent(ARRIVED);
  await pass(2);
  await tapTime();
  expect(sent()[1].body).toEqual(sent()[0].body);
  offline = false;
  world.cooks = [at(4, { version: 2, timers: [own] })];
  await pass(3.1);
  expect(page()).not.toHaveTextContent(ARRIVED);
});

/** A list of cooks that a test can take away, and hold back. */
const listOf = (world: () => { cooks: Cook[] }) => {
  const net = { offline: false, hold: null as Promise<void> | null };
  const answer = async () => {
    const [{ offline, hold }, found] = [{ ...net }, world().cooks];
    if (hold) await hold;
    if (offline) return lost();
    return { cook_sessions: found, read_at: new Date().toISOString() };
  };
  return { net, answer };
};

test("what arrived is no question once the page can read again", async () => {
  const made: ReturnType<typeof household> = household({
    cooks: [at(4)],
    routes: {
      "GET /cook-sessions": () => answer(),
      [TIMERS]: () => {
        net.offline = true;
        return { ...readCook(at(4)), timer_id: "own" };
      },
      "POST /cook-sessions/c1/move": () => {
        net.offline = true;
        return readCook(at(6));
      },
    },
  });
  const { net, answer } = listOf(() => made.world);
  await openPage();
  await tapTime();
  expect(page()).toHaveTextContent(ARRIVED);
  // Also after a reload. Meanwhile someone stopped the timer.
  cleanup();
  await openPage();
  expect(page()).toHaveTextContent(ARRIVED);
  net.offline = false;
  await pass(3.1);
  expect(page()).not.toHaveTextContent(ARRIVED);
  await tapTime();
  const [first, second] = made.sent().map(({ body }) => body.operation_id);
  expect(second).not.toBe(first);
  net.offline = false;
  await pass(3.1);
  // Someone went on from step 6.
  await press("Go to step 6");
  expect(page()).toHaveTextContent(ARRIVED);
  made.world.cooks = [at(7, { version: 3 })];
  net.offline = false;
  await pass(3.1);
  expect(panel()).toHaveTextContent("Step 7 of 8");
  expect(page()).not.toHaveTextContent(ARRIVED);
});

test("a reload before the read does not call an answered press lost", async () => {
  const made: ReturnType<typeof household> = household({
    cooks: [at(4)],
    routes: {
      "GET /cook-sessions": () => answer(),
      [TIMERS]: () => {
        net.hold = new Promise(() => undefined);
        return { ...readCook(at(4, { timers: [own] })), timer_id: "own" };
      },
    },
  });
  const { net, answer } = listOf(() => made.world);
  await openPage();
  await tapTime();
  cleanup();
  net.hold = null;
  net.offline = true;
  await openPage();
  expect(page()).toHaveTextContent(ARRIVED);
  expect(page()).not.toHaveTextContent(QUESTION);
});

test("a poll that overtakes the read of a press counts for it", async () => {
  const made: ReturnType<typeof household> = household({
    routes: {
      "GET /cook-sessions": () => answer(),
      [START]: () => {
        made.world.cooks = [at(1)];
        net.hold = new Promise((done) => setTimeout(done, 5000));
        setTimeout(() => (net.hold = null), 10);
        return { ...readCook(at(1)), reused: true, timer_id: null };
      },
    },
  });
  const { net, answer } = listOf(() => made.world);
  await openPage();
  await press("More servings");
  await press("More servings");
  await press("Cook");
  await pass(3.1);
  expect(panel()).not.toBeNull();
  expect(page()).not.toHaveTextContent(ARRIVED);
  await pass(5);
  expect(page()).toHaveTextContent("Already cooking for 4 servings");
  expect(page()).toHaveTextContent("4 servings");
});

test("a lost step that had arrived, after the place went on", async () => {
  let answer: () => unknown = lost;
  const { world, sent } = household({
    cooks: [at(4)],
    routes: { "POST /cook-sessions/c1/move": () => answer() },
  });
  await openPage();
  await press("Go to step 6");
  expect(page()).toHaveTextContent(QUESTION);
  world.cooks = [at(7, { version: 3 })];
  await pass(3.1);
  answer = () => readCook(at(6, { version: 2 }));
  await press("Go to step 6");
  expect(sent()[1].body).toEqual(sent()[0].body);
  expect(panel()).toHaveTextContent("Step 7 of 8");
  expect(page()).toHaveTextContent(
    "Your earlier press had arrived, and the place has changed since.",
  );
});

test("an older message does not hide that the cook ended", async () => {
  let answer: () => unknown = lost;
  const { world } = household({
    cooks: [at(4)],
    routes: { [TIMERS]: () => answer() },
  });
  await openPage();
  await tapTime();
  answer = () => ({ ...readCook(at(4)), timer_id: "gone" });
  await pass(2);
  await tapTime();
  expect(page()).toHaveTextContent("had started, and has ended since");
  world.cooks = [];
  world.state.c1 = "completed";
  await pass(3.1);
  expect(page()).toHaveTextContent("This cook was finished elsewhere");
});

test("the servings of a lost Cook come back with the page", async () => {
  const { sent } = household({ routes: { [START]: lost } });
  await openPage();
  await press("More servings");
  await press("More servings");
  await press("Cook");
  expect(sent()[0].body.scale).toBe("3/2");
  cleanup();
  await openPage();
  expect(page()).toHaveTextContent("6 servings");
  await press("Cook");
  expect(sent()[1].body).toEqual(sent()[0].body);
});

test("a cook of someone else does not answer for a timer", async () => {
  const { world, sent } = household({ routes: { [START]: lost } });
  await openPage();
  await tapTime();
  expect(page()).toHaveTextContent(QUESTION);
  world.cooks = [at(1)];
  await pass(3.1);
  expect(page()).not.toHaveTextContent(QUESTION);
  expect(page()).toHaveTextContent(
    "“Cook onion” is not running. Tap the time again to start it.",
  );
  expect(sent()).toHaveLength(1);
});

test("a time in the panel is the same press as in the step", async () => {
  const { sent } = household({
    cooks: [at(4)],
    routes: { [TIMERS]: lost },
  });
  await openPage();
  await tapTime();
  await pass(2);
  fireEvent.click(
    within(panel()!).getByRole("button", {
      name: "Start a timer of 8 minutes",
    }),
  );
  await pass(0.1);
  expect(sent()[1].body).toEqual(sent()[0].body);
});

test("an old answer names a cook that ended", async () => {
  let answer: unknown = lost;
  const { sent } = household({
    routes: {
      [START]: () => (typeof answer === "function" ? answer() : answer),
    },
  });
  await openPage();
  await press("Cook");
  answer = { ...readCook(at(1)), reused: false, timer_id: null };
  await pass(2);
  await press("Cook");
  expect(page()).toHaveTextContent(
    "That cook had started, and has ended since.",
  );
  expect(panel()).toBeNull();
  await pass(2);
  await press("Cook");
  expect(sent()[2].body.operation_id).not.toBe(sent()[1].body.operation_id);
});

test("an old answer names a timer that ended", async () => {
  let answer: unknown = lost;
  household({
    cooks: [at(4)],
    routes: {
      [TIMERS]: () => (typeof answer === "function" ? answer() : answer),
    },
  });
  await openPage();
  await tapTime();
  answer = { ...readCook(at(4)), timer_id: "gone" };
  await pass(2);
  await tapTime();
  expect(page()).toHaveTextContent(
    "“Cook onion” had started, and has ended since.",
  );
});

test("a cook that just ended", async () => {
  const { world, sent } = household({
    cooks: [at(4)],
    routes: {
      [TIMERS]: () => {
        world.cooks = [];
        world.state.c1 = "completed";
        return refuse(409, {
          ...{ code: "already_closed", state: "completed" },
          message: "It is recorded",
        });
      },
    },
  });
  await openPage();
  await tapTime();
  await pass(5);
  expect(sent()).toHaveLength(1);
  expect(page()).toHaveTextContent("This cook has ended. No timer started.");
  expect(panel()).toBeNull();
});

test("a lost move is asked about until the place shows", async () => {
  const { world, sent } = household({
    cooks: [at(4)],
    routes: { "POST /cook-sessions/c1/move": lost },
  });
  await openPage();
  await press("Go to step 6");
  expect(page()).toHaveTextContent("Press the step again to make sure");
  world.cooks = [at(6, { version: 2 })];
  await pass(3.1);
  expect(page()).not.toHaveTextContent(QUESTION);
  expect(sent()).toHaveLength(1);
});

test("a lost move is asked about until a later one on its page", async () => {
  // Two dishes of one cook, and one of another. Each recipe has its own page.
  const dish = (recipe_id: string) =>
    partAt(curryDocument(), 4, { recipe_id, scope_id: recipe_id + "-pot" });
  household({
    cooks: [
      listedCook({ parts: [dish("r1"), dish("r2")] }),
      listedCook({ id: "c2", parts: [dish("r3")] }),
    ],
    routes: {
      "POST /cook-sessions/c1/move": lost,
      "POST /cook-sessions/c2/move": lost,
    },
  });
  function Moves() {
    const { move, presses } = useCooking();
    const to = (cook: string, recipe: string, step: number) => (
      <button
        onClick={() =>
          void move(recipe, cook, {
            scope_id: recipe + "-pot",
            step_id: "step" + step,
          })
        }
      >
        {`${recipe} ${step}`}
      </button>
    );
    return (
      <>
        {to("c1", "r1", 6)}
        {to("c1", "r1", 7)}
        {to("c1", "r2", 6)}
        {to("c2", "r3", 6)}
        <output>
          {presses
            .map(({ recipe, body }) => {
              const { step_id } = body.step as Record<string, string>;
              return `${recipe} ${step_id}`;
            })
            .join(", ")}
        </output>
      </>
    );
  }
  render(around(<Moves />));
  await pass(0.1);
  await press("r1 6");
  await press("r3 6");
  await press("r2 6");
  const asked = screen.getByRole("status");
  expect(asked).toHaveTextContent("r1 step6, r3 step6, r2 step6");
  await press("r1 7");
  expect(asked).toHaveTextContent("r3 step6, r2 step6, r1 step7");
});

const pot = (scope_id: string, over: Partial<Cook["parts"][number]> = {}) =>
  partAt(curryDocument(), 4, { scope_id, dish_id: scope_id, ...over });
test.each([
  ["a newer cook of the recipe", [at(4)], [at(4, { id: "c2" }), at(4)]],
  [
    "the next pot of the recipe",
    [listedCook({ parts: [pot("one"), pot("two")] })],
    [listedCook({ parts: [pot("one", { recorded: true }), pot("two")] })],
  ],
  [
    "a cook without that pot",
    [listedCook({ parts: [pot("one"), pot("two")] })],
    [listedCook({ parts: [pot("two")] })],
  ],
])(
  "a lost move is not asked about once the page follows %s",
  async (_, before, after) => {
    const { world } = household({
      cooks: before,
      routes: { "POST /cook-sessions/c1/move": lost },
    });
    await openPage();
    await press("Go to step 6");
    expect(page()).toHaveTextContent("Press the step again to make sure");
    world.cooks = after;
    await pass(3.1);
    expect(panel()).toBeInTheDocument();
    expect(page()).not.toHaveTextContent(QUESTION);
  },
);

test("a phone that slept", async () => {
  const slow = held();
  let asleep = false;
  const cooks = [at(4, { timers: [timerOf()] })];
  const { calls } = household({
    routes: {
      "GET /cook-sessions": (body: Record<string, unknown>) =>
        asleep
          ? slow.route(body)
          : { cook_sessions: cooks, read_at: new Date().toISOString() },
    },
  });
  await openPage();
  expect(bar()).toHaveTextContent("Cook onion 8:00");
  show(false);
  asleep = true;
  vi.setSystemTime(NOON + 180_000);
  const before = calls.length;
  show(true);
  await pass(0);
  // Right before any reply.
  expect(bar()).toHaveTextContent("Cook onion 5:00");
  expect(calls.slice(before).map(({ path }) => path)).toEqual([
    "/cook-sessions",
  ]);
});

test("a hidden tab stays quiet for a timer that was stopped elsewhere", async () => {
  const deadline_at = new Date(NOON + 20_000).toISOString();
  const { world } = household({
    cooks: [at(4, { timers: [timerOf({ deadline_at })] })],
  });
  await openPage();
  show(false);
  world.cooks = [at(4, { version: 2 })];
  await pass(60);
  expect(audio.tones()).toBe(0);
});

test("a late reply after signing out", async () => {
  const slow = held();
  household({ routes: { [START]: slow.route } });
  await openPage();
  await press("Cook");
  cleanup();
  await slow.answer({ ...readCook(at(1)), reused: false });
  household();
  await openPage();
  expect(panel()).toBeNull();
  expect(audio.tones()).toBe(0);
});

test.each([
  ["gone", 404, "not_found"],
  ["cooked", 409, "wrong_state"],
])("a plan that is %s meanwhile", async (_, status, code) => {
  const { world, sent } = household({
    routes: {
      [START]: (body: { planned_meal_id?: string }) => {
        if (body.planned_meal_id)
          return refuse(status, { code, message: "Not to cook" });
        world.cooks = [listedCook()];
        return { id: "c1", version: 1, reused: false };
      },
    },
  });
  await openPage(undefined, {}, { id: "p1", scale: "2" });
  expect(page()).toHaveTextContent("8 servings");
  await press("Cook");
  const [first, second] = sent().map(({ body }) => body);
  expect(first).toMatchObject({ planned_meal_id: "p1", scale: "2" });
  expect(second).toMatchObject({ recipe_id: "r1", scale: "2" });
  expect(second).not.toHaveProperty("planned_meal_id");
  // Only the plan of the week goes. The saved choices of the page still count.
  expect(second.plan).toEqual(first.plan);
  expect(first.plan).toEqual(expect.anything());
  expect(second.operation_id).not.toBe(first.operation_id);
  expect(panel()).toBeVisible();
});

test("a lost Cook of the recipe as written, and then Cook on its page", async () => {
  let arrives = false;
  const { world, sent } = household({
    plan: { version: 1, revision_id: "rev1", scale: "1" },
    routes: {
      [START]: () => {
        if (!arrives) return lost();
        world.cooks = [at(1)];
        return { ...readCook(at(1)), reused: false, timer_id: null };
      },
    },
  });
  function Idea() {
    const { start } = useCooking();
    return <button onClick={() => void start("r1", "1")}>Cook the idea</button>;
  }
  render(around(<Idea />));
  await pass(0.1);
  await press("Cook the idea");
  cleanup();
  await openPage();
  arrives = true;
  await press("Cook");
  // The page shows the saved choices, so they count there.
  expect(sent().map(({ body }) => body.plan)).toEqual([
    undefined,
    { version: 1, base_revision: "rev1" },
  ]);
  expect(panel()).toHaveTextContent("Step 1 of 8");
  expect(page()).not.toHaveTextContent(QUESTION);
});

test("a cook that is known after the page follows its own servings", async () => {
  const { route, answer } = held();
  const { world } = household({ routes: { "GET /cook-sessions": route } });
  world.cooks = [
    at(1, { parts: [{ ...partAt(curryDocument(), 1), scale: "3/2" }] }),
  ];
  await openPage(undefined, {}, { id: "p1", scale: "2" });
  expect(page()).toHaveTextContent("8 servings");
  await answer({
    ...{ cook_sessions: world.cooks },
    read_at: new Date().toISOString(),
  });
  await pass(0.1);
  expect(page()).toHaveTextContent("6 servings");
  expect(page()).not.toHaveTextContent("8 servings");
});

// “Finish together” on a saved meal

const MEAL = { meal_name: "Dinner", dish_titles: ["Rice", "Salad"] };
const dinnerCook = (over: Partial<Cook> = {}) => at(1, { ...MEAL, ...over });
const openMeal = async () => {
  render(
    around(
      <article>
        <FinishTogether
          mealId="m1"
          blocked=""
          dishTitle={(id) => ({ d1: "Rice", d2: "Salad" })[id]}
        />
      </article>,
    ),
  );
  await pass(0.1);
};
const together = () => press("Finish together");
const onCook = () => screen.queryByText("Another page");
const starts = (cook: Cook, over: object = {}) => ({
  ...{ ...readCook(cook), reused: false, timer_id: null },
  ...over,
});

test("a saved meal is sent without a multiplier", async () => {
  const { world, sent } = household({
    routes: {
      [START]: () => {
        world.cooks = [dinnerCook()];
        return starts(dinnerCook());
      },
    },
  });
  await openMeal();
  expect(page()).toHaveTextContent("This starts cooking now");
  await together();
  expect(sent().map(({ body }) => body)).toEqual([
    { meal_id: "m1", operation_id: expect.any(String) },
  ]);
  expect(onCook()).toBeVisible();
});

test("two quick taps on a saved meal", async () => {
  const slow = held();
  const { sent } = household({ routes: { [START]: slow.route } });
  await openMeal();
  await together();
  const button = screen.getByRole("button", { name: "Starting…" });
  fireEvent.click(button);
  await pass(0.1);
  expect(sent()).toHaveLength(1);
});

test("a cook with the same name does not answer for a meal", async () => {
  let answer: () => unknown = lost;
  const { world, sent } = household({ routes: { [START]: () => answer() } });
  await openMeal();
  await together();
  const asks = "Press “Finish together” again to make sure.";
  expect(page()).toHaveTextContent(asks);
  // Another meal that is also called Dinner, with the same recipe.
  world.cooks = [dinnerCook({ id: "c2" })];
  await pass(3.1);
  expect(page()).toHaveTextContent(asks);
  cleanup();
  await openMeal();
  expect(page()).toHaveTextContent(asks);
  answer = () => {
    world.cooks = [dinnerCook(), dinnerCook({ id: "c2" })];
    return starts(dinnerCook());
  };
  await together();
  expect(sent()[1].body).toEqual(sent()[0].body);
  expect(onCook()).toBeVisible();
});

test("a meal whose cook ended since", async () => {
  let answer: () => unknown = lost;
  const { world, sent } = household({ routes: { [START]: () => answer() } });
  await openMeal();
  await together();
  // It had arrived, and Sam dropped the cook. The answer is still the first one.
  answer = () => starts(dinnerCook());
  await together();
  expect(page()).toHaveTextContent("had started, and has ended since");
  expect(onCook()).toBeNull();
  answer = () => {
    world.cooks = [dinnerCook({ id: "c2" })];
    return starts(dinnerCook({ id: "c2" }));
  };
  await pass(2);
  await together();
  const keys = sent().map(({ body }) => body.operation_id as string);
  expect([keys.length, keys[1] === keys[0], keys[2] === keys[0]]).toEqual([
    3,
    true,
    false,
  ]);
  expect(onCook()).toBeVisible();
});

test.each([
  [
    { code: "recipe_archived", message: "Unarchive the recipe", dish_id: "d2" },
    "Nothing started. Salad: Unarchive the recipe.",
  ],
  [
    { code: "recipe_changed", message: "Review the meal", dish_id: "d2" },
    "Nothing started. Salad: Review the meal.",
  ],
])("a refused start names the dish: $code", async (detail, words) => {
  const { sent } = household({ routes: { [START]: refuse(409, detail) } });
  await openMeal();
  await together();
  expect(page()).toHaveTextContent(words);
  expect(page()).not.toHaveTextContent(QUESTION);
  expect(onCook()).toBeNull();
  expect(sent()).toHaveLength(1);
});

test("a meal that was removed", async () => {
  household({
    routes: {
      [START]: refuse(404, { code: "not_found", message: "Meal not found" }),
    },
  });
  await openMeal();
  await together();
  expect(page()).toHaveTextContent(
    "Nothing started. The meal or a recipe in it was removed.",
  );
});

test("a late start of a meal after signing out", async () => {
  const slow = held();
  household({ routes: { [START]: slow.route } });
  await openMeal();
  await together();
  cleanup();
  sessionStorage.clear();
  await slow.answer(starts(dinnerCook()));
  household();
  await openMeal();
  expect(onCook()).toBeNull();
  expect(page()).not.toHaveTextContent(/may not have|had started/);
});
