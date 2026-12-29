import { act, render, screen } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { useState, type ReactElement } from "react";
import { afterEach, beforeEach, vi } from "vitest";
import { RequestError, type Job, type Reply } from "./api";
import { ModeContext, type Mode } from "./mode";
import { ShoppingContext, type Shopping } from "./shopping/ShoppingList";
import { SignOutContext } from "./usePanelRequest";

type Body = Record<string, unknown>;
type Handler = (body: Body) => unknown;
export type Call = { method: string; path: string; body: Body };

/** The code the server adds when a refusal has none of its own. */
const STATUS_CODES: Record<number, string> = {
  401: "sign_in_required",
  403: "not_allowed",
  404: "not_found",
  409: "blocked",
  410: "removed",
  413: "too_large",
  415: "unsupported_type",
  422: "invalid_request",
  500: "server_error",
  503: "unavailable",
};

/**
 * The server's refusal, from its message or its whole `detail`. Return it from a route.
 * Without a `code` it gets the one for its status, so give a stale edit its real code.
 */
export const refuse = (status: number, detail: unknown = "Refused") =>
  new Response(
    JSON.stringify({
      detail: {
        code: STATUS_CODES[status] ?? "request_failed",
        ...(typeof detail === "string"
          ? { message: detail }
          : (detail as object)),
      },
    }),
    { status },
  );

/** A background job as the server reports it in this state. */
export function job(state: Job["state"], changes: Partial<Job> = {}): Job {
  const done = !["queued", "sending", "submitted"].includes(state);
  return {
    job_id: "j",
    state,
    done,
    cancelling: false,
    problem: null,
    reason: null,
    ...changes,
  };
}

/** The request may have arrived, but its reply never did. */
export const lost = () => Promise.reject(new TypeError("Failed to fetch"));

/** One reply per call. The last one repeats. A function is called for its reply. */
export function inTurn(...replies: unknown[]): Handler {
  let next = 0;
  return (body) => {
    const reply = replies[Math.min(next++, replies.length - 1)];
    return typeof reply === "function" ? reply(body) : reply;
  };
}

/** A route that answers when told to. */
export function held() {
  const waiting: Array<(reply: unknown) => void> = [];
  return {
    route: (body: Body) =>
      new Promise((resolve) => {
        waiting.push((reply) =>
          resolve(typeof reply === "function" ? reply(body) : reply),
        );
      }),
    answer: (reply: unknown) =>
      act(async () => waiting.splice(0).forEach((send) => send(reply))),
  };
}

/** Nobody keeps this app up to date, as in development. */
export const NOT_MANAGED: Reply<"Updates"> = {
  managed: false,
  updated_at: null,
  looks: false,
  looked_at: null,
  update: null,
  running: null,
  problem: null,
  whats_new: null,
};

/**
 * What the app asks on every page or for every person. A test about them gives its own answer.
 * Dev mode shows every tool, as `register` does in the browser tests.
 */
export const ALWAYS: Record<string, unknown> = {
  "GET /cook-sessions": { cook_sessions: [] },
  "GET /preferences/interface": { version: 1, mode: "dev" },
  "GET /shopping-list": {
    items: [],
    bought_items: [],
    bought_items_truncated: false,
  },
  // Recipes, where the app starts.
  "GET /recipes?include_archived=true": { recipes: [] },
  "GET /imports": { imports: [] },
  "GET /imports/links": { links: [] },
  // Settings, where someone signs out.
  "GET /account": { username: "alice" },
  "GET /join-codes": { join_codes: [] },
  "GET /preferences/household": { version: 0, dinner_at: "18:30" },
  "GET /updates": NOT_MANAGED,
};

/**
 * The first of the two reads of Recipes. Without a route of its own it fails, so the page shows what
 * `GET /recipe-summaries` says and nothing before that.
 */
const CARDS = "GET /recipe-cards";
/** The search of ingredients and steps. Without a route of its own for these words it finds nothing. */
const WORDS = "GET /recipe-words?q=";

/** Lists that return summaries, with the route that reads one record. */
const RECORD_ROUTES: Record<string, string> = {
  engineering_conversions: "GET /engineering-conversions/",
  prompt_exchanges: "GET /prompt-exchanges/",
  proposals: "GET /food-proposals/",
};

/**
 * Answers `fetch`, so a test runs the real `api.ts`. Routes are keyed like
 * "GET /recipes/r". A route is a reply, or a function of the request body.
 * The first read of a record a list returned answers with that record. Later reads use
 * the test's own route for it, if there is one.
 * Returns the calls received, in order.
 */
export function serve(routes: Record<string, unknown>) {
  const calls: Call[] = [];
  const listed: Record<string, unknown> = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const path = url.replace(/^\/api/, "");
      const body =
        typeof init.body === "string" ? (JSON.parse(init.body) as Body) : {};
      const key = method + " " + path;
      if (key in ALWAYS && !(key in routes))
        return new Response(JSON.stringify(ALWAYS[key]));
      if (key === CARDS && !(key in routes)) return refuse(503);
      if (key.startsWith(WORDS) && !(key in routes))
        return new Response(JSON.stringify({ recipes: [] }));
      calls.push({ method, path, body });
      if (!(key in routes) && !(key in listed))
        return refuse(500, "Unexpected request " + key);
      const route = listed[key] ?? routes[key];
      if (key in routes) delete listed[key];
      const reply = await (typeof route === "function"
        ? (route as Handler)(body)
        : route);
      for (const [list, record] of Object.entries(RECORD_ROUTES))
        for (const item of (reply as Record<string, Array<{ id: string }>>)?.[
          list
        ] ?? [])
          listed[record + item.id] = item;
      // A copy, because a body can be read once and a route may answer again.
      return reply instanceof Response
        ? reply.clone()
        : new Response(JSON.stringify(reply));
    }),
  );
  return calls;
}

/**
 * Like `serve`, for a test that scripts replies in order or holds them back. Call it
 * once at the top of a test file. The mock returned gets the path, method and body of
 * every request, and each test starts with it cleared. Throw a `RequestError` for a refusal.
 * `fixed` answers a path that these tests are not about, without telling the mock.
 */
export function scripted(fixed: Record<string, unknown> = {}) {
  const reply =
    vi.fn<(path: string, method?: string, body?: unknown) => unknown>();
  beforeEach(() => {
    reply.mockReset();
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      const path = url.replace(/^\/api/, "");
      const { method = "GET", body } = init;
      if (path in fixed) return new Response(JSON.stringify(fixed[path]));
      try {
        const value = await (body
          ? reply(path, method, JSON.parse(String(body)))
          : method === "GET"
            ? reply(path)
            : reply(path, method));
        return value === undefined
          ? refuse(500, "Unexpected request " + method + " " + path)
          : new Response(JSON.stringify(value));
      } catch (e) {
        if (!(e instanceof RequestError)) throw e;
        return refuse(
          e.status,
          e.detail && typeof e.detail === "object"
            ? { message: e.message, ...e.detail }
            : e.message,
        );
      }
    });
  });
  return reply;
}

/** The calls to one route, such as "POST /stock/change". */
export const sent = (calls: Call[], route: string) =>
  calls.filter((call) => call.method + " " + call.path === route);

/** An empty shopping list that asks the server nothing. */
const quietList = (): Shopping => ({
  items: [],
  bought: [],
  boughtTruncated: false,
  problem: "",
  waiting: [],
  left: [],
  forgetLeft: vi.fn(),
  look: vi.fn(async () => undefined),
  follow: vi.fn(() => () => undefined),
  add: vi.fn(),
  addRecipes: vi.fn(),
  tick: vi.fn(),
  putInStock: vi.fn(),
  remove: vi.fn(),
  leaving: new Set(),
  removed: new Set(),
  giveBack: vi.fn(),
});

/**
 * Renders a panel for a signed-in cook, in dev mode unless told otherwise. `shopping` records what
 * it asked of the household's list.
 */
export function renderPanel(
  panel: ReactElement,
  signOut = vi.fn(),
  mode: Mode = "dev",
) {
  const shopping = quietList();
  const known = { dev: mode === "dev", waiting: false };
  const wrap = (child: ReactElement) => (
    <SignOutContext.Provider value={signOut}>
      <ModeContext.Provider value={known}>
        <ShoppingContext.Provider value={shopping}>
          {child}
        </ShoppingContext.Provider>
      </ModeContext.Provider>
    </SignOutContext.Provider>
  );
  const view = render(wrap(panel));
  return {
    ...view,
    shopping,
    signOut,
    rerender: (next: ReactElement) => view.rerender(wrap(next)),
  };
}

/** Goes to Recipes, the start page, and through the menu from any other page of `App`. */
export async function openRecipes(user: UserEvent) {
  if (!["/", "/recipes"].includes(window.location.pathname))
    await user.click(await screen.findByRole("link", { name: "Recipes" }));
  await screen.findByRole("button", { name: "New recipe" });
}

/** Signs out as a cook does, in Settings. */
export async function signOut(user: UserEvent) {
  await user.click(screen.getByRole("link", { name: "Settings" }));
  await user.click(await screen.findByRole("button", { name: "Sign out" }));
}

/** Stands in for the address of a panel that shows the record in it. */
export function Addressed({
  start = null,
  children,
}: {
  start?: string | null;
  children: (
    id: string | null,
    onOpen: (id: string | null) => void,
  ) => ReactElement;
}) {
  const [id, setId] = useState(start);
  return children(id, setId);
}

beforeEach(() => {
  sessionStorage.setItem("platform-token", "alice");
  // jsdom has none.
  vi.stubGlobal("scrollTo", vi.fn());
  // One test's address must not open its page in the next.
  window.history.replaceState(null, "", "/");
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
