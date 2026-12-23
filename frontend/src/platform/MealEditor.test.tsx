/* eslint-disable @typescript-eslint/no-explicit-any -- the fake server takes any request body */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RequestError } from "./api";
import { renderPanel, scripted } from "./fakeServer";
import { clearPrivateDrafts } from "./draftStorage";
import { MealEditor } from "./MealEditor";
import { forgetMealDrafts } from "./mealDrafts";
import type { MealDish, SavedMeal } from "./mealApi";

const request = scripted();

const sauceChoices = [
  {
    id: "r-sauce",
    original: "30 g butter or oil",
    optional: false,
    choices: [
      { id: "butter", food: "butter" },
      { id: "oil", food: "oil" },
    ],
  },
];
let library: Array<{
  id: string;
  revision_id: string;
  number: number;
  title: string;
  archived: boolean;
}>;
let meals: SavedMeal[];
let sent: Array<{ path: string; method: string; body: any }>;
let receipts: Record<string, SavedMeal>;
let loseReply: boolean;
/** A newer sauce revision keeps the requirement's ID. */
let keepsIds: boolean;

const dish = (
  id: string,
  recipe: string,
  factor = "1",
  over: Partial<MealDish> = {},
): MealDish => ({
  id,
  recipe_id: recipe,
  revision_id: recipe + "-1",
  included: true,
  factor,
  selections: {},
  ...over,
});

function reviewed(multiplier: string, dishes: MealDish[]) {
  const rows = dishes.map((d) => {
    const recipe = library.find((r) => r.id === d.recipe_id);
    const flags = !recipe
      ? ["missing"]
      : [
          ...(recipe.revision_id !== d.revision_id ? ["changed"] : []),
          ...(recipe.archived ? ["archived"] : []),
        ];
    const requirements =
      d.recipe_id === "sauce" || d.recipe_id === "other"
        ? sauceChoices.map((r) =>
            d.recipe_id === "other" ||
            (d.revision_id !== "sauce-1" && !keepsIds)
              ? { ...r, id: "r-new" }
              : r,
          )
        : [];
    return {
      ...d,
      effective_factor: String(Number(d.factor) * Number(multiplier)),
      flags,
      reviewed: recipe
        ? { revision_id: d.revision_id, number: 1, title: recipe.title }
        : null,
      current: recipe
        ? {
            revision_id: recipe.revision_id,
            number: recipe.number,
            title: recipe.title,
          }
        : null,
      requirements,
      incompatible: Object.keys(d.selections).filter(
        (id) => !requirements.some((r) => r.id === id),
      ),
    };
  });
  const included = rows.filter((r) => r.included);
  return {
    multiplier,
    dishes: rows,
    ready:
      included.length > 0 &&
      included.every((r) => !r.flags.length && !r.incompatible.length),
  };
}

async function fake(path: string, method = "GET", body?: any): Promise<any> {
  sent.push({ path, method, body: body && structuredClone(body) });
  if (path === "/recipes")
    return {
      recipes: library
        .filter((r) => !r.archived)
        .map((r) => ({
          id: r.id,
          revision_id: r.revision_id,
          title: r.title,
        })),
    };
  if (path === "/meals/review") return reviewed(body.multiplier, body.dishes);
  if (path === "/meals" && method === "GET")
    return {
      meals: meals.map((m) => ({
        id: m.id,
        version: m.version,
        name: m.name,
        dish_count: m.dishes.length,
      })),
    };
  if (path.includes("/compare"))
    return {
      changes: [{ kind: "title", before: "Sauce", after: "Sauce v2" }],
    };
  if (path.endsWith("/unarchive")) {
    library.find((r) => path.includes(r.id))!.archived = false;
    return {};
  }
  const existing = meals.find((m) => path === "/meals/" + m.id);
  if (method === "GET")
    return { ...existing, ...reviewed(existing!.multiplier, existing!.dishes) };
  const { operation_id, version, ...plan } = body;
  // The server stores every field of a choice, whichever the client sent.
  plan.dishes = plan.dishes.map((d: MealDish) => ({
    ...d,
    selections: Object.fromEntries(
      Object.entries(d.selections).map(([id, chosen]) => [
        id,
        {
          included: true,
          inclusion_explicit: false,
          explicit: false,
          stock_food_id: null,
          substitute: null,
          substitution_factor: "1",
          scale_mode: "normal",
          custom_factor: "1",
          measurement_context: "",
          ...chosen,
        },
      ]),
    ),
  }));
  let result = receipts[operation_id];
  if (!result) {
    if (existing && existing.version !== version)
      throw new RequestError(
        "This meal changed. Review the saved version.",
        409,
        { code: "meal_changed", version: existing.version },
      );
    if (
      plan.dishes.some(
        (d: MealDish) =>
          !d.id.startsWith("temp:") &&
          !existing?.dishes.some((e) => e.id === d.id),
      )
    )
      throw new RequestError("Duplicate or foreign component identity", 422);
    if (!plan.dishes.some((d: MealDish) => d.included))
      throw new RequestError("Include at least one dish", 422);
    const id = existing?.id ?? "meal-" + (meals.length + 1);
    result = {
      ...plan,
      id,
      version: (existing?.version ?? 0) + 1,
      dishes: plan.dishes.map((d: MealDish, i: number) => ({
        ...d,
        id: d.id.startsWith("temp:") ? `${id}-dish-${i}` : d.id,
      })),
    };
    meals = [...meals.filter((m) => m.id !== id), result];
    receipts[operation_id] = result;
  }
  if (loseReply) {
    loseReply = false;
    throw new TypeError("Failed to fetch");
  }
  return structuredClone(result);
}

beforeEach(() => {
  forgetMealDrafts();
  library = ["steak", "mash", "sauce", "other"].map((id) => ({
    id,
    revision_id: id + "-1",
    number: 1,
    title: id[0].toUpperCase() + id.slice(1),
    archived: false,
  }));
  meals = [
    {
      id: "dinner",
      version: 1,
      name: "Steak dinner",
      multiplier: "2",
      dishes: [
        dish("a", "steak"),
        dish("b", "mash", "1.5"),
        dish("c", "sauce", "1", {
          selections: { "r-sauce": { choice_id: "oil", explicit: true } },
        }),
      ],
    },
  ];
  sent = [];
  receipts = {};
  loseReply = false;
  keepsIds = false;
  request.mockImplementation(fake);
});
afterEach(() => vi.restoreAllMocks());

function mount() {
  const props = {
    onClose: vi.fn(),
    onOpenRecipe: vi.fn(),
  };
  return {
    user: userEvent.setup(),
    ...renderPanel(<MealEditor {...props} />),
    props,
  };
}
async function openDinner() {
  const view = mount();
  await view.user.click(
    await screen.findByRole("button", { name: /Steak dinner/ }),
  );
  await screen.findByText(/^(Ready to use\.|Not ready)/);
  return view;
}
const writes = () =>
  sent.filter((s) => s.method !== "GET" && s.path !== "/meals/review");
const titles = () =>
  screen.getAllByRole("heading", { level: 4 }).map((h) => h.textContent);

test("a saved dinner reopens in order with its factors and choice", async () => {
  await openDinner();
  expect(titles()).toEqual(["Steak", "Mash", "Sauce"]);
  expect(screen.getByText("Effective factor 3×")).toBeVisible();
  expect(
    screen.getByLabelText("Choice for 30 g butter or oil in dish 3: Sauce"),
  ).toHaveValue("oil");
});

test("a one-off draft stays in the tab and off the saved list", async () => {
  const { user, unmount } = mount();
  await user.click(await screen.findByRole("button", { name: "New meal" }));
  await user.selectOptions(await screen.findByLabelText("Add a dish"), "mash");
  await user.selectOptions(screen.getByLabelText("Add a dish"), "mash");
  expect(titles()).toEqual(["Mash", "Mash"]);
  expect(screen.getByLabelText("Include dish 2: Mash")).toBeChecked();
  unmount();
  forgetMealDrafts();
  mount();
  expect(await screen.findByText("One-off meal")).toBeVisible();
  expect(titles()).toEqual(["Mash", "Mash"]);
  expect(writes()).toEqual([]);
});

test("reordering and omitting change nothing saved until Save updates the same meal", async () => {
  const { user } = await openDinner();
  await user.click(
    screen.getByRole("button", { name: "Move up dish 2: Mash" }),
  );
  await user.click(screen.getByLabelText("Include dish 3: Sauce"));
  expect(titles()).toEqual(["Mash", "Steak", "Sauce"]);
  expect(screen.getByText("Omitted from this meal.")).toBeVisible();
  expect(writes()).toEqual([]);
  await user.click(screen.getByRole("button", { name: "Save meal" }));
  await screen.findByText("Meal saved.");
  expect(writes()).toHaveLength(1);
  expect(writes()[0]).toMatchObject({
    path: "/meals/dinner",
    method: "PUT",
    body: { version: 1 },
  });
  expect(
    writes()[0].body.dishes.map((d: MealDish) => [d.id, d.included]),
  ).toEqual([
    ["b", true],
    ["a", true],
    ["c", false],
  ]);
});

test("Save as sends new dish identities and leaves the original", async () => {
  const { user } = await openDinner();
  await user.click(screen.getByRole("button", { name: "Save as new meal" }));
  await screen.findByText("Meal saved.");
  expect(writes()[0]).toMatchObject({ path: "/meals", method: "POST" });
  expect(
    writes()[0].body.dishes.every((d: MealDish) => d.id.startsWith("temp:")),
  ).toBe(true);
  expect(meals.map((m) => m.id).sort()).toEqual(["dinner", "meal-2"]);
});

test("replacing a dish clears its choices and keeps its place and factor", async () => {
  const { user } = await openDinner();
  await user.click(
    screen.getByRole("button", { name: "Replace dish 3: Sauce" }),
  );
  await user.selectOptions(
    screen.getByLabelText("Replacement for dish 3: Sauce"),
    "other",
  );
  expect(
    await screen.findByLabelText(
      "Choice for 30 g butter or oil in dish 3: Other",
    ),
  ).toHaveValue("butter");
  await user.click(screen.getByRole("button", { name: "Save meal" }));
  await screen.findByText("Meal saved.");
  expect(writes()[0].body.dishes[2]).toMatchObject({
    id: "c",
    recipe_id: "other",
    factor: "1",
    selections: {},
  });
});

test("an unready meal names the dish and what it needs", async () => {
  const { user } = await openDinner();
  await user.click(screen.getByLabelText("Include dish 1: Steak"));
  await user.click(screen.getByLabelText("Include dish 2: Mash"));
  await user.click(screen.getByLabelText("Include dish 3: Sauce"));
  expect(
    await screen.findByText("Not ready: include at least one dish."),
  ).toBeVisible();
});

test("a changed dish is reviewed, then accepted with the choices that fit", async () => {
  Object.assign(library[2], { revision_id: "sauce-2", number: 2 });
  const { user } = await openDinner();
  expect(
    screen.getByText(/revision 2 is newer than the reviewed revision 1/),
  ).toBeVisible();
  expect(
    screen.getByText(/dish 3: Sauce needs its changes reviewed/),
  ).toBeVisible();
  await user.click(
    screen.getByRole("button", { name: "Review changes to dish 3: Sauce" }),
  );
  await user.click(
    await screen.findByRole("button", {
      name: "Use current revision for dish 3: Sauce",
    }),
  );
  expect(
    await screen.findByText(
      "Cleared choices that no longer fit: 30 g butter or oil",
    ),
  ).toBeVisible();
  expect(await screen.findByText("Ready to use.")).toBeVisible();
});

test("accepting a revision keeps a choice that still fits", async () => {
  Object.assign(library[2], { revision_id: "sauce-2", number: 2 });
  keepsIds = true;
  const { user } = await openDinner();
  await user.click(
    screen.getByRole("button", { name: "Review changes to dish 3: Sauce" }),
  );
  await user.click(
    await screen.findByRole("button", {
      name: "Use current revision for dish 3: Sauce",
    }),
  );
  expect(await screen.findByText("Ready to use.")).toBeVisible();
  expect(
    screen.getByLabelText("Choice for 30 g butter or oil in dish 3: Sauce"),
  ).toHaveValue("oil");
  expect(screen.queryByText(/Cleared choices/)).toBeNull();
});

test("an archived dish can be omitted or restored", async () => {
  library[2].archived = true;
  const { user } = await openDinner();
  expect(
    screen.getByText(/dish 3: Sauce needs unarchiving, replacing or omitting/),
  ).toBeVisible();
  await user.click(screen.getByLabelText("Include dish 3: Sauce"));
  expect(await screen.findByText("Ready to use.")).toBeVisible();
  await user.click(screen.getByLabelText("Include dish 3: Sauce"));
  await user.click(
    screen.getByRole("button", { name: "Unarchive recipe for dish 3: Sauce" }),
  );
  await waitFor(() =>
    expect(screen.queryByText("Archived recipe.")).toBeNull(),
  );
  expect(writes()[0]).toMatchObject({
    path: "/recipes/sauce/unarchive",
    body: { base_revision: "sauce-1" },
  });
});

test("a missing dish asks for repair", async () => {
  library.splice(1, 1);
  await openDinner();
  expect(screen.getByText("Missing recipe. Replace or omit it.")).toBeVisible();
  expect(
    screen.getByText(/dish 2: .* needs replacing or omitting/),
  ).toBeVisible();
});

test("a tab that cannot store the plan says it is unsaved", async () => {
  const { user } = await openDinner();
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  await user.click(
    screen.getByRole("button", { name: "Move up dish 2: Mash" }),
  );
  expect(await screen.findByText(/This tab cannot keep a copy/)).toBeVisible();
});

test("a stale save keeps the draft until the user chooses", async () => {
  const { user } = await openDinner();
  await user.click(
    screen.getByRole("button", { name: "Move up dish 2: Mash" }),
  );
  meals = [
    { ...meals[0], version: 2, name: "Sunday", dishes: [meals[0].dishes[0]] },
  ];
  await user.click(screen.getByRole("button", { name: "Save meal" }));
  const other = await screen.findByRole("region", { name: "Saved version" });
  expect(within(other).getByText(/Sunday/)).toBeVisible();
  expect(titles()).toEqual(["Mash", "Steak", "Sauce"]);
  const before = writes().length;
  await user.click(screen.getByRole("button", { name: "Keep my draft" }));
  expect(writes()).toHaveLength(before);
  await user.click(screen.getByRole("button", { name: "Save meal" }));
  await screen.findByText("Meal saved.");
  const body = writes()[writes().length - 1].body;
  expect(body.version).toBe(2);
  // Dishes the other save removed come back as new ones.
  expect(body.dishes.map((d: MealDish) => d.id.startsWith("temp:"))).toEqual([
    true,
    false,
    true,
  ]);
});

test("edits after a lost create reply reach the meal it made", async () => {
  const { user } = mount();
  await user.click(await screen.findByRole("button", { name: "New meal" }));
  await user.type(screen.getByLabelText("Meal name"), "Supper");
  await user.selectOptions(await screen.findByLabelText("Add a dish"), "mash");
  loseReply = true;
  await user.click(screen.getByRole("button", { name: "Save meal" }));
  await screen.findByText("Failed to fetch");
  await user.selectOptions(screen.getByLabelText("Add a dish"), "steak");
  await user.click(screen.getByRole("button", { name: "Save meal" }));
  await screen.findByText("Meal saved.");
  const [first, replay, edit] = writes();
  expect(replay.body.operation_id).toBe(first.body.operation_id);
  expect(edit).toMatchObject({ method: "PUT", path: "/meals/meal-2" });
  expect(meals).toHaveLength(2);
  expect(meals.find((m) => m.id === "meal-2")!.dishes).toHaveLength(2);
});

test("a reply for another account is ignored and sign-out clears drafts", async () => {
  const { user, signOut } = await openDinner();
  await user.click(
    screen.getByRole("button", { name: "Move up dish 2: Mash" }),
  );
  expect(sessionStorage.length).toBeGreaterThan(1);
  request.mockImplementation(async () => {
    sessionStorage.setItem("platform-token", "next");
    throw new RequestError("Sign in required", 401);
  });
  await act(() =>
    user.click(screen.getByRole("button", { name: "Save meal" })),
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText("Meal saved.")).toBeNull();
  expect(signOut).not.toHaveBeenCalled();
  clearPrivateDrafts();
  forgetMealDrafts();
  expect(sessionStorage.length).toBe(1);
});

test("flags and readiness stay after saving an existing meal", async () => {
  Object.assign(library[2], { revision_id: "sauce-2", number: 2 });
  const { user } = await openDinner();
  expect(screen.getByText(/revision 2 is newer/)).toBeVisible();
  await user.type(screen.getByLabelText("Meal name"), "!");
  await user.click(screen.getByRole("button", { name: "Save meal" }));
  await screen.findByText("Meal saved.");
  await new Promise((r) => setTimeout(r, 100));
  expect(screen.queryByText(/revision 2 is newer/)).not.toBeNull();
  expect(screen.queryByText(/^(Ready to use\.|Not ready)/)).not.toBeNull();
});

test("Save after a lost Save as reply updates the open meal", async () => {
  const { user } = await openDinner();
  loseReply = true;
  await user.click(screen.getByRole("button", { name: "Save as new meal" }));
  await screen.findByText("Failed to fetch");
  await user.click(
    screen.getByRole("button", { name: "Move up dish 2: Mash" }),
  );
  await user.click(screen.getByRole("button", { name: "Save meal" }));
  await new Promise((r) => setTimeout(r, 200));
  expect(meals.find((m) => m.id === "dinner")!.version).toBe(2);
});

test("Save as again after a lost reply carries on with the copy", async () => {
  const { user } = await openDinner();
  loseReply = true;
  await user.click(screen.getByRole("button", { name: "Save as new meal" }));
  await screen.findByText("Failed to fetch");
  await user.type(screen.getByLabelText("Meal name"), " two");
  await user.click(screen.getByRole("button", { name: "Save as new meal" }));
  await new Promise((r) => setTimeout(r, 200));
  expect(screen.queryByText("Meal saved.")).not.toBeNull();
});

test("New meal brings the one-off draft back", async () => {
  const { user, unmount } = mount();
  await user.click(await screen.findByRole("button", { name: "New meal" }));
  await user.selectOptions(await screen.findByLabelText("Add a dish"), "mash");
  await user.click(screen.getByRole("button", { name: "All meals" }));
  await user.click(screen.getByRole("button", { name: "New meal" }));
  expect(screen.queryAllByRole("heading", { level: 4 })).toHaveLength(1);
  unmount();
});

test("a save whose reply was lost is not a conflict after reload", async () => {
  const first = await openDinner();
  await first.user.click(
    screen.getByRole("button", { name: "Move up dish 2: Mash" }),
  );
  loseReply = true;
  await first.user.click(screen.getByRole("button", { name: "Save meal" }));
  await screen.findByText("Failed to fetch");
  first.unmount();
  forgetMealDrafts();
  await openDinner();
  expect(screen.queryByText(/saved elsewhere/)).toBeNull();
});

test("discarding during a conflict shows the current saved meal", async () => {
  const { user } = await openDinner();
  await user.click(
    screen.getByRole("button", { name: "Move up dish 2: Mash" }),
  );
  meals = [{ ...meals[0], version: 2, name: "Sunday" }];
  await user.click(screen.getByRole("button", { name: "Save meal" }));
  await screen.findByRole("region", { name: "Saved version" });
  await user.click(screen.getByRole("button", { name: "Discard changes" }));
  expect(screen.getByLabelText("Meal name")).toHaveValue("Sunday");
});

test("a refusal after a replayed create stays on screen", async () => {
  const { user } = mount();
  await user.click(await screen.findByRole("button", { name: "New meal" }));
  await user.type(screen.getByLabelText("Meal name"), "Supper");
  await user.selectOptions(await screen.findByLabelText("Add a dish"), "mash");
  loseReply = true;
  await user.click(screen.getByRole("button", { name: "Save meal" }));
  await screen.findByText("Failed to fetch");
  await user.click(screen.getByLabelText("Include dish 1: Mash"));
  await screen.findByText("Not ready: include at least one dish.");
  request.mockImplementation((async (p: string, m?: string, b?: unknown) => {
    if (p === "/meals/review") await new Promise((r) => setTimeout(r, 50));
    return fake(p, m, b);
  }) as typeof request);
  await user.click(screen.getByRole("button", { name: "Save meal" }));
  await new Promise((r) => setTimeout(r, 300));
  expect(screen.queryByText("Include at least one dish")).not.toBeNull();
});

test("a refused request is not sent again after reload", async () => {
  const { user, unmount } = mount();
  await user.click(await screen.findByRole("button", { name: "New meal" }));
  await user.type(screen.getByLabelText("Meal name"), "Supper");
  await user.selectOptions(await screen.findByLabelText("Add a dish"), "mash");
  await user.click(screen.getByLabelText("Include dish 1: Mash"));
  await user.click(screen.getByRole("button", { name: "Save meal" }));
  await screen.findByText("Include at least one dish");
  unmount();
  forgetMealDrafts();
  const next = mount();
  await next.user.click(await screen.findByLabelText("Include dish 1: Mash"));
  await next.user.click(screen.getByRole("button", { name: "Save meal" }));
  await new Promise((r) => setTimeout(r, 200));
  expect(screen.queryByText("Meal saved.")).not.toBeNull();
});

test("a save that lands after leaving does not stay marked unsaved", async () => {
  const { user, unmount } = mount();
  await user.click(await screen.findByRole("button", { name: "New meal" }));
  await user.type(screen.getByLabelText("Meal name"), "Supper");
  await user.selectOptions(await screen.findByLabelText("Add a dish"), "mash");
  let release = () => {};
  request.mockImplementation((async (p: string, m?: string, b?: unknown) => {
    const result = await fake(p, m, b);
    if (p === "/meals" && m === "POST")
      await new Promise<void>((r) => {
        release = r;
      });
    return result;
  }) as typeof request);
  await user.click(screen.getByRole("button", { name: "Save meal" }));
  unmount();
  await act(async () => {
    release();
    await new Promise((r) => setTimeout(r, 50));
  });
  mount();
  await new Promise((r) => setTimeout(r, 100));
  expect(screen.queryByText(/Not saved to the household/)).toBeNull();
});

test("a newly made choice does not turn a lost save into a conflict", async () => {
  const first = await openDinner();
  await first.user.selectOptions(
    screen.getByLabelText("Choice for 30 g butter or oil in dish 3: Sauce"),
    "butter",
  );
  loseReply = true;
  await first.user.click(screen.getByRole("button", { name: "Save meal" }));
  await screen.findByText("Failed to fetch");
  first.unmount();
  await openDinner();
  expect(screen.queryByText(/saved elsewhere/)).toBeNull();
});

test("a recovered save leaves no older draft to come back", async () => {
  const first = await openDinner();
  await first.user.click(
    screen.getByRole("button", { name: "Move up dish 2: Mash" }),
  );
  loseReply = true;
  await first.user.click(screen.getByRole("button", { name: "Save meal" }));
  await screen.findByText("Failed to fetch");
  first.unmount();
  forgetMealDrafts();
  const second = await openDinner();
  await second.user.type(screen.getByLabelText("Meal name"), " two");
  await second.user.click(screen.getByRole("button", { name: "Save meal" }));
  await screen.findByText("Meal saved.");
  second.unmount();
  forgetMealDrafts();
  const third = mount();
  await third.user.click(
    await screen.findByRole("button", { name: /Steak dinner two/ }),
  );
  expect(await screen.findByLabelText("Meal name")).toHaveValue(
    "Steak dinner two",
  );
  expect(screen.queryByText(/saved elsewhere/)).toBeNull();
});

/** Holds the reply to the first create until released, then lets it succeed or be refused. */
function holdCreate(refuse = false) {
  let release = () => {};
  let held = false;
  request.mockImplementation((async (
    path: string,
    method?: string,
    body?: unknown,
  ) => {
    if (held || path !== "/meals" || method !== "POST")
      return fake(path, method, body);
    held = true;
    const result = refuse ? null : await fake(path, method, body);
    await new Promise<void>((done) => {
      release = done;
    });
    if (!result) throw new RequestError("Include at least one dish", 422);
    return result;
  }) as typeof request);
  return () =>
    act(async () => {
      release();
      await new Promise((done) => setTimeout(done, 20));
    });
}

const wait = (ms = 50) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
const click = async (v: any, name: string | RegExp) =>
  v.user.click(await screen.findByRole("button", { name }));
const pick = async (v: any, id: string) =>
  v.user.selectOptions(await screen.findByLabelText("Add a dish"), id);
const reload = () => {
  forgetMealDrafts();
  return mount();
};
async function supper(id = "steak") {
  const v = mount();
  await click(v, "New meal");
  await v.user.type(screen.getByLabelText("Meal name"), "Supper");
  await pick(v, id);
  return v;
}
async function lose(v: any, name: string) {
  loseReply = true;
  await click(v, name);
  await screen.findByText("Failed to fetch");
}
const suppers = () =>
  meals.filter((m) => m.name === "Supper").map((m) => m.dishes.length);
const full = () =>
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });

test("returning during a save locks the meal until the reply", async () => {
  const a = await supper();
  const release = holdCreate();
  await click(a, "Save meal");
  a.unmount();
  mount();
  expect(await screen.findByLabelText("Meal name")).toBeDisabled();
  await release();
  expect(screen.getByText("Saved meal")).toBeVisible();
  expect(suppers()).toEqual([1]);
});
test("refusal after leaving is shown on return", async () => {
  const a = await supper();
  const release = holdCreate(true);
  await click(a, "Save meal");
  a.unmount();
  await release();
  mount();
  expect(await screen.findByText("Include at least one dish")).toBeVisible();
  await waitFor(() => expect(titles()).toEqual(["Steak"]));
});
test("sign-out drops a late reply", async () => {
  const a = await supper();
  const release = holdCreate();
  await click(a, "Save meal");
  a.unmount();
  clearPrivateDrafts();
  forgetMealDrafts();
  sessionStorage.setItem("platform-token", "next");
  await release();
  mount();
  await screen.findByText("Saved meals");
  expect(sessionStorage.length).toBe(1);
});
test.each(["create", "replace"])(
  "a meal saved while storage is full does not come back: %s",
  async (kind) => {
    const a = kind === "create" ? await supper() : await openDinner();
    if (kind === "replace")
      await a.user.type(screen.getByLabelText("Meal name"), "!");
    const spy = full();
    await click(a, "Save meal");
    await screen.findByText("Meal saved.");
    a.unmount();
    spy.mockRestore();
    const b = reload();
    await screen.findByText("Saved meals");
    if (kind === "replace") {
      await click(b, /Steak dinner!/);
    }
    await wait();
    expect(screen.queryByText(/Not saved to|saved elsewhere/)).toBeNull();
  },
);
test("keeping a draft does not forget a lost copy", async () => {
  const a = await openDinner();
  await a.user.type(screen.getByLabelText("Meal name"), "!");
  await lose(a, "Save as new meal");
  a.unmount();
  meals = meals.map((m) =>
    m.id === "dinner"
      ? { ...m, version: 2, name: "Sunday", dishes: [m.dishes[1]] }
      : m,
  );
  const b = reload();
  await click(b, /Sunday/);
  await click(b, "Keep my draft");
  await b.user.type(screen.getByLabelText("Meal name"), "?");
  await click(b, "Save as new meal");
  await screen.findByText("Meal saved.");
  expect(meals.map((m) => m.name).sort()).toEqual(["Steak dinner!?", "Sunday"]);
});
test("an unedited meal with a lost copy follows a newer version", async () => {
  const a = await openDinner();
  await lose(a, "Save as new meal");
  a.unmount();
  meals = meals.map((m) =>
    m.id === "dinner" ? { ...m, version: 2, name: "Sunday" } : m,
  );
  const b = reload();
  await click(b, /Sunday/);
  await wait();
  expect(screen.queryByText(/saved elsewhere/)).toBeNull();
  await click(b, "Save as new meal");
  await screen.findByText("Meal saved.");
  expect(meals.map((m) => m.name)).toEqual(["Sunday", "Sunday"]);
});
test("leaving during a replayed save still finishes it", async () => {
  const a = await supper();
  await lose(a, "Save meal");
  await pick(a, "sauce");
  const release = holdCreate();
  await click(a, "Save meal");
  a.unmount();
  await release();
  expect(suppers()).toEqual([2]);
  mount();
  await screen.findByText("Saved meals");
});
test("reload during a replay still makes one meal", async () => {
  const a = await supper();
  await lose(a, "Save meal");
  await pick(a, "sauce");
  const release = holdCreate();
  await click(a, "Save meal");
  a.unmount();
  const b = reload();
  await release();
  expect(titles()).toHaveLength(2);
  await click(b, "Save meal");
  await screen.findByText("Meal saved.");
  expect(suppers()).toEqual([2]);
});
test("own lost save, then another device: a true conflict with one base", async () => {
  const a = await openDinner();
  await a.user.type(screen.getByLabelText("Meal name"), "!");
  await lose(a, "Save meal");
  await a.user.type(screen.getByLabelText("Meal name"), "?");
  a.unmount();
  meals = meals.map((m) => ({ ...m, version: 3, name: "Sunday" }));
  const b = reload();
  await click(b, /Sunday/);
  expect(await screen.findByText(/saved elsewhere/)).toBeVisible();
  await click(b, "Keep my draft");
  await click(b, "Save meal");
  await screen.findByText("Meal saved.");
  expect(meals.map((m) => [m.version, m.name])).toEqual([
    [4, "Steak dinner!?"],
  ]);
});
test("save that never arrived meets a newer version: conflict, nothing written on open", async () => {
  const a = await openDinner();
  await a.user.type(screen.getByLabelText("Meal name"), "!");
  request.mockImplementation((async (p: string, m?: string, b?: unknown) => {
    if (m === "PUT") throw new TypeError("Failed to fetch");
    return fake(p, m, b);
  }) as typeof request);
  await click(a, "Save meal");
  await screen.findByText("Failed to fetch");
  a.unmount();
  request.mockImplementation(fake);
  meals = meals.map((m) => ({ ...m, version: 2, name: "Sunday" }));
  const b = reload();
  await click(b, /Sunday/);
  expect(await screen.findByText(/saved elsewhere/)).toBeVisible();
  expect(meals[0]).toMatchObject({ version: 2, name: "Sunday" });
});
test("lost create opened from the list and edited there: neither draft is lost", async () => {
  const a = await supper();
  await lose(a, "Save meal");
  await pick(a, "mash");
  await click(a, "All meals");
  await click(a, /^Supper/);
  await a.user.type(await screen.findByLabelText("Meal name"), " two");
  await click(a, "All meals");
  await click(a, "New meal");
  expect(titles()).toHaveLength(2);
  await click(a, "Save meal");
  await screen.findByText(/already saved as “Supper”/);
  expect(titles()).toHaveLength(2);
  await click(a, "All meals");
  await click(a, /^Supper/);
  expect(await screen.findByLabelText("Meal name")).toHaveValue("Supper two");
});
test("leaving for another meal during a save", async () => {
  const a = await supper();
  const release = holdCreate();
  await click(a, "Save meal");
  await click(a, "All meals");
  await click(a, /Steak dinner/);
  await a.user.type(await screen.findByLabelText("Meal name"), "!");
  await release();
  expect(screen.getByLabelText("Meal name")).toHaveValue("Steak dinner!");
  expect(screen.queryByText("Meal saved.")).toBeNull();
});
test("discard after a lost save shows what the household has", async () => {
  const a = await openDinner();
  await a.user.type(screen.getByLabelText("Meal name"), "!");
  await lose(a, "Save meal");
  await click(a, "Discard changes");
  expect(await screen.findByDisplayValue("Steak dinner!")).toBeVisible();
  expect(screen.queryByText(/unsaved/)).toBeNull();
});
test("storage full: edits survive leaving, not reload", async () => {
  const a = await openDinner();
  full();
  await a.user.type(screen.getByLabelText("Meal name"), "!");
  expect(screen.getByText(/cannot keep a copy/)).toBeVisible();
  a.unmount();
  const b = mount();
  await click(b, /Steak dinner/);
  expect(await screen.findByDisplayValue("Steak dinner!")).toBeVisible();
});

test("a replay confirmed on open clears the earlier failure", async () => {
  const view = await openDinner();
  await view.user.type(screen.getByLabelText("Meal name"), "!");
  await lose(view, "Save meal");
  await click(view, "All meals");
  await click(view, /Steak dinner!/);
  await wait();
  expect(screen.queryByText(/unsaved|saved elsewhere/)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a meal saved while the list is showing appears on it", async () => {
  const view = await supper();
  let go = () => {};
  const gate = new Promise<void>((done) => {
    go = done;
  });
  request.mockImplementation((async (
    path: string,
    method?: string,
    body?: unknown,
  ) => {
    if (path === "/meals" && method === "POST") await gate;
    return fake(path, method, body);
  }) as typeof request);
  await click(view, "Save meal");
  await click(view, "All meals");
  await wait();
  await act(async () => go());
  await wait(100);
  expect(screen.getByRole("button", { name: /^Supper/ })).toBeVisible();
});

test("a save that lands after leaving and returning reaches the list", async () => {
  const first = await supper();
  let release = () => {};
  const gate = new Promise<void>((done) => {
    release = done;
  });
  request.mockImplementation((async (
    path: string,
    method?: string,
    body?: unknown,
  ) => {
    if (path === "/meals" && method === "POST") await gate;
    return fake(path, method, body);
  }) as typeof request);
  await click(first, "Save meal");
  first.unmount();
  const second = mount();
  await screen.findByLabelText("Meal name");
  await click(second, "All meals");
  await wait();
  await act(async () => release());
  await wait(100);
  expect(screen.getByRole("button", { name: /^Supper/ })).toBeVisible();
});

test("a replayed create does not report a meal saved since as current", async () => {
  const view = await supper();
  await lose(view, "Save meal");
  await click(view, "All meals");
  await click(view, /^Supper/);
  await view.user.clear(await screen.findByLabelText("Meal name"));
  await view.user.type(screen.getByLabelText("Meal name"), "Lunch");
  await click(view, "Save meal");
  await screen.findByText("Meal saved.");
  await click(view, "All meals");
  await click(view, "New meal");
  await click(view, "Save meal");
  expect(await screen.findByText(/saved again since/)).toBeVisible();
  expect(screen.queryByText("Meal saved.")).toBeNull();
  expect(screen.getByLabelText("Meal name")).toHaveValue("Supper");
  await click(view, "Keep my draft");
  await click(view, "Save meal");
  await screen.findByText("Meal saved.");
  expect(meals.map((m) => m.name)).toEqual(["Steak dinner", "Supper"]);
});

test("reopening an unedited meal drops the answered conflict", async () => {
  const view = await openDinner();
  meals = meals.map((m) => ({ ...m, version: 2, name: "Sunday" }));
  await click(view, "Save meal");
  expect(await screen.findByText(/saved elsewhere/)).toBeVisible();
  await click(view, "All meals");
  await click(view, /Sunday/);
  expect(await screen.findByLabelText("Meal name")).toHaveValue("Sunday");
  expect(screen.queryByText(/saved elsewhere/)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

/** A create whose reply is lost, then renamed to Lunch from the list. */
async function supersededSupper() {
  const view = await supper();
  await lose(view, "Save meal");
  meals = meals.map((m) =>
    m.name === "Supper" ? { ...m, version: 2, name: "Lunch" } : m,
  );
  return view;
}

test.each(["All meals", "reload"])(
  "an unanswered replay conflict keeps the draft after %s",
  async (way) => {
    let view = await supersededSupper();
    await click(view, "Save meal");
    await screen.findByText(/saved again since/);
    if (way === "reload") {
      view.unmount();
      view = reload();
    } else await click(view, "All meals");
    await click(view, /^Lunch/);
    expect(await screen.findByLabelText("Meal name")).toHaveValue("Supper");
    expect(screen.getByText(/saved elsewhere/)).toBeVisible();
    await click(view, "Keep my draft");
    await click(view, "Save meal");
    await screen.findByText("Meal saved.");
    expect(meals.map((m) => m.name)).toEqual(["Steak dinner", "Supper"]);
  },
);

test.each([false, true])(
  "a failed re-read says the save went through (saved again since: %s)",
  async (superseded) => {
    const view = superseded ? await supersededSupper() : await supper();
    if (!superseded) await lose(view, "Save meal");
    request.mockImplementation((async (
      path: string,
      method?: string,
      body?: unknown,
    ) => {
      if (path.startsWith("/meals/meal-") && (method ?? "GET") === "GET")
        throw new TypeError("Failed to fetch");
      return fake(path, method, body);
    }) as typeof request);
    await click(view, "Save meal");
    expect(
      await screen.findByText(/went through, but the meal could not be read/),
    ).toBeVisible();
    request.mockImplementation(fake);
    await click(view, "All meals");
    await click(view, superseded ? /^Lunch/ : /^Supper/);
    expect(await screen.findByLabelText("Meal name")).toHaveValue("Supper");
    if (superseded) expect(screen.getByText(/saved elsewhere/)).toBeVisible();
    else expect(screen.queryByText(/Not saved to|saved elsewhere/)).toBeNull();
  },
);

test.each(["All meals", "reload"])(
  "a lost save replayed by reopening keeps the draft when saved since (%s)",
  async (way) => {
    let view = await openDinner();
    await view.user.type(screen.getByLabelText("Meal name"), "!");
    await lose(view, "Save meal");
    meals = meals.map((m) => ({ ...m, version: 3, name: "Lunch" }));
    if (way === "reload") {
      view.unmount();
      view = reload();
    } else await click(view, "All meals");
    await click(view, /^Lunch/);
    expect(await screen.findByText(/saved elsewhere/)).toBeVisible();
    expect(screen.getByLabelText("Meal name")).toHaveValue("Steak dinner!");
  },
);

test("a failed re-read is not reported as unsaved, and reopening clears it", async () => {
  const view = await supper();
  await lose(view, "Save meal");
  request.mockImplementation((async (
    path: string,
    method?: string,
    body?: unknown,
  ) => {
    if (path.startsWith("/meals/meal-") && (method ?? "GET") === "GET")
      throw new TypeError("Failed to fetch");
    return fake(path, method, body);
  }) as typeof request);
  await click(view, "Save meal");
  await screen.findByText(/went through, but the meal could not be read/);
  expect(screen.queryByText(/Not saved to/)).toBeNull();
  request.mockImplementation(fake);
  await click(view, "All meals");
  await click(view, /^Supper/);
  await screen.findByLabelText("Meal name");
  expect(screen.queryByRole("alert")).toBeNull();
});

test.each(["opening the list", "saving"])(
  "an ended session signs out on %s",
  async (when) => {
    const ended = async () => {
      throw new RequestError("Sign in required", 401);
    };
    if (when !== "saving") {
      request.mockImplementation(ended);
      const { signOut } = mount();
      return waitFor(() => expect(signOut).toHaveBeenCalled());
    }
    const { user, signOut } = await openDinner();
    await user.type(screen.getByLabelText("Meal name"), "!");
    await screen.findByText(/^(Ready to use\.|Not ready)/);
    request.mockImplementation(ended);
    await user.click(screen.getByRole("button", { name: "Save meal" }));
    await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
  },
);
