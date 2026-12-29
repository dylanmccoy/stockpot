import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Reply } from "../api";
import { fakeAudio } from "../cooking/audio.fixture";
import { held as heldBack, refuse, sent } from "../fakeServer";
import {
  address,
  button,
  finishing,
  FRIDAY,
  open,
  pass,
  press,
} from "./finish.fixture";

beforeEach(() => {
  vi.useFakeTimers({ now: FRIDAY });
  fakeAudio();
});
afterEach(() => {
  vi.useRealTimers();
});

type Listed = Reply<"ListedCookRecord">;
const cooked = (id: string, day: number, over: Partial<Listed> = {}): Listed =>
  ({
    ...{ id, recorded_by: "sam", meal_name: null, deducted: true },
    created_at: `2026-12-${String(day).padStart(2, "0")}T18:00:00+00:00`,
    ...{ dish_titles: ["Curry"], batch_titles: [], partial: false },
    dishes: [
      {
        ...{ scope_id: "curry", recipe_id: "r1", revision_id: "rev1" },
        ...{ title: "Curry", rating: null, note: null },
      },
    ],
    ...over,
  }) as Listed;
const OLD: Reply<"SingleCookRecord"> = {
  ...{ id: "old", revision_id: "rev1", rating: 4, feedback: "Good" },
  ...{ discrepancies: "Used lamb", retained: "2 boxes in the freezer" },
  ...{ created_at: "2026-11-02T18:00:00+00:00", recorded_by: "alice" },
  effects: [],
} as never;

/** The past cooks of a recipe. */
function past({
  cooks = [] as Listed[],
  singles = [] as object[],
  begun = [] as object[],
  archived = false,
  routes = {} as Record<string, unknown>,
} = {}) {
  const world = { begun };
  const recipe = {
    ...{ id: "r1", revision_id: "rev1", number: 1, archived },
    document: { version: 1, title: "Curry", ingredients: [], steps: [] },
  };
  const calls = finishing({
    routes: {
      "GET /recipes/r1": recipe,
      "GET /cook-records/meals?recipe_id=r1": { cook_records: cooks },
      "GET /recipes/r1/cook-records": { cook_records: singles },
      "GET /recipes/r1/cook-reviews": () => ({ cook_reviews: world.begun }),
      ...routes,
    },
  }).calls;
  return { world, calls };
}
const shown = (words: string | RegExp) => screen.queryByText(words);
const days = () =>
  screen.getAllByRole("heading", { level: 2 }).map((each) => each.textContent);
const expand = async (name: string) => {
  const more = within(
    screen.getByRole("heading", { name }).parentElement!,
  ).getByRole<HTMLDetailsElement>("group");
  more.open = true;
  fireEvent(more, new Event("toggle"));
  await pass();
};

test("the newest cook is first, with old records among them", async () => {
  past({
    cooks: [
      cooked("a", 24, {
        dishes: [
          { ...cooked("a", 24).dishes[0], rating: 5, note: "Less salt" },
        ],
      }),
      cooked("b", 1),
    ],
    singles: [{ ...OLD, created_at: "2026-12-10T18:00:00+00:00" }],
  });
  await open("/recipes/r1/cooks");
  expect(days()).toEqual([
    "Thursday 24 December",
    "Thursday 10 December",
    "Tuesday 1 December",
  ]);
  expect(shown("Clean plates")).toBeVisible();
  expect(shown("Less salt")).toBeVisible();
  expect(screen.getAllByText("Finished by sam")).toHaveLength(2);
});

test("thirteen cooks", async () => {
  past({
    cooks: Array.from({ length: 13 }, (_, i) => cooked("c" + i, 24 - i)),
  });
  await open("/recipes/r1/cooks");
  expect(days()).toHaveLength(10);
  await press("Show 3 earlier cooks");
  expect(days()).toHaveLength(13);
  expect(screen.queryByRole("button", { name: /earlier/ })).toBeNull();
});

test("an old rating of 4", async () => {
  past({
    singles: [OLD],
    routes: {
      "GET /cook-records/old/proposal": {
        ...{ reason: "Learned from a cook", base_revision: "rev1" },
        document: {
          ...{ version: 1, title: "Curry with lamb" },
          ...{ ingredients: [], steps: [] },
        },
      },
    },
  });
  await open("/recipes/r1/cooks");
  expect(shown("4 out of 5")).toBeVisible();
  expect(shown("Different from the recipe: Used lamb")).toBeVisible();
  expect(shown("Kept: 2 boxes in the freezer")).toBeVisible();
  await expand("Monday 2 November");
  expect(shown(/before cooks had Undo/)).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull();
  await press("Change the recipe from this");
  expect(address()).toBe("/recipes/r1/edit");
  expect(screen.getByDisplayValue("Curry with lamb")).toBeVisible();
});

test("an old record of an archived recipe says why it proposes nothing", async () => {
  past({ singles: [OLD], archived: true });
  await open("/recipes/r1/cooks");
  expect(button("Change the recipe from this")).toHaveAccessibleDescription(
    "This recipe is archived. Unarchive it to change it.",
  );
});

test("an old review can only be discarded", async () => {
  const { world, calls } = past({
    begun: [{ id: "begun" }],
    routes: { "DELETE /cook-reviews/begun": { cancelled: true } },
  });
  await open("/recipes/r1/cooks");
  expect(shown("A cook that was never finished")).toBeVisible();
  world.begun = [];
  await press("Discard");
  expect(shown("A cook that was never finished")).toBeNull();
  expect(sent(calls, "DELETE /cook-reviews/begun")).toHaveLength(1);
});

test("an opened cook has Undo, or says why not", async () => {
  const made = finishing();
  const record = made.record("sam", ["curry"]);
  const no = "Undo the newer cook first";
  past({
    cooks: [cooked("a", 24), cooked("b", 23)],
    routes: {
      "GET /cook-records/meals/a": record,
      "GET /cook-records/meals/b": record,
      "POST /cook-records/meals/a/undo/preview": {
        ...{ problem: null, reason: null },
        kept: [
          { kind: "plan", id: "p", name: "Leftovers", reason: "It was moved" },
        ],
      },
      "POST /cook-records/meals/b/undo/preview": {
        ...{ problem: "stock_changed", reason: no, kept: [] },
      },
      "POST /cook-records/meals/a/undo": { id: "c2", kept: [] },
    },
  });
  await open("/recipes/r1/cooks");
  await expand("Wednesday 23 December");
  expect(shown(no)).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull();
  await expand("Thursday 24 December");
  expect(screen.getAllByText("Chicken")[0]).toBeVisible();
  expect(button(/^Undo/)).toHaveAccessibleDescription(/It was moved/);
  await press(/^Undo/);
  expect(address()).toBe("/cooking/c2/finish");
});

test("past cooks say on the button that Undo is on its way", async () => {
  const made = finishing();
  const slow = heldBack();
  past({
    cooks: [cooked("a", 24)],
    routes: {
      "GET /cook-records/meals/a": made.record("sam", ["curry"]),
      "POST /cook-records/meals/a/undo/preview": {
        ...{ problem: null, reason: null, kept: [] },
      },
      "POST /cook-records/meals/a/undo": slow.route,
    },
  });
  await open("/recipes/r1/cooks");
  await expand("Thursday 24 December");
  await press(/^Undo/);
  expect(screen.getAllByText("Taking it back…")).toEqual([
    button("Taking it back…"),
  ]);
  await slow.answer({ id: "c2", kept: [] });
  await pass();
  expect(address()).toBe("/cooking/c2/finish");
});

test("the past cooks of a saved meal", async () => {
  finishing({
    routes: {
      "GET /meals/m1": { id: "m1", name: "Sunday dinner" },
      "GET /cook-records/meals?meal_id=m1": {
        cook_records: [
          cooked("a", 24, {
            ...{ meal_name: "Sunday dinner", partial: true },
          }),
        ],
      },
    },
  });
  await open("/meals/m1/cooks");
  expect(shown("Sunday dinner: only Curry")).toBeVisible();
});

test("a second try loads the list", async () => {
  let fails = true;
  past({
    routes: {
      "GET /cook-records/meals?recipe_id=r1": () =>
        fails ? refuse(500, "Out of order") : { cook_records: [] },
    },
  });
  await open("/recipes/r1/cooks");
  expect(shown("Past cooks could not load.")).toBeVisible();
  fails = false;
  await press("Try again");
  expect(shown("You have not cooked this recipe yet")).toBeVisible();
});

test.each([
  ["/recipes/r9/cooks", "GET /recipes/r9"],
  ["/meals/m9/cooks", "GET /meals/m9"],
])("%s of another household is not there", async (at, route) => {
  finishing({ routes: { [route]: refuse(404, "Not found") } });
  await open(at);
  expect(shown(/^Finished by/)).toBeNull();
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
    /not|nothing/i,
  );
});
