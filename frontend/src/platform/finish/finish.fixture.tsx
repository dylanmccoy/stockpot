/** The finish page in the whole app, with a server that reviews, records and takes back cooks. */
import {
  act,
  fireEvent,
  render,
  screen,
  within,
  type Screen,
} from "@testing-library/react";
import { vi } from "vitest";
import type { Reply } from "../api";
import { App } from "../App";
import {
  curryDocument,
  listedCook,
  partAt,
  readCook,
} from "../cooking/cooking.fixture";
import type { Cook, CookPart, ReadCook } from "../cooking/cooks";
import { serve, refuse } from "../fakeServer";
import type { Review, ReviewLine } from "./answers";
import type { CookRecord } from "./words";

export const FRIDAY = Date.parse("2026-12-25T18:00:00Z");
/** Moves the clock and lets everything answer. */
export const pass = (seconds = 0.1) =>
  act(() => vi.advanceTimersByTimeAsync(seconds * 1000));

/** One line that takes what it asks for. */
export function lineOf(
  food: string,
  amount: string,
  over: Partial<ReviewLine> = {},
): ReviewLine {
  const unit = "g";
  const stock = { unit, state: "", basis: "", estimated: false };
  return {
    ...{ line_id: food.toLowerCase(), kind: "raw", food, unit },
    ...{ original: `${amount} g ${food.toLowerCase()}`, requested: amount },
    ...{ optional: false, estimated: false, needs_approval: false },
    ...{ taken: amount, actual: amount, available: "500", unused: [] },
    ...{ on_hand: [{ ...stock, value: "500" }], changes: [], reason: "" },
    ...over,
  };
}
type Food = Review["foods"][number];
export const foodOf = (name: string, value = "30"): Food => ({
  ...{ id: name.toLowerCase(), name, mode: "quantity" },
  stock: [
    {
      ...{ unit: "g", state: "", basis: "", value, version: 1 },
      ...{ estimated: false, stale: false },
    },
  ],
});
export const part = (title: string, over: Partial<CookPart> = {}) =>
  partAt(curryDocument(), 9, {
    ...{ scope_id: title.toLowerCase(), dish_id: title.toLowerCase(), title },
    ...over,
  });
/** The curry of `7-after-dinner`: 8 amounts leave stock, and 2 of them are estimates. */
export const CURRY = {
  curry: [
    ...["Chicken", "Onion", "Garlic", "Cumin", "Butter"].map((food) =>
      lineOf(food, "50"),
    ),
    lineOf("Basil", "10"),
    ...["Oil", "Salt"].map((food) =>
      lineOf(food, "5", { estimated: true, needs_approval: true }),
    ),
  ],
};
export const curry = (over: Partial<Cook> = {}) =>
  listedCook({
    dish_titles: ["Weeknight chicken curry"],
    parts: [part("Curry", { title: "Weeknight chicken curry" })],
    ...over,
  });
export const dinner = (over: Partial<Cook> = {}) =>
  listedCook({
    ...{ meal_name: "Sunday dinner", dish_titles: ["Curry", "Rice"] },
    parts: [part("Curry"), part("Rice")],
    ...over,
  });

type Done = {
  operation_id: string;
  review_id: string;
  deduct: boolean;
  edits: Array<Reply<"SavedLineAnswer">>;
  dishes: Array<Reply<"SavedDishAnswer">>;
  ran_out: string[];
  leftovers: Array<Reply<"SavedLeftovers">>;
};
type Ended = Partial<Pick<ReadCook, "state" | "undone" | "cook_records">>;

/**
 * What the server holds. A test changes it as another device would. `lines`, `foods` and `outputs`
 * are what the next review says.
 */
export function finishing({
  cook = curry(),
  others = [] as Cook[],
  lines = CURRY as Record<string, ReviewLine[]>,
  foods = [foodOf("Chicken"), foodOf("Basil"), foodOf("Garlic")],
  outputs = {} as Record<string, Review["scopes"][number]["output"]>,
  over = {} as Partial<ReadCook>,
  routes = {} as Record<string, unknown>,
} = {}) {
  const world = {
    ...{ cook, others, lines, foods, outputs, over },
    ended: { state: "active" } as Ended,
    reviews: [] as Review[],
    records: [] as CookRecord[],
    /** What a new plan of leftovers says. */
    planned: {} as Partial<NonNullable<CookRecord["leftovers"]>[number]>,
    /** Foods that the list has already. */
    listed: [] as string[],
    /** What a review is refused with, while it is. */
    refused: null as unknown,
  };
  const replies = new Map<string, unknown>();
  const own = "/cook-sessions/" + cook.id;
  const read = () => ({
    ...readCook(world.cook),
    ...world.over,
    ...world.ended,
  });
  /** Records these parts, as this person or another one does. */
  const record = (by: string, scopes: string[], done?: Done) => {
    const review = world.reviews.find((each) => each.id === done?.review_id);
    const made = {
      ...{ id: "rec" + (world.records.length + 1), cook_session_id: cook.id },
      ...{ recorded_by: by, created_at: new Date().toISOString() },
      ...{ meal_name: cook.meal_name, pins: [], warnings: [] },
      ...{ expansion: { complete: true, problem: null } },
      deducted: done?.deduct ?? true,
      scopes: world.cook.parts
        .filter((each) => scopes.includes(each.scope_id))
        .map((each) => {
          const said = done?.dishes.find((d) => d.scope_id === each.scope_id);
          return {
            ...{ ...each, dish_title: each.title, dish_number: 1, fresh: [] },
            ...{ output: null, rating: said?.rating ?? null },
            note: said?.note ?? null,
            lines: (world.lines[each.scope_id] ?? []).map((line) => ({
              ...{ ...line, note: "", estimate_accepted: line.estimated },
              changes: [
                {
                  ...{ id: line.line_id, food_id: line.line_id, unit: "g" },
                  ...{ state: "", basis: "", before: "500", after: "450" },
                  ...{ amount: line.taken, estimated: line.estimated },
                },
              ],
            })),
          };
        }),
      ran_out: done?.ran_out.map((id) => ({
        ...{ food_id: id, mode: "quantity", stock_changes: [] },
        food: review!.foods.find((food) => food.id === id)!.name,
        shopping_item_id: world.listed.includes(id) ? null : "item-" + id,
      })),
      leftovers: done?.leftovers.map((rest) => ({
        ...{ ...rest, planned_meal_id: "plan", leftover_of_id: "x" },
        ...{ problem: null, reason: null, ...world.planned },
      })),
    } as unknown as CookRecord;
    world.records.push(made);
    const parts = world.cook.parts.map((each) =>
      scopes.includes(each.scope_id) ? { ...each, recorded: true } : each,
    );
    world.cook = { ...world.cook, parts, version: world.cook.version + 1 };
    world.ended = {
      state: parts.every((each) => each.recorded) ? "completed" : "active",
      cook_records: world.records.map(({ id, scopes }) => ({
        ...{ id, scope_ids: scopes.map(({ scope_id }) => scope_id) },
      })) as ReadCook["cook_records"],
    };
    return made;
  };
  const review = ({ scope_ids }: { scope_ids: string[] }) => {
    if (world.refused) return world.refused;
    if (world.ended.state !== "active") return closed();
    const made = {
      ...{ id: "rev" + (world.reviews.length + 1), cook_session_id: cook.id },
      ...{ reviewed_by: "alice", reviewed_at: "", meal_name: cook.meal_name },
      ...{ pins: [], warnings: [], foods: world.foods },
      expansion: { complete: true, problem: null },
      scopes: world.cook.parts
        .filter((each) => scope_ids.includes(each.scope_id))
        .map((each) => ({
          ...{ ...each, dish_title: each.title, dish_number: 1, fresh: [] },
          lines: world.lines[each.scope_id] ?? [],
          output: world.outputs[each.scope_id] ?? null,
        })),
    } as unknown as Review;
    world.reviews.push(made);
    return made;
  };
  const closed = () =>
    refuse(409, {
      ...{ code: "already_closed", state: world.ended.state },
      message: "This cook was already recorded",
    });
  const complete = (body: Record<string, unknown>) => {
    const done = body as unknown as Done;
    const before = replies.get(done.operation_id);
    if (before) return before;
    if (world.ended.state !== "active") return closed();
    const newest = world.reviews[world.reviews.length - 1];
    if (newest?.id !== done.review_id) return refuse(404, "Review not found");
    const scopes = newest.scopes.map(({ scope_id }) => scope_id);
    const made = record("alice", scopes, done);
    const reply = {
      ...{ ...read(), snapshot: undefined, cook_record: made },
    };
    replies.set(done.operation_id, reply);
    return reply;
  };
  const calls = serve({
    "GET /recipe-summaries": { recipes: [] },
    "GET /meals": { meals: [] },
    "GET /cook-sessions": () => ({
      cook_sessions: [
        ...(world.ended.state === "active" ? [world.cook] : []),
        ...world.others,
      ],
      read_at: new Date().toISOString(),
    }),
    ["GET " + own]: () => ({ ...read(), read_at: new Date().toISOString() }),
    [`POST ${own}/cook-reviews`]: review,
    [`POST ${own}/complete`]: complete,
    ...Object.fromEntries(
      ["rec1", "rec2"].flatMap((id) => [
        [
          "GET /cook-records/meals/" + id,
          () => world.records.find((each) => each.id === id),
        ],
        [
          `POST /cook-records/meals/${id}/undo/preview`,
          { problem: null, reason: null, kept: [] },
        ],
      ]),
    ),
    ...routes,
  });
  const sent = (end: string) =>
    calls.filter(({ method, path }) => method !== "GET" && path.endsWith(end));
  return {
    world,
    calls,
    record,
    complete,
    /** Each Done that was sent. */
    dones: () => sent("/complete").map(({ body }) => body as unknown as Done),
    undos: () => sent("/undo"),
  };
}

/** Opens the whole app at an address. */
export async function open(address = "/cooking/c1/finish") {
  window.history.replaceState(null, "", address);
  const view = render(<App />);
  await pass();
  await pass();
  return view;
}
export const button = (
  name: string | RegExp,
  inside: Pick<Screen, "getByRole"> = screen,
) => inside.getByRole("button", { name });
export const press = async (name: string | RegExp) => {
  fireEvent.click(button(name));
  await pass();
};
export const tick = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("checkbox", { name }));
  await pass();
};
export const type = async (name: string | RegExp, value: string) => {
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
  await pass();
};
export const title = () => screen.getByRole("heading", { level: 1 });
/** The line just above Done, which opens the list. */
export const stock = () =>
  screen
    .getAllByRole("group")
    .flatMap((each) => [...each.querySelectorAll(":scope > summary")])
    .map((each) => each.textContent!)
    .find((words) => /stock/.test(words));
export const said = () =>
  screen
    .queryAllByRole("alert")
    .map((each) => each.textContent)
    .join(" ");
export const page = () => within(screen.getByRole("main"));
export const address = () => window.location.pathname;
