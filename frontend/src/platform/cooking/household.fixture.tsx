/** The app around the page of a curry, with a household that cooks and a clock that tests move. */
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, type Location } from "react-router-dom";
import { vi } from "vitest";
import type { Recipe } from "../api";
import { serve } from "../fakeServer";
import { ModeContext } from "../mode";
import { VisitProvider } from "../pages/visit";
import {
  pageOpened,
  recipePage,
  summaryOf,
  savedPlan,
} from "../recipePage.fixture";
import { SignOutContext } from "../usePanelRequest";
import { CookBar } from "./CookBar";
import {
  curryDocument,
  curryRecipe,
  detailsOf,
  readCook,
} from "./cooking.fixture";
import type { Cook, ReadCook } from "./cooks";
import type { OpenedFrom } from "./planned";
import { CookingProvider } from "./useCooking";

export const NOON = Date.parse("2026-12-25T12:00:00Z");
const COOKS = ["c1", "c2", "c3"];
const SCALES = ["1", "5/4", "3/2", "7/4", "2", "1/2", "3/4"];

/** Moves the clock and lets everything answer. */
export const pass = (seconds: number) =>
  act(() => vi.advanceTimersByTimeAsync(seconds * 1000));

/**
 * What the server holds. A test changes `cooks` as another device would. `routes` answer anything
 * else, or take a route over.
 */
export function household({
  cooks = [] as Cook[],
  recipe = curryRecipe(),
  plan = { version: 0, revision_id: "rev1" } as object,
  pinned = (cook: Cook) => readCook(cook),
  /** How far the server's clock is ahead of this device, in seconds. */
  ahead = 0,
  routes = {} as Record<string, unknown>,
} = {}) {
  const world = { cooks, recipe, plan, state: {} as Record<string, string> };
  const time = () => new Date(Date.now() + ahead * 1000).toISOString();
  const seen = new Map<string, Cook>();
  const one = (id: string) => (): ReadCook | object => {
    const now = world.cooks.find((cook) => cook.id === id);
    if (now) seen.set(id, now);
    const cook = now ?? seen.get(id);
    return {
      ...(cook && pinned(cook)),
      ...{ read_at: time(), state: world.state[id] ?? "active" },
    };
  };
  const at = (scale: string) => "?scale=" + encodeURIComponent(scale);
  const calls = serve({
    "GET /cook-sessions": () => ({
      ...{ cook_sessions: world.cooks, read_at: time() },
    }),
    ...Object.fromEntries(
      COOKS.map((id) => ["GET /cook-sessions/" + id, one(id)]),
    ),
    "GET /recipes/r1": () => world.recipe,
    "GET /recipes/r1/cooking-plan": () => savedPlan(world.plan),
    "GET /preferences/recipe-view/r1": {
      ...{ version: 0, format: "traditional", recipe_override: null },
      effective: "traditional",
    },
    "GET /preferences/diagram-layout/r1": {
      ...{ recipe_id: "r1", version: 0, source_revision: null },
      ...{ rows: [], widths: {}, labels: {} },
    },
    "POST /meals/preview": () => ({
      plan: { dishes: [{ requirements: [], uses: [], batches: [] }] },
    }),
    ...Object.fromEntries(
      SCALES.flatMap((scale) => [
        [
          "GET /recipes/r1" + at(scale),
          () => ({
            ...world.recipe,
            step_details: detailsOf(curryDocument()),
          }),
        ],
        // As written, with the saved plan, and with what a cook has.
        ...[
          "",
          "&plan=true",
          ...COOKS.map((id) => "&cook_session_id=" + id),
        ].map((judged) => [
          "GET /recipe-summaries/r1" + at(scale) + judged,
          () =>
            summaryOf({
              ...{ scale, revision_id: world.recipe.revision_id },
              plan_version:
                judged === "&plan=true"
                  ? (world.plan as { version: number }).version
                  : null,
            }),
        ]),
      ]),
    ),
    ...routes,
  });
  const posts = () => calls.filter(({ method }) => method === "POST");
  return {
    world,
    calls,
    /** What was sent about cooks, as `path body`. */
    sent: () => posts().filter(({ path }) => path.startsWith("/cook-sessions")),
  };
}

export function around(
  page: React.ReactElement,
  address: string | Partial<Location> = "/recipes/r1",
) {
  return (
    <MemoryRouter
      initialEntries={[address]}
      future={{ v7_startTransition: false, v7_relativeSplatPath: true }}
    >
      <SignOutContext.Provider value={vi.fn()}>
        <VisitProvider signOut={vi.fn()}>
          <ModeContext.Provider value={{ dev: false, waiting: false }}>
            <CookingProvider>
              <Routes>
                <Route path="/recipes/r1" element={page} />
                <Route path="*" element={<p>Another page</p>} />
              </Routes>
              <CookBar />
            </CookingProvider>
          </ModeContext.Provider>
        </VisitProvider>
      </SignOutContext.Provider>
    </MemoryRouter>
  );
}

type Props = Partial<Parameters<typeof recipePage>[0]>;
/** Opens the page of the curry, with the bar below it. */
export async function openPage(
  recipe: Recipe = curryRecipe(),
  props: Props = {},
  /** The planned meal that it is opened from. */
  plan?: Omit<OpenedFrom, "recipe_id">,
) {
  const view = render(
    around(recipePage({ recipe, ...props }), {
      pathname: "/recipes/r1",
      state: plan && { plan: { ...plan, recipe_id: "r1" } },
    }),
  );
  if (vi.isFakeTimers()) await pass(0.1);
  else await pageOpened();
  return view;
}
export const panel = () =>
  screen.queryByRole("region", { name: "Now cooking" });
export const bar = () => screen.queryByRole("region", { name: "Cooking now" });
