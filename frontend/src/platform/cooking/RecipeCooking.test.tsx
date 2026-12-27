import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Document } from "../api";
import { held, inTurn, lost, refuse } from "../fakeServer";
import { fakeAudio } from "./audio.fixture";
import {
  curryDocument,
  curryRecipe,
  listedCook,
  partAt,
  readCook,
  timerOf,
} from "./cooking.fixture";
import type { Cook } from "./cooks";
import { savedPlan, summaryOf } from "../recipePage.fixture";
import { ANSWER_MS } from "../usePoll";
import { household, NOON, openPage, panel, pass } from "./household.fixture";

beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  fakeAudio();
});
afterEach(() => {
  // Before the clock goes back, or its last timers would run after the test.
  vi.useRealTimers();
});

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = async (name: string | RegExp) => {
  fireEvent.click(button(name));
  await pass(0.1);
};
const page = () => screen.getByRole("article");
const list = () => screen.getByRole("region", { name: "Steps" });
const time = (words: string, inside = list()) =>
  within(inside).getByRole("button", { name: "Start a timer of " + words });
/** What Start returns, as the household then has it. */
const starts = (
  made: { world: { cooks: Cook[] } } | null,
  cook: Cook,
  over: object = {},
) => {
  if (made) made.world.cooks = [cook];
  return { ...readCook(cook), reused: false, timer_id: null, ...over };
};
const at = (step: number, over: Partial<Cook> = {}, scale = "1") =>
  listedCook({ parts: [partAt(curryDocument(), step, { scale })], ...over });

/** A page whose Start and timers work as the server's do. */
async function kitchen(
  over: Parameters<typeof household>[0] = {},
  props: Parameters<typeof openPage>[1] = {},
) {
  let number = 0;
  const made: ReturnType<typeof household> = household({
    ...over,
    routes: {
      "POST /cook-sessions": (body: { scale: string }) =>
        starts(made, at(1, {}, body.scale)),
      "POST /cook-sessions/c1/timers": (body: {
        label: string;
        duration_seconds: number;
      }) => {
        const [cook] = made.world.cooks;
        const { label, duration_seconds } = body;
        const id = "new" + ++number;
        const timer = timerOf({ id, label, duration_seconds });
        const next = { ...cook, version: cook.version + 1 };
        next.timers = [...cook.timers, timer];
        return starts(made, next, { timer_id: id });
      },
      ...over.routes,
    },
  });
  await openPage(over.recipe, props);
  return made;
}

test("one press cooks at the servings on the page, which stays", async () => {
  const { sent } = await kitchen();
  expect(panel()).toBeNull();
  expect(screen.queryByRole("button", { name: /^Go to step/ })).toBeNull();
  await press("More servings");
  await press("More servings");
  await press("Cook");
  expect(sent().map(({ path, body }) => [path, body])).toEqual([
    [
      "/cook-sessions",
      {
        ...{ recipe_id: "r1", scale: "3/2", operation_id: expect.any(String) },
        plan: { version: 0, base_revision: "rev1" },
      },
    ],
  ]);
  expect(panel()).toHaveTextContent("Step 1 of 8");
  expect(page()).toHaveTextContent("6 servings");
  expect(button("Finish")).toBeVisible();
});

test("a press meant for what the button was", async () => {
  const onFinish = vi.fn();
  const { sent } = await kitchen({}, { onFinish });
  await press("Cook");
  await press("Finish");
  expect(onFinish).not.toHaveBeenCalled();
  await pass(1);
  await press("Finish");
  expect(onFinish).toHaveBeenCalledTimes(1);
  expect(sent()).toHaveLength(1);
});

test("Finish opens the form, also for a recipe that was archived since", async () => {
  const onFinish = vi.fn();
  const recipe = curryRecipe({ archived: true });
  household({ cooks: [at(4)], recipe });
  await openPage(recipe, { onFinish });
  await press("Finish");
  expect(onFinish).toHaveBeenCalledWith("c1");
});

test("two quick taps are one timer, and a later one is another", async () => {
  const { sent } = await kitchen({ cooks: [at(4)] });
  fireEvent.click(time("8 minutes"));
  fireEvent.click(time("8 minutes"));
  await pass(0.3);
  fireEvent.click(time("8 minutes"));
  await pass(1);
  expect(sent()).toHaveLength(1);
  expect(sent()[0]).toMatchObject({
    path: "/cook-sessions/c1/timers",
    body: {
      ...{ label: "Cook onion", duration_seconds: 480 },
      step: { scope_id: "curry", step_id: "step4" },
    },
  });
  fireEvent.click(time("8 minutes"));
  await pass(0.1);
  expect(sent()).toHaveLength(2);
  expect(sent()[1].body.operation_id).not.toBe(sent()[0].body.operation_id);
});

test("a time starts the cook, and a second tap does not start another timer", async () => {
  const { sent } = await kitchen();
  fireEvent.click(time("25-30 minutes"));
  await pass(0.3);
  fireEvent.click(time("25-30 minutes"));
  await pass(0.3);
  expect(sent()).toHaveLength(1);
  expect(sent()[0].body).toMatchObject({
    ...{ recipe_id: "r1", scale: "1" },
    timer: {
      ...{ label: "Simmer sauce", duration_seconds: 1500 },
      step: { step_id: "step6" },
    },
  });
});

test("names of timers", async () => {
  const { sent } = await kitchen({ cooks: [at(4)] });
  // Three actions share this step.
  fireEvent.click(time("1 minute"));
  await pass(0.1);
  expect(sent()[0].body.label).toBe("Step 5 · 1 minute");
});

test("a cook of several parts names the part in its timers", async () => {
  const pasta = partAt(curryDocument(), 1, {
    ...{ scope_id: "pasta", dish_id: "pasta", title: "Pasta" },
    recipe_id: "r2",
  });
  const { sent } = await kitchen({
    cooks: [listedCook({ parts: [pasta, partAt(curryDocument(), 4)] })],
  });
  fireEvent.click(time("8 minutes"));
  await pass(0.1);
  expect(sent()[0].body.label).toBe("Cook onion · Curry");
});

test("someone else cooks for 4", async () => {
  const made = await kitchen({
    routes: {
      "POST /cook-sessions": () => starts(made, at(2), { reused: true }),
    },
  });
  for (let i = 0; i < 4; i++) await press("More servings");
  expect(page()).toHaveTextContent("8 servings");
  await press("Cook");
  expect(page()).toHaveTextContent(
    "Already cooking for 4 servings, started by sam",
  );
  expect(page()).not.toHaveTextContent("You are cooking for");
  expect(button("Fewer servings").parentElement).toHaveTextContent(
    "4 servings",
  );
  expect(panel()).toHaveTextContent("Step 2 of 8");
});

test("someone else cooks for as many", async () => {
  const made = await kitchen({
    routes: {
      "POST /cook-sessions": () => starts(made, at(2), { reused: true }),
    },
  });
  await press("Cook");
  expect(page()).toHaveTextContent(
    "Already cooking for 4 servings, started by sam",
  );
});

test("a step makes itself current", async () => {
  const { world, sent } = await kitchen({
    cooks: [at(4)],
    routes: {
      "POST /cook-sessions/c1/move": () => {
        world.cooks = [at(6, { version: 2 })];
        return readCook(world.cooks[0]);
      },
    },
  });
  const rows = within(list()).getAllByRole("listitem");
  expect(rows[3]).toHaveAttribute("aria-current", "step");
  expect(rows[3]).toHaveTextContent("Current step.");
  expect(rows[2]).toHaveTextContent("✓ Done");
  await press("Go to step 6");
  expect(sent()[0]).toMatchObject({
    path: "/cook-sessions/c1/move",
    body: { version: 1, step: { scope_id: "curry", step_id: "step6" } },
  });
  expect(within(list()).getAllByRole("listitem")[5]).toHaveAttribute(
    ...(["aria-current", "step"] as const),
  );
  expect(panel()).toHaveTextContent("Step 6 of 8");
});

const changed = (version: number, checks_version: number) =>
  refuse(409, {
    ...{ code: "cook_session_changed", message: "Someone changed it" },
    ...{ version, checks_version, checks: [], timers: [] },
  });

test("a move beside another device", async () => {
  const { world, sent } = await kitchen({
    cooks: [at(4)],
    routes: {
      "POST /cook-sessions/c1/move": (body: { version: number }) => {
        if (body.version === 1) {
          world.cooks = [at(4, { version: 2 })];
          return changed(2, 1);
        }
        world.cooks = [at(6, { version: 3 })];
        return readCook(world.cooks[0]);
      },
    },
  });
  // Only a timer changed, so nobody has to know.
  await press("Go to step 6");
  expect(sent().map(({ body }) => body.version)).toEqual([1, 2]);
  expect(panel()).toHaveTextContent("Step 6 of 8");
  expect(page()).not.toHaveTextContent("another device");
});

test("a repeated move beside a timer that changed", async () => {
  let answer: (body: { version: number }) => unknown = lost;
  const { world, sent } = await kitchen({
    cooks: [at(4)],
    pinned: (cook) => ({ ...readCook(cook), checks_version: 1 }),
    routes: {
      "POST /cook-sessions/c1/move": (body: { version: number }) =>
        answer(body),
    },
  });
  await press("Go to step 6");
  world.cooks = [at(4, { version: 2, timers: [timerOf()] })];
  await pass(3.1);
  answer = ({ version }) => {
    if (version === 1) return changed(2, 1);
    world.cooks = [at(6, { version: 3 })];
    return readCook(world.cooks[0]);
  };
  await press("Go to step 6");
  expect(sent().map(({ body }) => body.version)).toEqual([1, 1, 2]);
  expect(panel()).toHaveTextContent("Step 6 of 8");
  expect(page()).not.toHaveTextContent("another device");
});

test("a move that lost to another device", async () => {
  const { world, sent } = await kitchen({
    cooks: [at(4)],
    routes: {
      "POST /cook-sessions/c1/move": () => {
        world.cooks = [at(7, { version: 2 })];
        return changed(2, 2);
      },
    },
  });
  await press("Go to step 6");
  expect(sent()).toHaveLength(1);
  expect(page()).toHaveTextContent("The place changed on another device");
  expect(panel()).toHaveTextContent("Step 7 of 8");
});

test("a refused start", async () => {
  await kitchen({
    routes: {
      "POST /cook-sessions": refuse(409, {
        code: "recipe_archived",
        message: "Unarchive the recipe before cooking it.",
      }),
    },
  });
  await press("Cook");
  expect(page()).toHaveTextContent(
    "Nothing started. Unarchive the recipe before cooking it.",
  );
  expect(panel()).toBeNull();
  expect(button("Cook")).toBeEnabled();
});

test("Cook starts with the plan on the page, and the cook keeps it", async () => {
  const words = "This cook keeps its choices. Amounts can be changed at Finish";
  const requirement = {
    ...{ id: "q", ingredient_id: "oil", food: "olive oil", display: "2 tbsp" },
    ...{ included: false, scale_factor: "1", choices: [{ id: "a" }] },
    selection: {
      ...{ choice_id: "a", substitute: null, substitution_factor: "1" },
    },
  };
  const plan = {
    ...{ version: 1, revision_id: "rev1", scale: "1" },
    requirements: [requirement],
  };
  const { sent } = await kitchen({ plan });
  expect(page()).toHaveTextContent("Plan: Omitted");
  expect(page()).not.toHaveTextContent("Cook follows the recipe");
  expect(page()).not.toHaveTextContent(words);
  await press("Cook");
  expect(sent().map(({ body }) => body)).toMatchObject([
    { recipe_id: "r1", plan: { version: 1, base_revision: "rev1" } },
  ]);
  expect(page()).toHaveTextContent(words);
});

const saved = (version: number) => ({
  ...{ version, revision_id: "rev1", scale: "1" },
});
const plans = (calls: Array<{ body: Record<string, unknown> }>) =>
  calls.map(({ body }) => body.plan);

const FOLLOWED = "Cooking for 8 servings, as in your cooking plan.";
const UNFOLLOWED =
  "Cooking for 4 servings, because your cooking plan did not load.";

test("choices not to be had", async () => {
  const { sent } = await kitchen({
    routes: { "GET /recipes/r1/cooking-plan": refuse(503, "Too busy.") },
  });
  await pass(3);
  await press("Cook");
  // The server takes what this cook has saved.
  expect(plans(sent())).toEqual([{ version: null }]);
  expect(panel()).toHaveTextContent("Step 1 of 8");
  expect(page()).toHaveTextContent(UNFOLLOWED);
});

/** The page 3 seconds after it was opened, with a plan that is still on its way. */
async function slowPlan() {
  const slow = held();
  const { sent } = await kitchen({
    routes: { "GET /recipes/r1/cooking-plan": slow.route },
  });
  await pass(3);
  return { sent, slow };
}

test.each([
  ["for other servings", { ...saved(1), scale: "2" }],
  ["for these servings", saved(1)],
  ["that nobody saved", saved(0)],
])("one press on Cook waits for a slow plan %s", async (_, plan) => {
  const { sent, slow } = await slowPlan();
  await press("Cook");
  await press("Starting…");
  expect(sent()).toEqual([]);
  await slow.answer(savedPlan(plan));
  await pass(0.1);
  expect(sent().map(({ body }) => [body.scale, body.plan])).toEqual([
    [plan.scale, { version: plan.version, base_revision: "rev1" }],
  ]);
  expect(panel()).toHaveTextContent("Step 1 of 8");
  if (plan.scale === "2") {
    expect(page()).toHaveTextContent(FOLLOWED);
    expect(page()).toHaveTextContent("8 servings");
  } else expect(page()).not.toHaveTextContent(FOLLOWED);
  // Nothing is left that could start another.
  await pass(10);
  expect(sent()).toHaveLength(1);
});

test("a time waits for a slow plan too, and two taps are one", async () => {
  const { sent, slow } = await slowPlan();
  fireEvent.click(time("8 minutes"));
  fireEvent.click(time("8 minutes"));
  await slow.answer(savedPlan({ ...saved(1), scale: "2" }));
  await pass(0.1);
  expect(sent()).toHaveLength(1);
  expect(sent()[0].body).toMatchObject({
    ...{ scale: "2", timer: { duration_seconds: 480 }, plan: { version: 1 } },
  });
});

test("servings that were picked while the plan was on its way count", async () => {
  const { sent, slow } = await slowPlan();
  await press("More servings");
  await press("Cook");
  await slow.answer(savedPlan({ ...saved(1), scale: "2" }));
  await pass(0.1);
  expect(sent()[0].body).toMatchObject({
    ...{ scale: "5/4", plan: { version: 1 } },
  });
  expect(page()).not.toHaveTextContent(FOLLOWED);
});

test("without a plan after 5 seconds Cook starts by itself, and a later plan is named", async () => {
  const { sent, slow } = await slowPlan();
  await press("Cook");
  await pass(4.8);
  expect(sent()).toEqual([]);
  await pass(0.3);
  // The server takes what this cook has saved.
  expect(sent().map(({ body }) => [body.scale, body.plan])).toEqual([
    ["1", { version: null }],
  ]);
  expect(panel()).toHaveTextContent("Step 1 of 8");
  expect(page()).toHaveTextContent(UNFOLLOWED);
  await slow.answer(savedPlan({ ...saved(1), scale: "2" }));
  await pass(0.1);
  expect(page()).toHaveTextContent("Your cooking plan is for 8 servings.");
  expect(button("Show 8 servings")).toBeVisible();
  expect(sent()).toHaveLength(1);
});

test("servings that are picked while Cook waits count, also without a plan", async () => {
  const { sent } = await slowPlan();
  await press("Cook");
  await press("More servings");
  await pass(5);
  expect(sent().map(({ body }) => body.scale)).toEqual(["5/4"]);
  expect(page()).not.toHaveTextContent("your cooking plan did not load");
});

test("a plan that fails while Cook waits", async () => {
  const { sent, slow } = await slowPlan();
  await press("Cook");
  await slow.answer(refuse(503, "Too busy."));
  await pass(0.1);
  expect(sent().map(({ body }) => [body.scale, body.plan])).toEqual([
    ["1", { version: null }],
  ]);
  expect(page()).toHaveTextContent(UNFOLLOWED);
});

test.each([false, true])(
  "a lost answer to a Cook that waited is asked for again as it was (after a reload: %s)",
  async (reload) => {
    const slow = held();
    let lose = true;
    const { sent, world } = await kitchen({
      routes: {
        "GET /recipes/r1/cooking-plan": slow.route,
        "POST /cook-sessions": (body: { scale: string }) =>
          lose ? lost() : starts({ world }, at(1, {}, body.scale)),
      },
    });
    await pass(3);
    await press("Cook");
    await pass(5.1);
    expect(page()).toHaveTextContent("No answer came");
    lose = false;
    if (reload) {
      cleanup();
      await openPage();
      await pass(3);
    } else {
      await slow.answer(savedPlan({ ...saved(1), scale: "2" }));
      await pass(0.1);
    }
    // It waits for no plan now, because what was sent is fixed.
    await press("Cook");
    const bodies = sent().map(({ body }) => body);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(panel()).toHaveTextContent("Step 1 of 8");
  },
);

test("a cook whose answer was lost says why it is for these servings", async () => {
  const slow = held();
  const { sent, world } = await kitchen({
    routes: {
      "GET /recipes/r1/cooking-plan": slow.route,
      "POST /cook-sessions": () => {
        world.cooks = [at(1)];
        return lost();
      },
    },
  });
  await pass(3);
  await press("Cook");
  await pass(5.1);
  expect(sent()).toHaveLength(1);
  // The next read of the cooks finds it.
  await pass(60);
  expect(panel()).toHaveTextContent("Step 1 of 8");
  expect(page()).toHaveTextContent(UNFOLLOWED);
  // It goes with that cook.
  world.cooks = [];
  await pass(60);
  world.cooks = [at(1, { id: "c2", started_by: "sam" })];
  await pass(60);
  expect(panel()).toHaveTextContent("Step 1 of 8");
  expect(page()).not.toHaveTextContent(UNFOLLOWED);
});

test("a refused Cook leaves no reason to the cook of someone else", async () => {
  const slow = held();
  const { world } = await kitchen({
    routes: {
      "GET /recipes/r1/cooking-plan": slow.route,
      "POST /cook-sessions": refuse(409, "Not now."),
    },
  });
  await pass(3);
  await press("Cook");
  await slow.answer(refuse(503, "Too busy."));
  await pass(0.1);
  expect(page()).toHaveTextContent("Nothing started. Not now.");
  world.cooks = [at(1, { id: "c2", started_by: "sam" })];
  await pass(60);
  expect(panel()).toHaveTextContent("Step 1 of 8");
  expect(page()).not.toHaveTextContent(UNFOLLOWED);
});

test.each([
  ["comes", savedPlan({ ...saved(1), scale: "2" }), "2", FOLLOWED],
  ["fails", refuse(503, "Too busy."), "1", UNFOLLOWED],
])(
  "Cook and then a time are one cook when the plan %s",
  async (_, reply, scale, words) => {
    const slow = held();
    const { sent, world } = await kitchen({
      routes: {
        "GET /recipes/r1/cooking-plan": slow.route,
        "POST /cook-sessions": (body: { scale: string }) => {
          const reused = world.cooks.length > 0;
          return starts({ world }, at(1, {}, body.scale), { reused });
        },
      },
    });
    await pass(3);
    await press("Cook");
    fireEvent.click(time("8 minutes"));
    await slow.answer(reply);
    await pass(0.1);
    expect(sent().map(({ body }) => [body.scale, !!body.timer])).toEqual([
      [scale, false],
      [scale, true],
    ]);
    expect(page()).toHaveTextContent(words);
    expect(page()).not.toHaveTextContent("Already cooking");
  },
);

test("a page that is left while Cook waits starts nothing", async () => {
  const { sent, slow } = await slowPlan();
  await press("Cook");
  cleanup();
  await slow.answer(savedPlan(saved(1)));
  await pass(10);
  expect(sent()).toEqual([]);
});

test("a cook that someone else starts while Cook waits is the only one", async () => {
  const slow = held();
  const theirs = at(4, { started_by: "sam" });
  const { sent, world } = await kitchen({
    routes: {
      "GET /recipes/r1/cooking-plan": slow.route,
      // The server gives the cook that runs.
      "POST /cook-sessions": () => {
        world.cooks = [theirs];
        return { ...readCook(theirs), reused: true, timer_id: null };
      },
    },
  });
  await pass(3);
  await press("Cook");
  await slow.answer(savedPlan({ ...saved(1), scale: "2" }));
  await pass(0.1);
  expect(sent()).toHaveLength(1);
  expect(page()).toHaveTextContent(
    "Already cooking for 4 servings, started by sam",
  );
  expect(page()).not.toHaveTextContent(FOLLOWED);
  // The page goes to that cook.
  expect(page()).not.toHaveTextContent("You are cooking for");
});

test("the choices saved for 16 servings, opened from a dinner planned for 8", async () => {
  const { sent } = household({ plan: { ...saved(1), scale: "4" } });
  await openPage(undefined, {}, { id: "p1", scale: "2" });
  await pass(0.1);
  expect(page()).toHaveTextContent("8 servings");
  await press("Cook");
  expect(sent()[0].body).toMatchObject({
    ...{ planned_meal_id: "p1", scale: "2" },
    plan: { version: 1, base_revision: "rev1" },
  });
});

test("choices that another device changed", async () => {
  const { sent, world } = await kitchen({
    plan: saved(1),
    routes: {
      "POST /cook-sessions": (body: { plan: { version: number } }) =>
        body.plan.version === 2
          ? starts({ world }, at(1))
          : refuse(409, { code: "cooking_plan_changed", version: 2 }),
    },
  });
  world.plan = saved(2);
  await press("Cook");
  expect(page()).toHaveTextContent(
    "Nothing started. Your saved choices had changed. This page loads them as they are now. Look, and press Cook again.",
  );
  await pass(0.5);
  expect(panel()).toBeNull();
  await press("Cook");
  expect(plans(sent())).toEqual([
    { version: 1, base_revision: "rev1" },
    { version: 2, base_revision: "rev1" },
  ]);
  expect(panel()).toHaveTextContent("Step 1 of 8");
});

test("a double tap on Cook starts no choices that nobody has seen", async () => {
  const { sent, world } = await kitchen({
    plan: saved(1),
    routes: {
      "POST /cook-sessions": (body: { plan: { version: number } }) =>
        body.plan.version === 2
          ? starts({ world }, at(1))
          : refuse(409, { code: "cooking_plan_changed", version: 2 }),
    },
  });
  world.plan = saved(2);
  await press("Cook");
  await pass(0.2);
  await press("Cook");
  await pass(2);
  const old = { version: 1, base_revision: "rev1" };
  expect(plans(sent())).toEqual([old, old]);
  expect(panel()).toBeNull();
  await press("Cook");
  expect(panel()).toHaveTextContent("Step 1 of 8");
});

test("Cook counts again before the list of cooks has answered a refusal", async () => {
  const list = held();
  const second = held();
  let slow = false;
  const { sent, world } = await kitchen({
    plan: saved(1),
    routes: {
      "GET /cook-sessions": () =>
        slow
          ? list.route({})
          : {
              cook_sessions: world.cooks,
              read_at: new Date().toISOString(),
            },
      "POST /cook-sessions": (body: { plan: { version: number } }) => {
        if (body.plan.version === 2) return second.route(body);
        slow = true;
        return refuse(409, { code: "cooking_plan_changed", version: 2 });
      },
    },
  });
  world.plan = saved(2);
  await press("Cook");
  expect(page()).toHaveTextContent("Look, and press Cook again.");
  await pass(0.5);
  await press("Cook");
  expect(plans(sent())).toEqual([
    { version: 1, base_revision: "rev1" },
    { version: 2, base_revision: "rev1" },
  ]);
  // The first press ends now, and the second one is still on its way.
  slow = false;
  await list.answer({ cook_sessions: [], read_at: new Date().toISOString() });
  await pass(2);
  fireEvent.click(button("Starting…"));
  await pass(0.1);
  expect(sent()).toHaveLength(2);
  await second.answer(() => starts({ world }, at(1)));
  await pass(0.1);
  expect(panel()).toHaveTextContent("Step 1 of 8");
});

test("choices that another device made for a newer recipe load that recipe too", async () => {
  const onReload = vi.fn();
  const { world } = await kitchen(
    {
      plan: saved(1),
      routes: {
        "POST /cook-sessions": refuse(409, { code: "cooking_plan_changed" }),
      },
    },
    { onReload },
  );
  expect(onReload).not.toHaveBeenCalled();
  world.plan = { ...saved(2), revision_id: "rev2", current_revision: "rev2" };
  await press("Cook");
  await pass(0.5);
  expect(onReload).toHaveBeenCalledOnce();
});

test("a recipe that was edited since the page showed it", async () => {
  const onReload = vi.fn();
  const { sent } = await kitchen(
    {
      plan: saved(1),
      routes: {
        "POST /cook-sessions": refuse(409, { code: "recipe_changed" }),
      },
    },
    { onReload },
  );
  await press("Cook");
  expect(page()).toHaveTextContent(
    "Nothing started. Someone changed the recipe.",
  );
  await pass(0.5);
  expect(onReload).toHaveBeenCalledOnce();
  expect(sent()).toHaveLength(1);
});

test("a Cook without an answer goes out as it was, beside newer choices too", async () => {
  let arrived = false;
  const { sent, world } = await kitchen({
    plan: saved(1),
    routes: {
      "POST /cook-sessions": () =>
        arrived ? starts({ world }, at(1)) : lost(),
    },
  });
  await press("Cook");
  expect(page()).toHaveTextContent("No answer came");
  world.plan = saved(2);
  cleanup();
  await openPage();
  arrived = true;
  await press("Cook");
  expect(sent()).toHaveLength(2);
  expect(sent()[1].body).toEqual(sent()[0].body);
  expect(panel()).toHaveTextContent("Step 1 of 8");
});

test("a Cook that never arrived starts with the choices on the page now", async () => {
  let there = false;
  const { sent, world } = await kitchen({
    plan: saved(1),
    routes: {
      "POST /cook-sessions": (body: { plan: { version: number } }) => {
        if (!there) return lost();
        return body.plan.version === 2
          ? starts({ world }, at(1))
          : refuse(409, { code: "cooking_plan_changed", version: 2 });
      },
    },
  });
  await press("Cook");
  world.plan = saved(2);
  cleanup();
  await openPage();
  there = true;
  await press("Cook");
  expect(
    plans(sent()).map((plan) => (plan as { version: number }).version),
  ).toEqual([1, 1, 2]);
  const keys = sent().map(({ body }) => body.operation_id);
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
  expect(panel()).toHaveTextContent("Step 1 of 8");
});

test("the servings of the cook, and one press back to them", async () => {
  const { calls } = await kitchen({ cooks: [at(4, {}, "1")] });
  expect(page()).not.toHaveTextContent("You are cooking for");
  await press("More servings");
  expect(page()).toHaveTextContent("You are cooking for 4 servings.");
  // The step is still for what is cooked.
  expect(panel()).toHaveTextContent("Step 4 of 8");
  await press("Back to 4 servings");
  expect(page()).not.toHaveTextContent("You are cooking for");
  expect(
    calls.filter(({ path, method }) => {
      return method !== "GET" && path !== "/meals/preview";
    }),
  ).toEqual([]);
});

test("the page opens at the servings of the cook", async () => {
  await kitchen({ cooks: [at(4, {}, "2")] });
  expect(page()).toHaveTextContent("8 servings");
  expect(page()).not.toHaveTextContent("From your cooking plan");
});

test("a recipe that changed since", async () => {
  const earlier: Document = curryDocument();
  earlier.steps = earlier.steps.filter(({ id }) => id !== "step2");
  const part = partAt(earlier, 3, { revision_id: "rev0" });
  const { sent } = await kitchen({
    cooks: [listedCook({ parts: [part] })],
    pinned: (cook) => readCook(cook, { curry: earlier }),
  });
  expect(page()).toHaveTextContent(
    "This recipe changed after cooking started. The cook follows the earlier one, for 4 servings",
  );
  expect(
    screen.getByRole("link", { name: "Open the earlier one" }),
  ).toHaveAttribute("href", "/cooking/c1");
  expect(screen.queryByRole("button", { name: "Go to step 2" })).toBeNull();
  expect(within(list()).getAllByRole("listitem")[1]).toHaveTextContent(
    "The recipe that you are cooking does not have this step.",
  );
  expect(button("Go to step 3")).toBeVisible();
  expect(sent()).toEqual([]);
});

test("a change of the servings leaves those of the cook", async () => {
  const { document } = curryRecipe();
  const recipe = curryRecipe({ document: { ...document, servings: 6 } });
  const part = partAt(curryDocument(), 4, { revision_id: "rev0" });
  const cook = listedCook({ parts: [part] });
  const { world } = await kitchen({ cooks: [cook], recipe });
  expect(page()).toHaveTextContent(
    "The cook follows the earlier one, for 4 servings",
  );
  expect(page()).toHaveTextContent("6 servings");
  // A press that goes on with it takes no servings of another revision over.
  cleanup();
  const made = await kitchen({
    recipe,
    routes: {
      "POST /cook-sessions": () => {
        made.world.cooks = [cook];
        return { ...readCook(cook), reused: true, timer_id: null };
      },
    },
  });
  await press("Cook");
  expect(page()).toHaveTextContent("Already cooking, started by sam");
  expect(page()).not.toHaveTextContent("Already cooking for");
  expect(world.cooks).toHaveLength(1);
});

test("a time of a recipe with a linked one", async () => {
  const { document } = curryRecipe();
  const uses = [
    { id: "u", label: "Sauce", recipe_id: "r2", value: "100", unit: "g" },
  ];
  const recipe = curryRecipe({
    document: { ...document, components: uses } as unknown as Document,
  });
  const sauce = partAt(curryDocument(), 1, {
    ...{ scope_id: "sauce", batch_id: "sauce", recipe_id: "r2" },
    title: "Sauce",
  });
  const cook = listedCook({ parts: [partAt(curryDocument(), 4), sauce] });
  const made = await kitchen({
    recipe,
    routes: { "POST /cook-sessions": () => starts(made, cook) },
  });
  fireEvent.click(time("8 minutes"));
  await pass(0.3);
  // It names its part, and the second tap is the same one.
  fireEvent.click(time("8 minutes"));
  await pass(0.3);
  expect(made.sent()).toHaveLength(1);
  expect(made.sent()[0].body.timer).toMatchObject({
    label: "Cook onion · " + document.title,
  });
});

test("two quick taps on a time of a step that the cook lacks", async () => {
  const earlier: Document = curryDocument();
  earlier.steps = earlier.steps.filter(({ id }) => id !== "step4");
  const part = partAt(earlier, 1, { revision_id: "rev0" });
  const cook = listedCook({ parts: [part] });
  const made = await kitchen({
    pinned: (each) => readCook(each, { curry: earlier }),
    routes: { "POST /cook-sessions": () => starts(made, cook) },
  });
  fireEvent.click(time("8 minutes"));
  await pass(0.3);
  fireEvent.click(time("8 minutes"));
  await pass(0.3);
  expect(made.sent()).toHaveLength(1);
});

test("a time tapped just after the cook left the page", async () => {
  const { world, sent } = await kitchen({ cooks: [at(4)] });
  world.cooks = [];
  world.state.c1 = "completed";
  await pass(3);
  expect(panel()).toBeNull();
  fireEvent.click(time("8 minutes"));
  await pass(0.1);
  expect(sent()).toEqual([]);
  expect(page()).toHaveTextContent("This cook has ended. No timer started.");
  await pass(1);
  fireEvent.click(time("8 minutes"));
  await pass(0.1);
  expect(sent()).toHaveLength(1);
});

test("a page left open is read again for a newer cook", async () => {
  const onReload = vi.fn();
  const { world } = await kitchen({}, { onReload });
  world.recipe = { ...curryRecipe(), revision_id: "rev2" };
  const part = partAt(curryDocument(), 1, { revision_id: "rev2" });
  world.cooks = [listedCook({ parts: [part] })];
  await pass(3.1);
  expect(onReload).toHaveBeenCalledTimes(1);
  expect(page()).not.toHaveTextContent("earlier one");
});

test("a newer recipe is asked for again when the server hangs", async () => {
  const onReload = vi.fn();
  const newer = { ...curryRecipe(), revision_id: "rev2" };
  const { world } = await kitchen(
    { routes: { "GET /recipes/r1": inTurn(held().route, newer) } },
    { onReload },
  );
  const part = partAt(curryDocument(), 1, { revision_id: "rev2" });
  world.cooks = [listedCook({ parts: [part] })];
  await pass(3.1);
  await pass(ANSWER_MS / 1000);
  expect(onReload).not.toHaveBeenCalled();
  await pass(5.1);
  expect(onReload).toHaveBeenCalledTimes(1);
});

const NOT_READ =
  "What this cook uses is not loaded yet, so the amounts here can differ.";
/** A cook for 5 of a recipe for 4. */
const forFive = () => at(2, {}, "5/4");

test.each([
  ["hangs", () => held().route, ANSWER_MS / 1000],
  ["fails", () => refuse(503, "Too busy"), 0],
])(
  "the pinned cook is asked for again when the server %s",
  async (_, first, cut) => {
    const cook = forFive();
    const { calls } = await kitchen({
      cooks: [cook],
      routes: { "GET /cook-sessions/c1": inTurn(first(), readCook(cook)) },
    });
    const reads = () =>
      calls.filter(({ path }) => path === "/cook-sessions/c1").length;
    await pass(2);
    // The buttons are there, and so is the sentence.
    expect(button("More servings")).toBeVisible();
    expect(page()).toHaveTextContent(NOT_READ);
    expect(page()).toHaveTextContent("4 servings");
    expect(reads()).toBe(1);
    await pass(cut + 5.1);
    expect(reads()).toBe(2);
    expect(page()).not.toHaveTextContent(NOT_READ);
    expect(page()).toHaveTextContent("5 servings");
  },
);

test("servings that were picked before the pinned cook came stay", async () => {
  const cook = forFive();
  await kitchen({
    cooks: [cook],
    routes: {
      "GET /cook-sessions/c1": inTurn(refuse(503, "Busy"), readCook(cook)),
    },
  });
  await press("More servings");
  await press("More servings");
  await pass(5.1);
  expect(page()).not.toHaveTextContent(NOT_READ);
  expect(page()).toHaveTextContent("6 servings");
  expect(button("Back to 5 servings")).toBeVisible();
});

test.each([401, 404])("a refusal with %i is not asked again", async (code) => {
  const { calls } = await kitchen({
    cooks: [at(2)],
    routes: { "GET /cook-sessions/c1": refuse(code, "No") },
  });
  await pass(30);
  const reads = calls.filter(({ path }) => path === "/cook-sessions/c1");
  expect(reads).toHaveLength(1);
});

test("the asking stops with the cook, and with the page", async () => {
  const { world, calls } = await kitchen({
    cooks: [at(2)],
    routes: { "GET /cook-sessions/c1": refuse(503, "Busy") },
  });
  const reads = () =>
    calls.filter(({ path }) => path === "/cook-sessions/c1").length;
  await pass(5.1);
  expect(reads()).toBe(2);
  world.cooks = [];
  // Whether it was finished is asked once, by another part of the page.
  await pass(4);
  const then = reads();
  expect(page()).not.toHaveTextContent(NOT_READ);
  await pass(30);
  expect(reads()).toBe(then);
  world.cooks = [at(2)];
  await pass(4);
  expect(page()).toHaveTextContent(NOT_READ);
  cleanup();
  const left = reads();
  await pass(30);
  expect(reads()).toBe(left);
});

test("a read that was cut off changes nothing later", async () => {
  const cook = forFive();
  const slow = held();
  await kitchen({
    cooks: [cook],
    routes: { "GET /cook-sessions/c1": inTurn(slow.route, readCook(cook)) },
  });
  await pass(ANSWER_MS / 1000 + 5.1);
  expect(page()).toHaveTextContent("5 servings");
  await slow.answer(readCook(at(7, {}, "2")));
  await pass(1);
  expect(page()).toHaveTextContent("5 servings");
  expect(panel()).toHaveTextContent("Step 2 of 8");
});

test("a later read that hangs says nothing", async () => {
  const cook = at(2);
  const { world } = await kitchen({
    cooks: [cook],
    routes: { "GET /cook-sessions/c1": inTurn(readCook(cook), held().route) },
  });
  world.cooks = [{ ...at(3), version: cook.version + 1 }];
  await pass(30);
  expect(page()).not.toHaveTextContent(NOT_READ);
});

test("a cook that just began says nothing of its read, unless that takes long", async () => {
  const slow = held();
  await kitchen({ routes: { "GET /cook-sessions/c1": slow.route } });
  await press("Cook");
  await pass(1);
  expect(panel()).not.toBeNull();
  expect(page()).not.toHaveTextContent(NOT_READ);
  await pass(1.5);
  expect(page()).toHaveTextContent(NOT_READ);
});

test("the same soup twice", async () => {
  const pot = (scope_id: string, step: number) =>
    partAt(curryDocument(), step, { scope_id, dish_id: scope_id });
  const { sent } = await kitchen({
    cooks: [listedCook({ parts: [pot("a", 4), pot("b", 6)] })],
  });
  expect(list()).toHaveTextContent("For Curry, 1 of 2");
  const second = within(panel()!).getByRole("group", { name: "Curry, 2 of 2" });
  fireEvent.click(time("25-30 minutes", second));
  await pass(0.1);
  expect(sent()[0].body).toMatchObject({
    label: "Simmer sauce · Curry, 2 of 2",
    step: { scope_id: "b", step_id: "step6" },
  });
});

test("oil for butter", async () => {
  const cook = at(2);
  const pinned = (each: Cook) => {
    const read = readCook(each);
    const [dish] = read.snapshot.dishes as unknown as Array<{
      requirements: object[];
    }>;
    dish.requirements = [
      {
        ...{ id: "q", ingredient_id: "oil", food: "butter", display: "30 g" },
        ...{ included: true, scale_factor: "1", choices: [{ id: "a" }] },
        selection: {
          ...{ choice_id: "a", substitute: "butter", scale_mode: "normal" },
          substitution_factor: "1",
        },
      },
    ];
    return read;
  };
  await kitchen({ cooks: [cook], pinned });
  expect(panel()).toHaveTextContent("Heat the oil.");
  expect(panel()).toHaveTextContent("30 g butter (substitute) in all");
});

test("adding to Shopping asks for the foods of the cook, also when it is sent again", async () => {
  const lacks = summaryOf({
    ...{ revision_id: "rev1", status: "missing", missing_count: 1 },
    missing: [{ food_id: "f-oil", name: "Olive oil", lines: [] }],
  });
  const pinned = (each: Cook) => {
    const read = readCook(each);
    const [dish] = read.snapshot.dishes as unknown as Array<{
      requirements: object[];
      selections: object;
    }>;
    const food = each.id === "c1" ? "oil" : "butter";
    dish.requirements = [
      {
        ...{ id: "fat", ingredient_id: "oil", food, display: "30 g" },
        ...{ included: true, scale_factor: "1" },
        choices: [{ id: "butter" }, { id: "oil" }],
        selection: { choice_id: food },
      },
    ];
    // Stock picked it, and this cook has it now.
    dish.selections = { fat: { choice_id: food, explicit: false } };
    return read;
  };
  const { world, calls } = await kitchen({
    ...{ cooks: [at(2)], pinned, plan: saved(1) },
    routes: {
      "GET /recipe-summaries/r1?scale=1&cook_session_id=c1": lacks,
      "GET /recipe-summaries/r1?scale=1&cook_session_id=c2": lacks,
      "POST /shopping-list/recipes": lost,
    },
  });
  const added = () =>
    calls.filter(({ path }) => path === "/shopping-list/recipes");
  await press("Add to Shopping");
  expect(added()[0].body.recipes).toEqual([
    {
      ...{ recipe_id: "r1", scale: "1", component_choices: [] },
      selections: { fat: { choice_id: "oil", explicit: true } },
    },
  ]);
  await press("Try again");
  expect(added()[1].body).toEqual(added()[0].body);
  // Another cook has other foods, so a press then is about those.
  world.cooks = [at(2, { id: "c2" })];
  await pass(60);
  await press("Add to Shopping");
  expect(added()[2].body.operation_id).not.toBe(added()[0].body.operation_id);
  expect(added()[2].body.recipes).toMatchObject([
    { selections: { fat: { choice_id: "butter" } } },
  ]);
});

test("each state while the page opens", async () => {
  const slow = held();
  household({ routes: { "GET /cook-sessions": slow.route } });
  await openPage();
  // Nobody knows yet whether the button is Cook or Finish.
  expect(page()).toHaveClass("controls-later");
  await pass(2);
  expect(page()).not.toHaveClass("controls-later");
  await slow.answer({
    cook_sessions: [at(4)],
    read_at: new Date().toISOString(),
  });
  await pass(0.1);
  expect(button("Finish")).toBeVisible();
});

test("a cook that ended elsewhere", async () => {
  const { world } = await kitchen({ cooks: [at(4, { timers: [timerOf()] })] });
  world.cooks = [];
  world.state.c1 = "completed";
  await pass(3.1);
  expect(panel()).toBeNull();
  expect(page()).toHaveTextContent("This cook was finished elsewhere");
  expect(button("Cook")).toBeVisible();
  // An Undo brings it back.
  world.cooks = [at(4, { version: 2 })];
  world.state.c1 = "active";
  await pass(3.1);
  expect(page()).not.toHaveTextContent("elsewhere");
  expect(panel()).toHaveTextContent("Step 4 of 8");
  world.cooks = [];
  world.state.c1 = "abandoned";
  await pass(3.1);
  expect(page()).toHaveTextContent("This cook was dropped elsewhere");
});

test("a forgotten cook leaves the page for a new one", async () => {
  await kitchen({ cooks: [at(4, { forgotten: true })] });
  expect(panel()).toBeNull();
  expect(button("Cook")).toBeVisible();
});
