/** Meals in the app, with a server that keeps the plans and a clock that tests move. */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, vi } from "vitest";
import type { Reply } from "../api";
import { curryDocument, listedCook, partAt } from "../cooking/cooking.fixture";
import type { Cook } from "../cooking/cooks";
import { planFrom } from "../cooking/planned";
import { CookingProvider } from "../cooking/useCooking";
import { ALWAYS, refuse } from "../fakeServer";
import { forgetMealDrafts } from "../mealDrafts";
import { ModeContext } from "../mode";
import { Meals } from "../pages/Meals";
import { SavedMeals } from "../pages/SavedMeals";
import { useVisit, VisitProvider } from "../pages/visit";
import { Toaster } from "../parts/Toast";
import { cardOf } from "../recipes.fixture";
import { summaryOf } from "../recipePage.fixture";
import type { ShownRecipe } from "../recipes/words";
import { EditsProvider } from "../shopping/EditsProvider";
import { ShoppingListProvider } from "../shopping/ShoppingList";
import { SignOutContext } from "../usePanelRequest";
import type { NewPlan } from "./jobs";
import { PlansProvider } from "./Plans";
import { SLOTS, type Lacks, type Plan } from "./planWords";
import type { Idea } from "./useIdeas";

type Body = Record<string, unknown>;
type Sent = { method: string; path: string; body: Body };
/** Today is Wednesday, at noon. */
export const TODAY = "2026-12-23";
export const on = (day: number) => `2026-12-${day}`;

export const recipeOf = (
  title: string,
  over: Partial<ShownRecipe> = {},
): ShownRecipe => ({
  ...summaryOf({
    ...{ id: title.toLowerCase().replace(/ /g, "-"), title },
    revision_id: title + "-rev",
  }),
  ...over,
});
export const ideaOf = (
  title: string,
  {
    label = "Use it up",
    reasons = ["You have everything"],
    ...over
  }: { label?: string; reasons?: string[] } & Partial<ShownRecipe> = {},
): Idea => ({
  ...{ kind: "use_it_up", label, reasons },
  recipe: recipeOf(title, over),
});
let next = 0;
export const planOf = (over: Partial<Plan> = {}): Plan => ({
  ...{ id: "plan" + ++next, version: 1, planned_on: TODAY, slot: "dinner" },
  ...{ kind: "cook", status: "planned", archived: false },
  ...{ recipe_id: "soup", meal_id: null, title: "Soup" },
  ...{ scale: "1", portions: null, leftover_of_id: null },
  ...{ cook_session_id: null, cook_record_id: null },
  ...over,
});
export const lacksOf = (plan: Plan, over: Partial<Lacks> = {}): Lacks => ({
  ...{ planned_meal_id: plan.id, planned_on: plan.planned_on },
  ...{ title: plan.title, status: "ready", food_count: 4 },
  ...{ missing: [], missing_count: 0, unsure: [], unsure_count: 0 },
  ...{ problem: null, reason: null },
  ...over,
});
export const missing = (...names: string[]) => ({
  status: "missing" as const,
  missing: names.map((name) => ({ food_id: name, name })),
  missing_count: names.length,
});

type Meal = Reply<"OpenedMeal">;
type Dish = Partial<Meal["dishes"][number]>;
export const mealOf = (
  name: string,
  dishes: Dish[],
  multiplier = "1",
): Meal => ({
  ...{ id: name.toLowerCase().replace(/ /g, "-"), name, multiplier },
  ...{ version: 1, ready: true },
  dishes: dishes.map((dish, i) => ({
    ...{ id: "dish" + i, included: true, factor: "1", effective_factor: "1" },
    ...{ recipe_id: "soup", revision_id: "Soup-rev", selections: {} },
    ...{ component_choices: [], current: null, reviewed: null, flags: [] },
    ...{ requirements: [], incompatible: [], incompatible_components: [] },
    ...dish,
  })),
});
/** A cook of one recipe, as every read lists it. */
export const cookOf = (
  id: string,
  recipe_id: string,
  over: Partial<Cook> = {},
) =>
  listedCook({
    ...{ id, parts: [partAt(curryDocument(), 1, { recipe_id })] },
    ...over,
  });

/**
 * What the server holds. A test changes `world` as another device would. An `operation_id` that was
 * seen gets its first reply again. `routes` take over any request, by its path without a query.
 */
export function kitchen({
  plans = [] as Plan[],
  recipes = ["Soup", "Curry", "Pasta", "Tacos"].map((title) => recipeOf(title)),
  ideas = [] as Idea[],
  meals = [] as Meal[],
  cooks = [] as Cook[],
  lacks = [] as Lacks[],
  dinner = "18:30" as string | null,
  routes = {} as Record<string, (body: Body) => unknown>,
} = {}) {
  const world = { plans, recipes, ideas, meals, cooks, lacks, dinner, routes };
  const calls: Sent[] = [];
  const receipts = new Map<string, unknown>();
  /** Requests whose reply gets lost, and requests that never arrive. */
  const faults: Array<{ match: string; arrives: boolean }> = [];
  const holding: Array<{ match: string; free: Promise<void> }> = [];

  const titleOf = ({ recipe_id, meal_id }: Partial<NewPlan>) =>
    world.recipes.find(({ id }) => id === recipe_id)?.title ??
    world.meals.find(({ id }) => id === meal_id)?.name;
  const order = (a: Plan, b: Plan) =>
    a.planned_on.localeCompare(b.planned_on) ||
    SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot);
  function put(plan: Plan, position?: number | null) {
    const rest = world.plans.filter(({ id }) => id !== plan.id);
    const beside = rest.filter((each) => !order(each, plan));
    beside.splice(position ?? beside.length, 0, plan);
    world.plans = [...rest.filter((each) => order(each, plan)), ...beside].sort(
      order,
    );
    return plan;
  }
  function save(method: string, id: string, body: Body): unknown {
    const { version, position, ...rest } = body;
    const fields = Object.fromEntries(
      Object.entries(rest).filter(([name]) => name !== "operation_id"),
    ) as Partial<Plan>;
    if (method === "POST") {
      const title = titleOf(fields);
      if (!title) return refuse(404, "No such recipe");
      return put(planOf({ scale: null, ...fields, title }), position as number);
    }
    const now = world.plans.find((plan) => plan.id === id);
    if (!now) return refuse(410, "This planned meal was removed");
    if (now.version !== version)
      return refuse(409, {
        ...{ code: "planned_meal_changed", version: now.version },
        message: "This planned meal changed",
      });
    if (method === "DELETE") {
      world.plans = world.plans.filter((plan) => plan.id !== id);
      return { id, deleted: true };
    }
    const plan = { ...now, ...fields, version: now.version + 1 };
    if (position === undefined && !order(plan, now)) {
      world.plans = world.plans.map((each) => (each.id === id ? plan : each));
      return plan;
    }
    return put(plan, position as number);
  }

  /** A plan that cooks already, or a cook of the recipe without a plan, goes on. */
  function startCook({ recipe_id, planned_meal_id }: Body) {
    const plan = world.plans.find(({ id }) => id === planned_meal_id);
    if (planned_meal_id && (!plan || plan.status === "cooked"))
      return refuse(plan ? 409 : 404, {
        ...{ code: plan ? "wrong_state" : "not_found" },
        message: "This planned meal is not to cook",
      });
    const own = new Set(world.plans.map((each) => each.cook_session_id));
    const going = world.cooks.find(({ id, parts }) =>
      plan?.cook_session_id
        ? id === plan.cook_session_id
        : parts[0].recipe_id === recipe_id && (!plan || !own.has(id)),
    );
    const cook =
      going ??
      cookOf("cook" + ++next, String(recipe_id), { started_by: "alice" });
    if (!going) world.cooks = [cook, ...world.cooks];
    if (plan && plan.status === "planned")
      put({
        ...{ ...plan, status: "cooking", cook_session_id: cook.id },
        version: plan.version + 1,
      });
    return { id: cook.id, version: 1, reused: !!going };
  }
  const once = (body: Body, act: () => unknown) => {
    const operation = body.operation_id as string;
    if (!receipts.has(operation)) {
      const reply = act();
      if (reply instanceof Response) return reply;
      receipts.set(operation, reply);
    }
    return receipts.get(operation);
  };

  function answer(method: string, url: string, body: Body): unknown {
    const [path, query] = url.split("?");
    const asked = new URLSearchParams(query);
    const key = method + " " + path;
    const own = world.routes[key];
    if (own) return own(body);
    if (key === "GET /preferences/household")
      return { version: 0, dinner_at: world.dinner };
    if (key in ALWAYS && key !== "GET /cook-sessions") return ALWAYS[key];
    const [, kind, id] = path.split("/");
    const one = <T extends { id: string }>(all: T[]) =>
      all.find((each) => each.id === id) ?? refuse(404, "Not found");
    switch (`${method} /${kind}`) {
      case "GET /planned-meals":
        return id
          ? one(world.plans)
          : {
              planned_meals: world.plans.filter(
                ({ planned_on }) =>
                  planned_on >= asked.get("start_on")! &&
                  planned_on <= asked.get("end_on")!,
              ),
            };
      case "POST /planned-meals":
      case "PATCH /planned-meals":
      case "DELETE /planned-meals":
        return once(body, () => save(method, id, body));
      case "POST /cook-sessions":
        return once(body, () => startCook(body));
      case "GET /cook-sessions":
        return { cook_sessions: world.cooks };
      case "POST /shopping-list":
        return once(body, () => (path.endsWith("/undo") ? {} : { items: [] }));
      case "GET /dinner-ideas": {
        const planned = new Set(world.plans.map(({ recipe_id }) => recipe_id));
        return {
          ideas:
            asked.get("planned_on") === TODAY
              ? world.ideas
              : world.ideas.filter(({ recipe }) => !planned.has(recipe.id)),
        };
      }
      case "GET /recipe-cards":
        return { recipes: world.recipes.map(cardOf) };
      case "GET /recipe-summaries":
        return id ? one(world.recipes) : { recipes: world.recipes };
      case "GET /recipes":
        return { recipes: world.recipes };
      case "GET /meals":
        return id
          ? one(world.meals)
          : {
              meals: world.meals.map(({ id, name, version, dishes }) => ({
                ...{ id, name, version, dish_count: dishes.length },
              })),
            };
      case "GET /shopping-offers":
        return {
          ...{ usual: [], buy_soon: [], buy_too: [], buy_too_truncated: false },
          week: world.lacks,
        };
      default:
        return refuse(500, `Unexpected request ${method} ${url}`);
    }
  }
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const { method = "GET", body: text } = init;
    const path = url.replace(/^\/api/, "");
    const body = text ? (JSON.parse(String(text)) as Body) : {};
    calls.push({ method, path, body });
    const is = ({ match }: { match: string }) =>
      `${method} ${path}`.startsWith(match);
    const at = faults.findIndex(is);
    const [fault] = at < 0 ? [] : faults.splice(at, 1);
    if (fault && !fault.arrives) throw new TypeError("Failed to fetch");
    const reply = await answer(method, path, body);
    if (fault) throw new TypeError("Failed to fetch");
    await holding.find(is)?.free;
    return reply instanceof Response
      ? reply
      : new Response(JSON.stringify(reply));
  });
  return {
    world,
    put,
    /** The next request like this arrives, and its reply never does. */
    loseReply: (match: string) => faults.push({ match, arrives: true }),
    /** The next request like this never arrives. */
    loseRequest: (match: string) => faults.push({ match, arrives: false }),
    /** Keeps such replies back until the test lets them go. The server has already done it. */
    hold(match: string) {
      let go!: () => void;
      const held = { match, free: new Promise<void>((free) => (go = free)) };
      holding.push(held);
      return async () => {
        holding.splice(holding.indexOf(held), 1);
        go();
        await pass(0.05);
      };
    },
    /** What was asked so, such as "GET /dinner-ideas". */
    asked: (match: string) =>
      calls.filter(({ method, path }) => `${method} ${path}`.startsWith(match)),
    /** All that saves something. */
    writes: () => calls.filter(({ method }) => method !== "GET"),
  };
}

const Address = () => {
  const { pathname, search, state } = useLocation();
  const [, , recipe = ""] = pathname.split("/");
  return (
    <>
      <output aria-label="Address">{pathname + search}</output>
      <output aria-label="Cook is for">{planFrom(state, recipe)?.id}</output>
    </>
  );
};
export const address = () => screen.getByLabelText("Address").textContent;
/** The plan that Cook on the open recipe page is for, or nothing. */
export const cookIsFor = () => screen.getByLabelText("Cook is for").textContent;

/** The card of a server that nobody can reach, as the frame of the app shows it. */
const CutOff = () => {
  const { cutOff, lookAgain } = useVisit();
  return cutOff && <button onClick={lookAgain}>Retry connection</button>;
};
export const cutOff = () =>
  screen.queryByRole("button", { name: "Retry connection", hidden: true });
/** A route of a server that nobody can reach. */
export const unreachable = () => {
  throw new TypeError("Failed to fetch");
};

/** Opens Meals once everything has answered. */
export async function open(at = "/meals") {
  const view = render(
    <MemoryRouter
      initialEntries={[at]}
      future={{ v7_startTransition: false, v7_relativeSplatPath: true }}
    >
      <SignOutContext.Provider value={vi.fn()}>
        <VisitProvider signOut={vi.fn()}>
          <ModeContext.Provider value={{ dev: false, waiting: false }}>
            <CookingProvider>
              <ShoppingListProvider>
                <EditsProvider>
                  <PlansProvider>
                    <Routes>
                      <Route path="/meals" element={<Meals />} />
                      <Route path="/meals/saved" element={<SavedMeals />} />
                      <Route path="/meals/:id" element={<SavedMeals />} />
                      <Route path="*" element={<p>Another page</p>} />
                    </Routes>
                    <Address />
                    <CutOff />
                    <Toaster />
                  </PlansProvider>
                </EditsProvider>
              </ShoppingListProvider>
            </CookingProvider>
          </ModeContext.Provider>
        </VisitProvider>
      </SignOutContext.Provider>
    </MemoryRouter>,
  );
  await pass(0.1);
  return view;
}

/** Moves the clock and lets everything answer. A minute goes by in steps, because React draws after each. */
export async function pass(seconds: number) {
  const step = seconds > 60 ? seconds : 0.5;
  for (let left = seconds; left > 0; left -= step)
    await act(() =>
      vi.advanceTimersByTimeAsync(Math.round(Math.min(left, step) * 1000)),
    );
}
export async function press(
  name: string | RegExp,
  inside: HTMLElement = document.body,
) {
  fireEvent.click(within(inside).getByRole("button", { name }));
  await pass(0.05);
}
export async function follow(name: string) {
  fireEvent.click(screen.getByRole("link", { name }));
  await pass(0.1);
}
/** A row of the week, by its heading. */
export const day = (name: string) =>
  screen.getByRole("heading", { level: 3, name }).closest("li")!;
/** Opens “…” of a plan, and presses an entry. */
export async function choose(plan: RegExp, entry: string) {
  await press(plan);
  fireEvent.click(screen.getByRole("menuitem", { name: entry }));
  await pass(0.3);
}
export const connection = async (online: boolean) => {
  vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(online);
  fireEvent(window, new Event(online ? "online" : "offline"));
  await pass(0.05);
};
export const visibility = async (state: "visible" | "hidden") => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  fireEvent(document, new Event("visibilitychange"));
  await pass(0.05);
};

const motion = { reduced: false, tell: new Set<() => void>() };
/** Whether the device asks for reduced motion, also while the page is open. */
export function reduceMotion(reduced: boolean) {
  motion.reduced = reduced;
  act(() => motion.tell.forEach((tell) => tell()));
}
beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 23, 12, 0) });
  forgetMealDrafts();
  motion.reduced = false;
  motion.tell.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return query.includes("reduced-motion") && motion.reduced;
    },
    addEventListener: (_: string, tell: () => void) => motion.tell.add(tell),
    removeEventListener: (_: string, tell: () => void) =>
      motion.tell.delete(tell),
  }));
});
afterEach(async () => {
  // A finger that went up is forgotten by a timer.
  await pass(1.1);
  vi.useRealTimers();
  vi.restoreAllMocks();
});
