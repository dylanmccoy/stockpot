/* eslint-disable @typescript-eslint/no-explicit-any -- the fake server takes any request body */
import {
  act,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RequestError } from "./api";
import { Addressed, renderPanel, scripted } from "./fakeServer";
import { clearPrivateDrafts } from "./draftStorage";
import { CookingContext, useCooking } from "./cooking/useCooking";
import { VisitProvider } from "./pages/visit";
import { MealEditor } from "./MealEditor";
import { dishOf, planOf, recipeOf } from "./mealGraph.fixture";
import * as drafts from "./mealDrafts";
import { forgetMealDrafts } from "./mealDrafts";
import type { MealDish, SavedMeal } from "./mealApi";

const request = scripted();

const sauceChoices = [
  {
    id: "r-sauce",
    original: "30 g butter or oil",
    optional: false,
    included: true,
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
/** Why the server refuses to delete a meal, if it does. */
let cooking: string;
let loseReply: boolean;
/** The words of a recipe that nobody could read. */
let remarks: Record<string, string>;
/** The format this reader opens recipes in. */
let usual: string;
/** What the server works out for a ready meal. */
let totals: (body: any) => any;
let startCooking: (body: any) => any;
/** Changes when a balance the plan could use is counted again. */
let digest: string;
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
  component_choices: [],
  ...over,
});

const shares = (...items: Array<[string, string, string?]>) =>
  items.map(([dish_id, amount, shortfall = "0"]) => ({
    dish_id,
    batch_id: null,
    requirement_id: "r",
    original: amount + " g butter",
    optional: false,
    unit: "g",
    needed: [amount, amount],
    shortfall,
    shortfall_min: shortfall,
    status: shortfall === "0" ? "sufficient" : "short",
  }));
const need = (over: object = {}) => ({
  food_id: "food:butter",
  food: "Butter",
  unit: "g",
  state: "",
  basis: "",
  needed: ["130", "130"],
  allocated: "100",
  shortfall: "30",
  shortfall_min: "30",
  status: "short",
  estimated: false,
  accounting: null,
  contributions: shares(["a", "40"], ["b", "60"], ["c", "30", "30"]),
  ...over,
});
/** The dinner's plan: 130 g butter against 100 g, unless a test says otherwise. */
const worked = (over: object = {}) => ({
  required: "short",
  optional: "ready",
  search_limited: false,
  expansion: { complete: true, problem: null },
  dishes: [
    { dish_id: "a", recipe_id: "steak", revision_id: "steak-1" },
    { dish_id: "b", recipe_id: "mash", revision_id: "mash-1" },
    { dish_id: "c", recipe_id: "sauce", revision_id: "sauce-1" },
  ].map((d) => ({ ...d, adjustments: [], requirements: [] })),
  needs: [need()],
  suggestions: [],
  prepared_stock: [],
  warnings: [],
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
      incompatible_components: d.component_choices
        .filter((c) => c.path[0] === "gone")
        .map((c) => c.path),
    };
  });
  const included = rows.filter((r) => r.included);
  return {
    multiplier,
    dishes: rows,
    ready:
      included.length > 0 &&
      included.every(
        (r) =>
          !r.flags.length &&
          !r.incompatible.length &&
          !r.incompatible_components.length,
      ),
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
  if (path === "/recipe-summaries")
    return {
      recipes: library
        .filter((r) => !r.archived)
        .map(({ id, revision_id }) => ({
          ...{ id, revision_id },
          unsure: remarks[id] ? [{ text: id, remarks: [remarks[id]] }] : [],
        })),
    };
  if (path === "/preferences/recipe-view") return { version: 0, format: usual };
  if (path === "/meals/review") return reviewed(body.multiplier, body.dishes);
  if (path === "/meals/preview") {
    const review = reviewed(body.multiplier, body.dishes);
    return {
      ...review,
      plan: review.ready ? totals(body) : null,
      preview_digest: review.ready ? digest : null,
    };
  }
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
  if (path === "/cook-sessions") return startCooking(body);
  const existing = meals.find((m) => path === "/meals/" + m.id);
  if (path.startsWith("/meals/") && !existing && !receipts[body?.operation_id])
    throw new RequestError("Meal not found", 404);
  if (method === "GET")
    return { ...existing, ...reviewed(existing!.multiplier, existing!.dishes) };
  const { operation_id, version, ...plan } = body;
  // The server stores every field of a choice, whichever the client sent.
  plan.dishes = plan.dishes?.map((d: MealDish) => ({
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
    if (method === "DELETE") {
      if (cooking) throw new RequestError(cooking, 409);
      meals = meals.filter((m) => m !== existing);
      result = receipts[operation_id] = existing!;
    }
  }
  if (!result) {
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
  remarks = {};
  cooking = "";
  usual = "engineering";
  keepsIds = false;
  totals = () => worked();
  startCooking = () => ({ id: "cooking" });
  digest = "digest";
  request.mockImplementation(fake);
});
afterEach(() => vi.restoreAllMocks());

type Props = Omit<Parameters<typeof MealEditor>[0], "id" | "onOpen">;
/** The Meals page opens an unsaved one-off at once, and otherwise the list. */
const Meals = (props: Props) => (
  <MemoryRouter>
    <Addressed
      start={
        drafts.oneOff() && drafts.isUnsaved(drafts.oneOff()!) ? "new" : null
      }
    >
      {(id, onOpen) => (
        <VisitProvider signOut={vi.fn()}>
          <MealEditor id={id} onOpen={onOpen} {...props} />
        </VisitProvider>
      )}
    </Addressed>
  </MemoryRouter>
);

function mount() {
  const props = {
    onMissing: vi.fn(),
    onClose: vi.fn(),
    onOpenRecipe: vi.fn(),
    onCook: vi.fn(),
  };
  return {
    user: userEvent.setup(),
    ...renderPanel(<Meals {...props} />),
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
  sent.filter(
    (s) => s.method !== "GET" && !/^\/meals\/(review|preview)$/.test(s.path),
  );
const titles = () =>
  within(screen.getByRole("list", { name: "Dishes" }))
    .getAllByRole("heading")
    .map((h) => h.textContent);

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
  ).toHaveValue("");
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
    screen.getByText(/^Not ready: .*dish 3: Sauce needs its changes reviewed/),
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
    screen.getByText(
      /^Not ready: .*dish 3: Sauce needs unarchiving, replacing or omitting/,
    ),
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
    screen.getByText(/^Not ready: .*dish 2: .* needs replacing or omitting/),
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
  await screen.findByText("The server gave no answer.");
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
  request.mockImplementation((async (path: string, method?: string) => {
    if (method !== "PUT") return fake(path, method);
    sessionStorage.setItem("platform-token", "next");
    throw new RequestError("Sign in required", 401);
  }) as typeof request);
  await user.click(screen.getByRole("button", { name: "Save meal" }));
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
  await screen.findByText("The server gave no answer.");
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
  await screen.findByText("The server gave no answer.");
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
  expect(titles()).toHaveLength(1);
  unmount();
});

test("a save whose reply was lost is not a conflict after reload", async () => {
  const first = await openDinner();
  await first.user.click(
    screen.getByRole("button", { name: "Move up dish 2: Mash" }),
  );
  loseReply = true;
  await first.user.click(screen.getByRole("button", { name: "Save meal" }));
  await screen.findByText("The server gave no answer.");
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
  await screen.findByText("The server gave no answer.");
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
  await screen.findByText("The server gave no answer.");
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
  await screen.findByText("The server gave no answer.");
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
  await screen.findByText("The server gave no answer.");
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
  await screen.findByText("The server gave no answer.");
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

/** Dish B links a stock whose batch uses butter. */
const revision = (id: string, number: number) => ({
  revision_id: id,
  number,
  title: "Broth",
  output: { id: "o", label: "Broth", yield: { amount: "400", unit: "ml" } },
});
const linkedMash = (over: object = {}) => ({
  dish_id: "b",
  recipe_id: "mash",
  revision_id: "mash-1",
  adjustments: ["Use butter \u00b7 50 g"],
  requirements: [],
  uses: [
    {
      path: ["u"],
      label: "Broth",
      title: "Broth",
      revision_id: "broth-1",
      output_id: "o",
      amount: "200",
      unit: "ml",
      demand: "200",
      demand_unit: "ml",
      separate: false,
      flags: [],
      reviewed: revision("broth-1", 1),
      current: revision("broth-1", 1),
      batch_id: "batch",
      ...over,
    },
  ],
  batches: [
    {
      batch_id: "batch",
      revision_id: "broth-1",
      output_id: "o",
      title: "Broth",
      output_label: "Broth",
      paths: [["u"]],
      total: "200",
      unit: "ml",
      yield: { amount: "400", unit: "ml" },
      scale: "1/2",
      problem: null,
      unresolved: [],
      inputs: [
        {
          requirement_id: "leaf",
          food: "bay leaf",
          included: true,
          optional: false,
          display: "1/2",
          estimated: false,
          selection: {
            choice_id: "leaf-a",
            included: true,
            inclusion_explicit: false,
            explicit: false,
            substitute: null,
            substitution_factor: "1",
            scale_mode: "normal",
            custom_factor: "1",
          },
          recipe_scaling: false,
          set_by_recipe: false,
          pending: null,
          proposed: null,
        },
      ],
    },
  ],
  expansion: { complete: true, problem: null },
});
const region = () => screen.findByRole("region", { name: "Meal totals" });
const previews = () => sent.filter((s) => s.path === "/meals/preview");
/** Holds the next answer to one request until released. */
function holdNext(at: string, refusal?: Error) {
  let release = () => {};
  let held = false;
  request.mockImplementation((async (
    path: string,
    method?: string,
    body?: unknown,
  ) => {
    const result = await fake(path, method, body);
    if (held || path !== at || (at === "/meals" && method === "POST"))
      return result;
    held = true;
    await new Promise<void>((done) => {
      release = done;
    });
    if (refusal) throw refusal;
    return result;
  }) as typeof request);
  return () =>
    act(async () => {
      release();
      await new Promise((done) => setTimeout(done, 20));
    });
}

test("stock is read only when the cook asks, and an edit marks the totals out of date", async () => {
  const view = await openDinner();
  await view.user.type(screen.getByLabelText("Meal multiplier"), "0");
  await wait();
  expect(previews()).toEqual([]);
  expect(screen.queryByText(/stock/i)).toBeNull();
  await view.user.type(
    screen.getByLabelText("Meal multiplier"),
    "{Backspace}{Backspace}2",
  );
  await click(view, "Show totals");
  const shown = await region();
  expect(previews().map((p) => p.body)).toEqual([
    {
      multiplier: "2",
      dishes: meals[0].dishes,
      meal_id: "dinner",
      version: 1,
    },
  ]);
  expect(shown).toHaveTextContent(
    "Butter \u00b7 130 g needed \u00b7 100 g from stock",
  );
  expect(shown).toHaveTextContent("Short 30 g");
  const [each] = within(shown).getAllByRole("listitem");
  expect(
    within(each)
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual([
    "dish 1: Steak \u00b7 40 g",
    "dish 2: Mash \u00b7 60 g",
    "dish 3: Sauce \u00b7 30 g \u00b7 30 g not covered",
  ]);
  expect(shown).toHaveTextContent(/Nothing is reserved or taken/);
  expect(shown).not.toHaveTextContent(/Out of date/);
  await view.user.click(screen.getByLabelText("Include dish 3: Sauce"));
  expect(shown).toHaveTextContent(/Out of date/);
  expect(previews()).toHaveLength(1);
  await click(view, "Update totals");
  await waitFor(() => expect(shown).not.toHaveTextContent(/Out of date/));
});

test("a covered range reads as covered", async () => {
  totals = () =>
    worked({
      required: "ready",
      needs: [
        need({
          needed: ["50", "100"],
          shortfall: "0",
          shortfall_min: "0",
          status: "sufficient",
          contributions: [{ ...shares(["a", "50"])[0], needed: ["50", "100"] }],
        }),
      ],
    });
  const view = await openDinner();
  await click(view, "Show totals");
  const shown = await region();
  expect(shown).toHaveTextContent("Everything the dinner needs is on hand.");
  expect(shown).toHaveTextContent("Butter \u00b7 50\u2013100 g needed");
  expect(within(shown).getByText("Covered")).toBeVisible();
  expect(shown).not.toHaveTextContent(/estimate|about/i);
});

test("a one-off asks with no meal, and an unready one shows no stock", async () => {
  const view = await supper("steak");
  await click(view, "Show totals");
  await region();
  expect(Object.keys(previews()[0].body).sort()).toEqual([
    "dishes",
    "multiplier",
  ]);
  library[0].archived = true;
  await click(view, "Show totals");
  expect(await screen.findByText(/Stock was not checked/)).toBeVisible();
  expect(
    screen.getByText(/^Not ready: .*dish 1: Steak needs unarchiving/),
  ).toBeVisible();
  expect(screen.queryByText(/Combined needs/)).toBeNull();
});

test("unarchiving a dish drops the totals of the meal that was not ready", async () => {
  library[0].archived = true;
  const view = await openDinner();
  await click(view, "Show totals");
  await region();
  await click(view, "Unarchive recipe for dish 1: Steak");
  await screen.findByText("Ready to use.");
  expect(screen.queryByText(/Stock was not checked/)).toBeNull();
});

test("uncertain, estimated and unmeasured needs never read as definite", async () => {
  const open = { status: "unknown", shortfall_min: "0" };
  const thyme = {
    ...open,
    ...shares(["b", "0"])[0],
    needed: null,
    shortfall: null,
  };
  totals = () =>
    worked({
      required: "uncertain",
      optional: "short",
      search_limited: true,
      expansion: { complete: false, problem: "too_many_paths" },
      needs: [
        need({
          ...open,
          allocated: "0",
          contributions: [
            { ...shares(["c", "30", "30"])[0], ...open },
            { ...shares(["a", "30", "30"])[0], shortfall_min: "10" },
            { ...shares(["b", "30"])[0], ...open, shortfall: null },
          ],
        }),
        need({ status: "unknown", shortfall_min: "0", shortfall: null }),
        need({ shortfall_min: "10" }),
        need({ shortfall_min: "10", shortfall: null }),
        need({ shortfall_min: "0", shortfall: null }),
        need({ status: "sufficient", estimated: true }),
        need({ status: "available" }),
        need({ status: "low" }),
        need({
          needed: ["130", "150"],
          accounting: {
            unit: "kg",
            needed: ["13/100", "3/20"],
            allocated: "1/10",
            shortfall: "3/100",
            shortfall_min: "3/100",
            estimated: true,
          },
        }),
        need({ food_id: null, status: "unknown", shortfall: null }),
        // Another line takes an estimate of the same stock. What is needed is exact.
        need({
          ...{ shortfall_estimated: true, allocated_estimated: true },
          contributions: [
            { ...shares(["c", "130", "30"])[0], shortfall_estimated: true },
          ],
        }),
        // Its own cups took a part of the stock, and it uses all of it.
        need({
          ...{ shortfall_estimated: true, estimated: true },
          contributions: [
            { ...shares(["a", "50"])[0], amount_estimated: true },
            { ...shares(["c", "80", "30"])[0], shortfall_estimated: true },
          ],
        }),
        // Cups alone, with an exact 100 g at home.
        need({
          ...{ shortfall_estimated: true, estimated: true },
          contributions: [
            {
              ...shares(["a", "130", "30"])[0],
              ...{ amount_estimated: true, shortfall_estimated: true },
            },
          ],
        }),
      ],
      suggestions: [
        {
          food: "thyme",
          original: "thyme, to taste",
          requirements: ["t"],
          contributions: [thyme],
        },
        {
          food: "salt",
          original: "salt, to taste",
          requirements: ["s"],
          contributions: [{ ...thyme, status: "out" }],
        },
      ],
      warnings: [
        { code: "unresolved_line", dish_id: "a", text: "a good glug" },
        {
          code: "unread_part",
          dish_id: "a",
          text: "2 cloves garlic, crushed",
          fragments: ["crushed"],
        },
        { code: "unverified_substitute", dish_id: "b", text: "suet" },
        { code: "pending_scale", dish_id: "b", text: "1 bay leaf" },
        { code: "not_expanded", dish_id: "c", path: ["u"] },
      ],
    });
  const view = await openDinner();
  await click(view, "Show totals");
  const shown = await region();
  const needs = within(shown).getByRole("list", { name: "Combined needs" });
  const rows = [...needs.querySelectorAll(":scope > li")].map((li) =>
    [...li.querySelectorAll(":scope > p")].map((p) => p.textContent),
  );
  expect(rows.map((row) => row[1])).toEqual([
    "Stock uncertain \u00b7 up to 30 g short",
    "Stock unknown",
    "Short 10 g to 30 g",
    "Short at least 10 g",
    "Short, amount unknown",
    "Covered, going by an estimate",
    "On hand, amount not checked",
    "Running low, amount not checked",
    "Short about 0.03 kg",
    "Stock unknown \u00b7 No food is linked",
    "Short about 30 g",
    "Short about 30 g",
    "Short about 30 g",
  ]);
  for (const row of [rows[11], rows[12]])
    expect(row[0]).toBe(
      "Butter \u00b7 about 130 g needed \u00b7 100 g from stock",
    );
  expect(rows[10][0]).toBe(
    "Butter \u00b7 130 g needed \u00b7 about 100 g from stock",
  );
  expect(rows[8][0]).toBe(
    "Butter \u00b7 about 0.13\u20130.15 kg needed \u00b7 0.1 kg from stock",
  );
  for (const text of [
    /^Uncertain: something the dinner needs is not settled/,
    /Some optional ingredients are missing/,
    /Some lines compete for the same stock in more ways than were compared/,
    /links too many recipes, or links them too deeply/,
    /“a good glug” is not read as an ingredient.*dish 1: Steak/,
    /“crushed” in “2 cloves garlic, crushed” was not read\. Check this line yourself/,
    /suet: check this substitute yourself.*dish 2: Mash/,
    /“1 bay leaf” is not counted until you confirm/,
    /A linked recipe is not worked out.*dish 3: Sauce/,
    /dish 3: Sauce · 30 g · up to 30 g not covered/,
    /dish 1: Steak · 30 g · 10–30 g not covered/,
    /dish 2: Mash · 30 g · stock unknown/,
    /salt, to taste \(dish 2: Mash\) · Out/,
    /thyme, to taste \(dish 2: Mash\) · Stock unknown/,
  ])
    expect(within(shown).getByText(text)).toBeVisible();
});

test("a dish's linked recipes are edited there, saved with it and reopened", async () => {
  totals = (body) => {
    const made = body.dishes.find((d: MealDish) => d.id === "b");
    return worked({
      dishes: [
        linkedMash({ separate: !!made?.component_choices[0]?.separate }),
      ],
      needs: [
        need({
          contributions: [{ ...shares(["b", "50"])[0], batch_id: "batch" }],
        }),
      ],
    });
  };
  const view = await openDinner();
  expect(screen.queryByText("Linked recipes")).toBeNull();
  await click(view, "Show totals");
  expect(await region()).toHaveTextContent(
    "dish 2: Mash, for its Broth \u00b7 50 g",
  );
  const linked = screen.getByRole("region", {
    name: "Linked recipes in dish 2: Mash",
  });
  expect(linked).toHaveTextContent(/part of the meal totals/);
  // Every control names its dish.
  for (const control of linked.querySelectorAll<HTMLElement>(
    "input, select, button",
  ))
    expect(control).toHaveAccessibleName(/dish 2: Mash/);
  await view.user.selectOptions(
    within(linked).getByLabelText(
      "Scaling for bay leaf for Broth in dish 2: Mash",
    ),
    "fixed",
  );
  expect(previews()).toHaveLength(1);
  expect(await region()).toHaveTextContent(/Out of date/);
  expect(linked).toHaveTextContent(/Out of date/);
  await view.user.click(
    screen.getByLabelText("Make a separate batch for Broth in dish 2: Mash"),
  );
  await waitFor(() => expect(previews()).toHaveLength(2));
  const [choice] = previews()[1].body.dishes[1].component_choices;
  expect(choice).toMatchObject({
    path: ["u"],
    revision_id: "broth-1",
    output_id: "o",
    separate: true,
    selections: { leaf: { scale_mode: "fixed" } },
  });
  await click(view, "Save meal");
  await screen.findByText("Meal saved.");
  expect(writes()[0].body.dishes[1].component_choices).toEqual([choice]);
  view.unmount();
  forgetMealDrafts();
  const again = await openDinner();
  await click(again, "Show totals");
  expect(
    await screen.findByLabelText(
      "Make a separate batch for Broth in dish 2: Mash",
    ),
  ).toBeChecked();
  expect(
    screen.getByLabelText("Scaling for bay leaf for Broth in dish 2: Mash"),
  ).toHaveValue("fixed");
});

test("two dishes of one recipe share no control name", async () => {
  meals[0].dishes = [dish("b", "mash"), dish("b2", "mash")];
  totals = () =>
    worked({ dishes: [linkedMash(), { ...linkedMash(), dish_id: "b2" }] });
  const view = await openDinner();
  await click(view, "Show totals");
  await region();
  for (const name of ["dish 1: Mash", "dish 2: Mash"]) {
    const linked = screen.getByRole("region", {
      name: "Linked recipes in " + name,
    });
    const controls = linked.querySelectorAll<HTMLElement>("input, select");
    expect(controls).toHaveLength(3);
    for (const control of controls)
      expect(control).toHaveAccessibleName(new RegExp(name));
  }
});

const stockedMash = () => {
  const supply = {
    unit: "ml",
    needed: "200",
    stored: "0",
    bought: "0",
    made: "200",
    unresolved: "0",
    held: "0",
    sourcing: "make",
    stock_amount: null,
    coverage: "short",
    review: [],
    food: { id: "f", name: "Broth" },
    recorded: [],
  };
  return worked({ dishes: [linkedMash({ supply })] });
};
const brothBox = (name: string) =>
  screen.findByRole("textbox", {
    name: name + " Broth in dish 2: Mash (ml)",
  });
const brothChoice = {
  path: ["u"],
  revision_id: "broth-1",
  output_id: "o",
  separate: false,
  selections: {},
  measurement_context: "",
};

test.each([
  ["From stock for", "stock_amount"],
  ["Extra to make for", "extra_amount"],
])("%s takes an amount exactly as it is typed", async (label, field) => {
  totals = stockedMash;
  const view = await openDinner();
  await click(view, "Show totals");
  const box = await brothBox(label);
  for (const text of ["80", "2.5", "1/2", "12/5", "100/3", "1/16", "3/10"]) {
    await view.user.clear(box);
    for (let i = 0; i < text.length; i++) {
      await view.user.type(box, text[i]);
      expect(box).toHaveValue(text.slice(0, i + 1));
    }
  }
  await click(view, "Save meal");
  await screen.findByText("Meal saved.");
  expect(writes()[0].body.dishes[1].component_choices).toEqual([
    { ...brothChoice, [field]: "3/10" },
  ]);
});

test("a cleared stock amount goes back to automatic", async () => {
  totals = stockedMash;
  meals[0].dishes[1].component_choices = [
    { ...brothChoice, stock_amount: "80" },
  ];
  const view = await openDinner();
  await click(view, "Show totals");
  const box = await brothBox("From stock for");
  expect(box).toHaveValue("80");
  await view.user.clear(box);
  expect(box).toHaveValue("");
  await click(view, "Save meal");
  await screen.findByText("Meal saved.");
  const [choice] = writes()[0].body.dishes[1].component_choices;
  expect(choice.stock_amount).toBeUndefined();
});

test("a saved stock fraction shows as a decimal and stays exact until it is edited", async () => {
  totals = stockedMash;
  const saved = {
    ...brothChoice,
    stock_amount: "59147/250",
    extra_amount: "5/2",
  };
  meals[0].dishes[1].component_choices = [saved];
  const view = await openDinner();
  await click(view, "Show totals");
  const stock = await brothBox("From stock for");
  const extra = await brothBox("Extra to make for");
  expect(stock).toHaveValue("236.588");
  expect(extra).toHaveValue("2.5");
  await view.user.type(extra, "5");
  expect(extra).toHaveValue("2.55");
  expect(stock).toHaveValue("236.588");
  await click(view, "Save meal");
  await screen.findByText("Meal saved.");
  expect(writes()[0].body.dishes[1].component_choices).toEqual([
    { ...saved, extra_amount: "2.55" },
  ]);
});

const linkedChoice = (path: string) => ({
  path: [path],
  revision_id: "broth-1",
  output_id: "o",
  separate: true,
  selections: {},
  measurement_context: "",
});

test("a linked choice that no longer fits is named, then cleared", async () => {
  meals[0].dishes[0].component_choices = [
    linkedChoice("gone"),
    linkedChoice("kept"),
  ];
  const view = await openDinner();
  expect(
    screen.getByText(
      /^Not ready: .*dish 1: Steak needs its linked recipe choices cleared/,
    ),
  ).toBeVisible();
  await click(view, "Clear the choices that do not fit in dish 1: Steak");
  await screen.findByText("Ready to use.");
  await click(view, "Save meal");
  await screen.findByText("Meal saved.");
  expect(writes()[0].body.dishes[0].component_choices).toEqual([
    linkedChoice("kept"),
  ]);
});

test("replacing a dish or accepting its revision clears only the linked choices that cannot fit", async () => {
  meals[0].dishes[0].component_choices = [linkedChoice("kept")];
  meals[0].dishes[1].component_choices = [
    linkedChoice("gone"),
    linkedChoice("kept"),
  ];
  Object.assign(library[1], { revision_id: "mash-2", number: 2 });
  const view = await openDinner();
  await click(view, "Review changes to dish 2: Mash");
  await click(view, "Use current revision for dish 2: Mash");
  expect(
    await screen.findByText(
      "Cleared choices that no longer fit: 1 linked recipe",
    ),
  ).toBeVisible();
  await click(view, "Replace dish 1: Steak");
  await view.user.selectOptions(
    screen.getByLabelText(/Replace dish 1: Steak with|Replacement for dish 1/),
    "other",
  );
  await screen.findByText("Ready to use.");
  await click(view, "Save meal");
  await screen.findByText("Meal saved.");
  expect(
    writes()[0].body.dishes.map((d: MealDish) => d.component_choices),
  ).toEqual([[], [linkedChoice("kept")], []]);
});

test("a line left open says what stock picked, and its own choice comes back off", async () => {
  totals = () =>
    worked({
      dishes: [
        {
          dish_id: "c",
          recipe_id: "sauce",
          revision_id: "sauce-1",
          adjustments: [],
          requirements: [
            {
              id: "r-sauce",
              food: "oil",
              explicit: false,
              choices: sauceChoices[0].choices,
              choice: { id: "oil" },
            },
          ],
        },
      ],
    });
  const view = await openDinner();
  const picker = screen.getByLabelText(
    "Choice for 30 g butter or oil in dish 3: Sauce",
  );
  await view.user.selectOptions(picker, "Choose automatically");
  expect(screen.getByText(/Stock decides when/)).toBeVisible();
  await click(view, "Show totals");
  expect(
    await screen.findByText("Planned with oil, going by stock."),
  ).toBeVisible();
  expect(picker).toHaveValue("");
  expect(previews()[0].body.dishes[2].selections["r-sauce"]).toMatchObject({
    explicit: false,
  });
});

test("the included dishes go on the shopping list at their amounts, without totals or a save", async () => {
  const view = await openDinner();
  const button = () =>
    screen.getByRole("button", { name: "Add to shopping list" });
  await view.user.click(screen.getByLabelText("Include dish 2: Mash"));
  const factor = screen.getByLabelText("Factor for dish 1: Steak");
  await view.user.clear(factor);
  expect(button()).toBeDisabled();
  expect(button()).toHaveAccessibleDescription(/factor of each dish/);
  await view.user.type(factor, "3/2");
  await waitFor(() => expect(button()).toBeEnabled());
  await view.user.click(button());
  const [about, dishes] = vi.mocked(view.shopping.addRecipes).mock.calls[0];
  // The same after a reload, so that an add without an answer still shows here.
  expect(about).toBe("meal:dinner");
  expect(dishes).toEqual([
    {
      title: "Steak",
      left: [],
      sent: {
        recipe_id: "steak",
        scale: "3",
        selections: {},
        component_choices: [],
      },
    },
    {
      title: "Sauce",
      left: [],
      sent: {
        recipe_id: "sauce",
        scale: "2",
        selections: { "r-sauce": { choice_id: "oil", explicit: true } },
        component_choices: [],
      },
    },
  ]);
  expect(writes()).toEqual([]);
  expect(previews()).toEqual([]);

  // A recipe that changed is not reviewed yet, and the list takes only current ones.
  library[0].revision_id = "steak-2";
  await view.user.type(screen.getByLabelText("Meal multiplier"), "0");
  await waitFor(() =>
    expect(button()).toHaveAccessibleDescription(
      "This meal is not ready yet. The reasons are listed above.",
    ),
  );
  expect(button()).toBeDisabled();
});

test("words that are not on the list", async () => {
  remarks = { mash: "then 2 cups chicken broth", other: "not in this meal" };
  const view = await openDinner();
  await click(view, "Add to shopping list");
  const [, dishes] = vi.mocked(view.shopping.addRecipes).mock.calls[0];
  expect(dishes.map(({ title, left }) => [title, left])).toEqual([
    ["Steak", []],
    ["Mash", ["then 2 cups chicken broth"]],
    ["Sauce", []],
  ]);
});

test("words of a recipe that was archived or changed when the page opened", async () => {
  library[1].archived = true;
  remarks = { mash: "then 2 cups chicken broth" };
  const view = await openDinner();
  await click(view, "Unarchive recipe for dish 2: Mash");
  const add = screen.getByRole("button", { name: "Add to shopping list" });
  await waitFor(() => expect(add).toBeEnabled());
  // Sam changes a recipe, and the cook takes the change over.
  library[0].revision_id = "steak-2";
  remarks.steak = "then salt";
  await view.user.type(screen.getByLabelText("Meal multiplier"), "0");
  await view.user.click(
    await screen.findByRole("button", {
      name: "Review changes to dish 1: Steak",
    }),
  );
  await view.user.click(
    await screen.findByRole("button", {
      name: "Use current revision for dish 1: Steak",
    }),
  );
  await waitFor(() => expect(add).toBeEnabled());
  await view.user.click(add);
  const [, dishes] = vi.mocked(view.shopping.addRecipes).mock.calls[0];
  expect(dishes.map(({ left }) => left)).toEqual([
    ...[["then salt"], ["then 2 cups chicken broth"], []],
  ]);
});

test("nothing is added while nobody can say what is left out", async () => {
  const usual = request.getMockImplementation()!;
  let fails = true;
  request.mockImplementation((async (path: string, ...rest: []) => {
    if (path === "/recipe-summaries" && fails) throw new TypeError("offline");
    return usual(path, ...rest);
  }) as never);
  const view = await openDinner();
  const add = screen.getByRole("button", { name: "Add to shopping list" });
  await waitFor(() =>
    expect(add).toHaveAccessibleDescription(/^The recipes could not load/),
  );
  expect(add).toBeDisabled();
  fails = false;
  await click(view, "Try again");
  await waitFor(() => expect(add).toBeEnabled());
});

test("an optional line follows the usual choice until the cook makes one", async () => {
  sauceChoices[0].optional = true;
  sauceChoices[0].included = false;
  try {
    const view = await openDinner();
    const box = screen.getByLabelText(
      /Include optional .*in dish 3: Sauce|Include 30 g butter or oil in dish 3/,
    );
    expect(box).not.toBeChecked();
    await view.user.click(box);
    expect(box).toBeChecked();
    await click(view, "Show totals");
    await region();
    expect(previews()[0].body.dishes[2].selections["r-sauce"]).toMatchObject({
      included: true,
      inclusion_explicit: true,
    });
  } finally {
    sauceChoices[0].optional = false;
    sauceChoices[0].included = true;
  }
});

test("totals refused for a newer meal keep the draft beside the saved version", async () => {
  const view = await openDinner();
  await view.user.type(screen.getByLabelText("Meal name"), "!");
  meals = meals.map((m) => ({ ...m, version: 2, name: "Sunday" }));
  request.mockImplementation((async (
    path: string,
    method?: string,
    body?: unknown,
  ) => {
    if (path === "/meals/preview")
      throw new RequestError("This meal changed.", 409, {
        code: "meal_changed",
        version: 2,
      });
    return fake(path, method, body);
  }) as typeof request);
  await click(view, "Show totals");
  expect(
    await screen.findByRole("region", { name: "Saved version" }),
  ).toHaveTextContent("Sunday");
  expect(screen.getByLabelText("Meal name")).toHaveValue("Steak dinner!");
  expect(screen.queryByRole("region", { name: "Meal totals" })).toBeNull();
});

test("a dish that cannot be worked out is named", async () => {
  const view = await openDinner();
  request.mockImplementation((async (
    path: string,
    method?: string,
    body?: unknown,
  ) => {
    if (path === "/meals/preview")
      throw new RequestError("Scaled allocations exceed the total", 422, {
        code: "invalid_request",
        dish_id: "b",
      });
    return fake(path, method, body);
  }) as typeof request);
  await click(view, "Show totals");
  expect(
    await screen.findByText(
      "Totals not worked out. dish 2: Mash: Scaled allocations exceed the total",
    ),
  ).toBeVisible();
});

test("late totals reach no edited plan, other meal or other account", async () => {
  const view = await openDinner();
  let release = holdNext("/meals/preview");
  await click(view, "Show totals");
  await view.user.click(screen.getByLabelText("Include dish 3: Sauce"));
  await release();
  expect(screen.getByText(/The plan changed while/)).toBeVisible();
  expect(screen.queryByRole("region", { name: "Meal totals" })).toBeNull();

  release = holdNext("/meals/preview");
  await click(view, "Show totals");
  await click(view, "All meals");
  await click(view, "New meal");
  await release();
  expect(screen.queryByRole("region", { name: "Meal totals" })).toBeNull();
  expect(screen.queryByText(/Working out/)).toBeNull();

  await pick(view, "steak");
  release = holdNext("/meals/preview");
  await click(view, "Show totals");
  sessionStorage.setItem("platform-token", "bob");
  await release();
  expect(screen.queryByRole("region", { name: "Meal totals" })).toBeNull();
  expect(view.signOut).not.toHaveBeenCalled();
});

test("signing out clears linked choices and totals from the tab", async () => {
  meals[0].dishes[0].component_choices = [linkedChoice("kept")];
  const view = await openDinner();
  await view.user.type(screen.getByLabelText("Meal name"), "!");
  await click(view, "Show totals");
  await region();
  expect(JSON.stringify(sessionStorage)).toContain("broth-1");
  await act(async () => {
    sessionStorage.removeItem("platform-token");
    clearPrivateDrafts();
    forgetMealDrafts();
  });
  expect(JSON.stringify(sessionStorage)).not.toContain("broth-1");
  view.unmount();
  sessionStorage.setItem("platform-token", "bob");
  mount();
  await screen.findByRole("button", { name: /Steak dinner/ });
  expect(screen.queryByRole("region", { name: "Meal totals" })).toBeNull();
  expect(screen.queryByText(/Steak dinner!/)).toBeNull();
});

test("signing out after a save sends no request for the list", async () => {
  const view = await openDinner();
  await click(view, "Save meal");
  await screen.findByText("Meal saved.");
  await wait();
  const before = sent.length;
  await act(async () => {
    sessionStorage.removeItem("platform-token");
    clearPrivateDrafts();
    forgetMealDrafts();
  });
  await wait();
  expect(sent.slice(before)).toEqual([]);
});

test("a list asked for before a save cannot hide the meal it made", async () => {
  const view = await supper();
  const gates: Record<string, () => void> = {};
  request.mockImplementation((async (
    path: string,
    method = "GET",
    body?: unknown,
  ) => {
    const key = `${method} ${path}`;
    // The list is read before the save, and both answers wait.
    const result = key === "GET /meals" && (await fake(path));
    if (/^(GET|POST) \/meals$/.test(key) && !gates[key])
      await new Promise<void>((done) => {
        gates[key] = done;
      });
    return result || fake(path, method, body);
  }) as typeof request);
  await click(view, "Save meal");
  await click(view, "All meals");
  await wait();
  await act(async () => gates["POST /meals"]());
  await wait();
  expect(screen.getByRole("button", { name: /^Supper/ })).toBeVisible();
  await act(async () => gates["GET /meals"]());
  await wait();
  expect(screen.getByRole("button", { name: /^Supper/ })).toBeVisible();
});

test("a draft stored without linked choices opens with none", async () => {
  const view = await supper();
  view.unmount();
  const key = Object.keys(sessionStorage).find((k) => k.includes("draft"))!;
  const old = JSON.parse(sessionStorage.getItem(key)!);
  for (const work of old.value)
    for (const d of work.draft.dishes) delete d.component_choices;
  sessionStorage.setItem(key, JSON.stringify(old));
  const again = reload();
  await click(again, "Show totals");
  await region();
  expect(previews()[0].body.dishes[0].component_choices).toEqual([]);
});

/** What the server draws the dinner from: each dish takes butter at its own factor. */
const drawnDinner = (body: any) => {
  const dishes = reviewed(body.multiplier, body.dishes).dishes.filter(
    (d) => d.included,
  );
  return planOf(
    dishes.map((d) => ({
      ...dishOf(
        d.id,
        recipeOf(d.reviewed!.title, { butter: "10 g butter" }, [
          "Cook " + d.recipe_id,
        ]),
        d.effective_factor,
      ),
      recipe_id: d.recipe_id,
      revision_id: d.revision_id,
    })),
  );
};
const card = (name: string) => screen.queryByRole("article", { name });
const reading = () => screen.getByRole("region", { name: "Meal to read" });

test("the open view follows portions, a replacement and an omission", async () => {
  totals = drawnDinner;
  const view = await openDinner();
  expect(previews()).toHaveLength(0);
  await click(view, "Read the meal");
  expect(await screen.findByRole("table")).toBeVisible();
  // Opening the view does not open the totals.
  expect(screen.queryByRole("region", { name: "Meal totals" })).toBeNull();
  const amounts = () => screen.getByRole("list", { name: "Planned amounts" });
  expect(amounts()).toHaveTextContent("dish 1: Steak · 2×");
  await view.user.click(screen.getByRole("button", { name: /^Trace .*Steak/ }));
  expect(screen.getByText(/^Tracing/)).toHaveTextContent("dish 1: Steak");

  await view.user.type(
    screen.getByLabelText("Meal multiplier"),
    "{Backspace}4",
  );
  await waitFor(() => expect(amounts()).toHaveTextContent("Steak · 4×"));
  expect(screen.getByRole("table")).toHaveTextContent("Plan: 40 g butter");

  await click(view, "Replace dish 1: Steak");
  await view.user.selectOptions(
    screen.getByLabelText("Replacement for dish 1: Steak"),
    "other",
  );
  expect(
    await screen.findByRole("article", { name: /^Cook other/ }),
  ).toBeVisible();
  expect(reading()).not.toHaveTextContent("Steak");
  // Cooking starts from totals on screen, not from reading.
  expect(startButton()).toHaveAccessibleDescription(
    "Show the totals before you start.",
  );
  expect(screen.queryByText(/^Tracing/)).toBeNull();

  await view.user.click(screen.getByLabelText("Include dish 2: Mash"));
  await waitFor(() => expect(card("Cook mash (dish 2: Mash)")).toBeNull());
  await waitFor(() => expect(card("Cook sauce (dish 3: Sauce)")).toBeVisible());
  expect(within(reading()).queryByText(/Mash/)).toBeNull();
});

test("a late preview draws no earlier plan, other meal or other account", async () => {
  totals = drawnDinner;
  const view = await openDinner();
  let release = holdNext("/meals/preview");
  await click(view, "Read the meal");
  await view.user.click(screen.getByLabelText("Include dish 3: Sauce"));
  await waitFor(() => expect(card("Cook steak (dish 1: Steak)")).toBeVisible());
  await release();
  expect(card("Cook sauce (dish 3: Sauce)")).toBeNull();

  release = holdNext("/meals/preview");
  await view.user.click(screen.getByLabelText("Include dish 3: Sauce"));
  // Nothing of the earlier plan stays while the newer one is on its way.
  expect(within(reading()).queryByRole("table")).toBeNull();
  await click(view, "All meals");
  await click(view, "New meal");
  await release();
  expect(screen.queryByRole("region", { name: "Meal to read" })).toBeNull();
  expect(screen.queryByRole("table")).toBeNull();

  await pick(view, "steak");
  release = holdNext("/meals/preview");
  await click(view, "Read the meal");
  sessionStorage.setItem("platform-token", "bob");
  await release();
  expect(screen.queryByRole("table")).toBeNull();
  expect(view.signOut).not.toHaveBeenCalled();
});

test("undoing an edit before its preview returns keeps the diagram", async () => {
  totals = drawnDinner;
  const view = await openDinner();
  await click(view, "Read the meal");
  await screen.findByRole("table");
  const release = holdNext("/meals/preview");
  const sauce = screen.getByLabelText("Include dish 3: Sauce");
  await view.user.click(sauce);
  expect(screen.queryByRole("table")).toBeNull();
  await view.user.click(sauce);
  await release();
  expect(card("Cook sauce (dish 3: Sauce)")).toBeVisible();
  expect(within(reading()).queryByRole("alert")).toBeNull();
});

test("opening the meal to read keeps totals that are on their way", async () => {
  totals = (body) => ({ ...drawnDinner(body), needs: [need()] });
  const view = await openDinner();
  await click(view, "Show totals");
  expect(await region()).toHaveTextContent("Short 30 g");
  // Someone buys butter before the cook asks again.
  totals = (body) => ({
    ...drawnDinner(body),
    needs: [need({ status: "sufficient" })],
  });
  const release = holdNext("/meals/preview");
  await click(view, "Show totals");
  await click(view, "Read the meal");
  await release();
  expect(await region()).toHaveTextContent("Covered");
});

test("a refresh of the totals that fails keeps the ones shown", async () => {
  const view = await openDinner();
  await click(view, "Show totals");
  await region();
  request.mockImplementation((async (path: string, m?: string, b?: unknown) => {
    if (path === "/meals/preview") throw new RequestError("Too busy.", 503);
    return fake(path, m, b);
  }) as typeof request);
  await click(view, "Show totals");
  expect(await screen.findByRole("alert")).toHaveTextContent("Too busy.");
  expect(await region()).toHaveTextContent("Short 30 g");
});

test.each(["before", "after"])(
  "a refresh refused %s the meal is opened to read draws no diagram",
  async (order) => {
    totals = drawnDinner;
    const view = await openDinner();
    await click(view, "Show totals");
    await region();
    const fail = holdNext("/meals/preview", new RequestError("Too busy.", 503));
    await click(view, "Show totals");
    if (order === "after") await click(view, "Read the meal");
    await fail();
    const release = holdNext("/meals/preview");
    if (order === "after") {
      expect(within(reading()).getByRole("alert")).toBeVisible();
      await click(view, "Try again");
    } else await click(view, "Read the meal");
    expect(within(reading()).queryByRole("table")).toBeNull();
    // An edit that is undone meanwhile still ends in a diagram.
    const releaseEdit = holdNext("/meals/preview");
    const sauce = screen.getByLabelText("Include dish 3: Sauce");
    await view.user.click(sauce);
    await view.user.click(sauce);
    await release();
    await releaseEdit();
    expect(await within(reading()).findByRole("table")).toBeVisible();
  },
);

test("a meal with every dish left out says so", async () => {
  totals = drawnDinner;
  const view = await openDinner();
  await click(view, "Read the meal");
  await screen.findByRole("table");
  for (const name of ["dish 1: Steak", "dish 2: Mash", "dish 3: Sauce"])
    await view.user.click(screen.getByLabelText("Include " + name));
  await waitFor(() =>
    expect(reading()).toHaveTextContent("include at least one dish"),
  );
  for (const name of ["dish 3: Sauce", "dish 2: Mash", "dish 1: Steak"])
    await click(view, "Remove " + name);
  expect(screen.queryByRole("region", { name: "Meal to read" })).toBeNull();
});

test("an unready, refused or outdated preview draws nothing and keeps the draft", async () => {
  totals = drawnDinner;
  library[0].archived = true;
  const view = await openDinner();
  await click(view, "Read the meal");
  await waitFor(() =>
    expect(reading()).toHaveTextContent("dish 1: Steak needs unarchiving"),
  );
  expect(within(reading()).queryByRole("table")).toBeNull();
  await click(view, "Unarchive recipe for dish 1: Steak");
  expect(await screen.findByRole("table")).toBeVisible();

  const refuse = (error: Error) =>
    request.mockImplementation((async (
      path: string,
      method?: string,
      body?: unknown,
    ) => {
      if (path === "/meals/preview") throw error;
      return fake(path, method, body);
    }) as typeof request);
  refuse(new RequestError("Too busy.", 503));
  await view.user.type(screen.getByLabelText("Meal multiplier"), "0");
  expect(await within(reading()).findByRole("alert")).toHaveTextContent(
    "Too busy.",
  );
  expect(within(reading()).queryByRole("table")).toBeNull();
  request.mockImplementation(fake);
  await click(view, "Try again");
  expect(await screen.findByRole("table")).toBeVisible();

  meals = meals.map((m) => ({ ...m, version: 2, name: "Sunday" }));
  refuse(
    new RequestError("This meal changed.", 409, {
      code: "meal_changed",
      version: 2,
    }),
  );
  await view.user.type(screen.getByLabelText("Meal multiplier"), "{Backspace}");
  expect(
    await screen.findByRole("region", { name: "Saved version" }),
  ).toHaveTextContent("Sunday");
  expect(within(reading()).queryByRole("table")).toBeNull();
  expect(screen.getByLabelText("Meal multiplier")).toHaveValue("2");
});

test("saving keeps the meal open to read, and another meal starts closed", async () => {
  totals = drawnDinner;
  const view = await openDinner();
  await click(view, "Read the meal");
  await screen.findByRole("table");
  await view.user.type(screen.getByLabelText("Meal name"), "!");
  await click(view, "Save meal");
  await screen.findByText("Meal saved.");
  await waitFor(() => expect(screen.getByRole("table")).toBeVisible());
  await click(view, "All meals");
  await click(view, /Steak dinner!/);
  await screen.findByText("Ready to use.");
  expect(screen.queryByRole("region", { name: "Meal to read" })).toBeNull();
});

const startButton = () => screen.getByRole("button", { name: "Start cooking" });
const starts = () => sent.filter((s) => s.path === "/cook-sessions");
async function showTotals(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    screen.getByRole("button", { name: /^(Show|Update) totals$/ }),
  );
  await waitFor(() => expect(startButton()).toBeEnabled());
}

test("cooking starts from exactly the totals on screen, or says why it cannot", async () => {
  const { user, props } = await openDinner();
  expect(startButton()).toBeDisabled();
  expect(startButton()).toHaveAccessibleDescription(
    "Show the totals before you start.",
  );
  await showTotals(user);
  await user.type(screen.getByLabelText("Meal multiplier"), "0");
  expect(startButton()).toHaveAccessibleDescription(/The plan changed/);
  await showTotals(user);
  const [, { body: asked }] = sent.filter((s) => s.path === "/meals/preview");
  await user.click(startButton());
  await waitFor(() => expect(props.onCook).toHaveBeenCalledWith("cooking"));
  expect(starts()[0].body).toEqual({
    ...asked,
    operation_id: expect.any(String),
    preview_digest: "digest",
  });
  expect(asked).toMatchObject({
    multiplier: "20",
    meal_id: "dinner",
    version: 1,
  });
  expect(writes().map((s) => s.path)).toEqual(["/cook-sessions"]);
});

test("a one-off meal starts without being saved, once however often it is retried", async () => {
  const { user, props } = mount();
  await user.click(await screen.findByRole("button", { name: "New meal" }));
  await user.selectOptions(await screen.findByLabelText("Add a dish"), "mash");
  await showTotals(user);
  let lostOnce = false;
  startCooking = () => {
    if (lostOnce) return { id: "cooking" };
    lostOnce = true;
    throw new TypeError("Failed to fetch");
  };
  await user.click(startButton());
  expect(await screen.findByText(/cooking may have started/)).toBeVisible();
  await user.click(startButton());
  await waitFor(() => expect(props.onCook).toHaveBeenCalledTimes(1));
  expect(starts()[1].body).toEqual(starts()[0].body);
  expect(starts()[0].body.meal_id).toBeUndefined();
});

test("a refused start keeps the plan, names the dish and shows the totals again", async () => {
  const { user, props } = await openDinner();
  await user.type(screen.getByLabelText("Meal name"), " tonight");
  await showTotals(user);
  Object.assign(library[1], { revision_id: "mash-2", number: 2 });
  startCooking = () => {
    throw new RequestError("A recipe in this plan changed.", 409, {
      code: "recipe_changed",
      dish_id: "b",
      current_revision: "mash-2",
    });
  };
  await user.click(startButton());
  expect(await screen.findByText(/^Cooking did not start/)).toHaveTextContent(
    "Dish 2: Mash. A recipe in this plan changed.",
  );
  expect(
    await screen.findByText(/revision 2 is newer than the reviewed revision 1/),
  ).toBeVisible();
  expect(startButton()).toBeDisabled();
  expect(startButton()).toHaveAccessibleDescription(/not ready/);
  expect(screen.getByLabelText("Meal name")).toHaveValue(
    "Steak dinner tonight",
  );
  expect(titles()).toEqual(["Steak", "Mash", "Sauce"]);
  expect(props.onCook).not.toHaveBeenCalled();
});

test("a start refused for linked recipes names them", async () => {
  totals = () => {
    const plan = worked();
    Object.assign(plan.dishes[1], {
      uses: [
        {
          path: ["left"],
          label: "Left",
          title: "Gravy",
          amount: "100",
          unit: "g",
          flags: ["changed"],
          batch_id: null,
        },
      ],
      batches: [],
    });
    return plan;
  };
  startCooking = () => {
    throw new RequestError(
      "A linked recipe needs review before cooking.",
      409,
      {
        code: "linked_recipe_changed",
        dish_id: "b",
        paths: [["left"]],
      },
    );
  };
  const { user } = await openDinner();
  await showTotals(user);
  await user.click(startButton());
  expect(await screen.findByText(/^Cooking did not start/)).toHaveTextContent(
    "Dish 2: Mash. A linked recipe needs review before cooking. Review Gravy.",
  );
});

test("a linked use that was not worked out still shows its scaled amount", async () => {
  const pesto = {
    path: ["p"],
    label: "Pesto",
    title: null,
    revision_id: null,
    output_id: null,
    amount: "100",
    unit: "g",
    demand: null,
    demand_unit: null,
    separate: false,
    flags: ["unlinked"],
    reviewed: null,
    current: null,
    batch_id: null,
  };
  const supply = {
    unit: "g",
    needed: "200",
    stored: "0",
    bought: "0",
    made: "0",
    unresolved: "200",
    held: "0",
    sourcing: "make",
    stock_amount: null,
    coverage: "unknown",
    review: [],
    food: null,
    recorded: [],
  };
  totals = () =>
    worked({
      dishes: [
        {
          dish_id: "b",
          recipe_id: "mash",
          revision_id: "mash-1",
          adjustments: [],
          requirements: [],
          uses: [{ ...pesto, supply }],
          batches: [],
        },
      ],
      needs: [],
    });
  const view = await openDinner();
  await click(view, "Show totals");
  expect(
    await screen.findByRole("region", {
      name: "Linked recipes in dish 2: Mash",
    }),
  ).toHaveTextContent("Pesto in dish 2: Mash · Needs 200 g");
});

test.each(["the plan", "its stock"])(
  "after an unconfirmed start, a change to %s no longer promises one start",
  async (what) => {
    const { user, props } = await openDinner();
    await showTotals(user);
    startCooking = () => {
      throw new TypeError("Failed to fetch");
    };
    await user.click(startButton());
    expect(await screen.findByText(/It will not start twice/)).toBeVisible();
    if (what === "the plan")
      await user.type(screen.getByLabelText("Meal multiplier"), "0");
    else digest = "recounted";
    await user.click(
      screen.getByRole("button", { name: /^(Show|Update) totals$/ }),
    );
    expect(await screen.findByText(/can start another/)).toHaveTextContent(
      "Look first at what is cooking, at the bottom of the page.",
    );
    expect(screen.queryByText(/It will not start twice/)).toBeNull();
    await waitFor(() => expect(startButton()).toBeEnabled());
    startCooking = () => {
      throw new RequestError("Include at least one dish", 422);
    };
    await user.click(startButton());
    // This refusal says nothing about the first start.
    expect(await screen.findByText(/^Cooking did not start/)).toBeVisible();
    expect(screen.getByText(/can start another/)).toBeVisible();
    expect(props.onCook).not.toHaveBeenCalled();
  },
);

const inKitchen = (view: ReturnType<typeof mount>, on = true) =>
  view.rerender(<Meals {...view.props} kitchen={on} />);

test("kitchen view says that the plan is unsaved", async () => {
  totals = drawnDinner;
  const view = await openDinner();
  await click(view, "Read the meal");
  await screen.findByRole("table");
  inKitchen(view);
  expect(screen.getByRole("heading", { name: "Steak dinner" })).toBeVisible();
  expect(screen.queryByText(/^Not saved/)).toBeNull();
  inKitchen(view, false);
  await view.user.type(screen.getByLabelText("Factor for dish 2: Mash"), "0");
  await screen.findByText(/dish 2: Mash · 3×/);
  inKitchen(view);
  expect(
    screen.getByText("Not saved to the household · unsaved changes."),
  ).toBeVisible();
});

test("a refused preview in kitchen view says why and keeps the draft", async () => {
  totals = drawnDinner;
  const view = await openDinner();
  await view.user.type(screen.getByLabelText("Meal multiplier"), "0");
  const refusePreview = (error: Error) =>
    request.mockImplementation((async (path: string, m?: string, b?: any) => {
      if (path === "/meals/preview") throw error;
      return fake(path, m, b);
    }) as typeof request);
  refusePreview(new RequestError("Too busy.", 503));
  await click(view, "Read the meal");
  inKitchen(view);
  expect(await within(reading()).findByRole("alert")).toHaveTextContent(
    "Too busy.",
  );

  meals = meals.map((m) => ({ ...m, version: 2, name: "Sunday" }));
  refusePreview(
    new RequestError("This meal changed.", 409, {
      code: "meal_changed",
      version: 2,
    }),
  );
  await click(view, "Try again");
  expect(
    await screen.findByText(/Exit kitchen view to choose a version/),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Keep my draft" })).toBeNull();

  inKitchen(view, false);
  expect(
    screen.getByRole("region", { name: "Saved version" }),
  ).toHaveTextContent("Sunday");
  expect(screen.getByLabelText("Meal multiplier")).toHaveValue("20");
  request.mockImplementation(fake);
  await click(view, "Keep my draft");
  inKitchen(view);
  if (screen.queryByRole("button", { name: "Try again" }))
    await click(view, "Try again");
  expect(await screen.findByRole("table")).toBeVisible();
});

test("reading, kitchen view and print do not unlock Start", async () => {
  totals = drawnDinner;
  const view = await openDinner();
  await click(view, "Read the meal");
  await screen.findByRole("table");
  await click(view, "Recipe");
  inKitchen(view);
  act(() => void window.dispatchEvent(new Event("beforeprint")));
  expect(document.querySelector("[data-print-sheet]")).toHaveTextContent(
    "Steak dinner",
  );
  act(() => void window.dispatchEvent(new Event("afterprint")));
  inKitchen(view, false);
  expect(startButton()).toBeDisabled();
  expect(startButton()).toHaveAccessibleDescription(
    "Show the totals before you start.",
  );
});

test("a kept draft starts on the first press, unless stock changed", async () => {
  const view = await openDinner();
  await view.user.type(screen.getByLabelText("Meal name"), " tonight");
  await showTotals(view.user);
  // As the server does: the version first, then what was reviewed.
  startCooking = (body) => {
    const code =
      body.version !== meals[0].version
        ? "meal_changed"
        : body.preview_digest !== digest
          ? "preview_changed"
          : null;
    if (code) throw new RequestError("It changed.", 409, { code });
    return { id: "cooking" };
  };
  const saveElsewhere = async () => {
    meals = meals.map((m) => ({ ...m, version: m.version + 1 }));
    await click(view, "Save meal");
    await click(view, "Keep my draft");
  };
  await saveElsewhere();
  digest = "counted again";
  await view.user.click(startButton());
  expect(await screen.findByText(/^Cooking did not start/)).toBeVisible();
  expect(view.props.onCook).not.toHaveBeenCalled();
  await waitFor(() => expect(startButton()).toBeEnabled());

  await saveElsewhere();
  await view.user.click(startButton());
  await waitFor(() => expect(view.props.onCook).toHaveBeenCalledTimes(1));
  expect(starts().map((s) => s.body.version)).toEqual([2, 3]);
  expect(starts()[1].body.preview_digest).toBe("counted again");
  expect(starts()[1].body.dishes).toEqual(starts()[0].body.dishes);
});

test("a start that nobody confirmed is found again after keeping the draft", async () => {
  const view = await openDinner();
  await showTotals(view.user);
  let lost = true;
  startCooking = () => {
    if (!lost) return { id: "cooking" };
    lost = false;
    throw new TypeError("Failed to fetch");
  };
  await view.user.click(startButton());
  await screen.findByText(/cooking may have started/);
  meals = meals.map((m) => ({ ...m, version: 2 }));
  await view.user.type(screen.getByLabelText("Meal name"), "!");
  await click(view, "Save meal");
  await click(view, "Keep my draft");
  expect(screen.getByText(/It will not start twice/)).toBeVisible();
  await view.user.click(startButton());
  await waitFor(() => expect(view.props.onCook).toHaveBeenCalledTimes(1));
  expect(starts()).toHaveLength(2);
  expect(starts()[1].body).toEqual(starts()[0].body);
});

test("a late preview or default format reaches no other meal, account or choice", async () => {
  totals = drawnDinner;
  const view = await openDinner();
  const format = (name: string) =>
    screen.getByRole("button", { name }).getAttribute("aria-pressed");
  let release = holdNext("/preferences/recipe-view");
  await click(view, "Read the meal");
  await click(view, "Recipe");
  await release();
  expect(format("Recipe")).toBe("true");

  // Closed and opened again, the first answer belongs to nobody.
  await click(view, "Read the meal");
  release = holdNext("/preferences/recipe-view");
  await click(view, "Read the meal");
  await click(view, "All meals");
  usual = "traditional";
  await click(view, "New meal");
  await pick(view, "steak");
  request.mockImplementation(fake);
  await click(view, "Read the meal");
  await release();
  expect(format("Recipe")).toBe("true");

  await click(view, "Read the meal");
  usual = "engineering";
  release = holdNext("/preferences/recipe-view");
  await click(view, "Read the meal");
  sessionStorage.setItem("platform-token", "bob");
  await release();
  expect(format("Recipe")).toBe("true");
  expect(view.signOut).not.toHaveBeenCalled();
});

const deletes = () => writes().filter((s) => s.method === "DELETE");
const asking = () =>
  screen.findByRole("group", { name: "Delete “Steak dinner”?" });

test("deleting a meal says what stays, and nothing happens until it is confirmed", async () => {
  const view = await openDinner();
  await click(view, "Delete meal");
  const group = await asking();
  expect(group).toHaveFocus();
  expect(group).toHaveTextContent(
    "Its recipes, its cook records and what it put on the shopping list stay.",
  );
  expect(group).not.toHaveTextContent("unsaved changes");

  await click(view, "Keep meal");
  expect(screen.queryByRole("group", { name: /Delete/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Delete meal" })).toHaveFocus();
  expect(deletes()).toEqual([]);

  await click(view, "Delete meal");
  await click(view, "Confirm delete meal");
  expect(await screen.findByText("“Steak dinner” was deleted.")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Saved meals" })).toHaveFocus();
  expect(await screen.findByText("No saved meals.")).toBeVisible();
  expect(deletes()).toEqual([
    {
      path: "/meals/dinner",
      method: "DELETE",
      body: { operation_id: expect.any(String), version: 1 },
    },
  ]);
});

test("deleting a meal drops its draft, after saying so", async () => {
  const view = await openDinner();
  await view.user.type(screen.getByLabelText("Meal name"), "!");
  await click(view, "Delete meal");
  expect(await asking()).toHaveTextContent(
    "Your unsaved changes to it are lost.",
  );
  await click(view, "Confirm delete meal");
  await screen.findByText("“Steak dinner” was deleted.");
  view.unmount();
  reload();
  await screen.findByText("No saved meals.");
  expect(screen.queryByText(/unsaved/)).toBeNull();
});

test("a one-off meal has nothing to delete", async () => {
  await supper();
  expect(screen.queryByRole("button", { name: "Delete meal" })).toBeNull();
});

test("a delete refused while cooking says what to finish and keeps the meal", async () => {
  const view = await openDinner();
  cooking =
    "Finish or abandon cooking before you delete this meal: “Steak dinner” started by mia.";
  await click(view, "Delete meal");
  await click(view, "Confirm delete meal");
  expect(await screen.findByRole("alert")).toHaveTextContent(cooking);
  expect(await asking()).toHaveFocus();
  expect(titles()).toEqual(["Steak", "Mash", "Sauce"]);
  cooking = "";
  await click(view, "Confirm delete meal");
  await screen.findByText("“Steak dinner” was deleted.");
});

test("a delete whose reply was lost is asked again as the same one", async () => {
  const view = await openDinner();
  await click(view, "Delete meal");
  await lose(view, "Confirm delete meal");
  expect(await asking()).toHaveFocus();
  await click(view, "Confirm delete meal");
  await screen.findByText("“Steak dinner” was deleted.");
  const [first, second] = deletes();
  expect(second).toEqual(first);
});

test("a meal saved elsewhere is shown before it can be deleted", async () => {
  const view = await openDinner();
  meals = [{ ...meals[0], version: 2, name: "Sunday" }];
  await click(view, "Delete meal");
  await click(view, "Confirm delete meal");
  const other = await screen.findByRole("region", { name: "Saved version" });
  expect(within(other).getByText(/Sunday/)).toBeVisible();
  expect(meals).toHaveLength(1);
  await click(view, "Use the saved meal");
  await screen.findByDisplayValue("Sunday");
  await click(view, "Delete meal");
  await click(view, "Confirm delete meal");
  await screen.findByText("“Sunday” was deleted.");
  expect(deletes().map((d) => d.body.version)).toEqual([1, 2]);
});

test("a delete that lands after leaving clears the meal from the list", async () => {
  const view = await openDinner();
  let go = () => {};
  const gate = new Promise<void>((done) => {
    go = done;
  });
  request.mockImplementation((async (
    path: string,
    method?: string,
    body?: unknown,
  ) => {
    if (method === "DELETE") await gate;
    return fake(path, method, body);
  }) as typeof request);
  await click(view, "Delete meal");
  await click(view, "Confirm delete meal");
  await click(view, "All meals");
  await screen.findByRole("button", { name: /^Steak dinner/ });
  await act(async () => go());
  await screen.findByText("No saved meals.");
});

test("a meal deleted elsewhere is gone, and unsaved work on it can become a new one", async () => {
  const view = await openDinner();
  await view.user.type(screen.getByLabelText("Meal name"), "!");
  meals = [];
  await click(view, "All meals");
  await click(view, "Open draft of Steak dinner");
  expect(await screen.findByLabelText("Meal name")).toHaveValue(
    "Steak dinner!",
  );
  await click(view, "Save meal");
  expect(await screen.findByRole("alert")).toHaveTextContent("Meal not found");
  await click(view, "Save as new meal");
  await screen.findByText("Meal saved.");
  expect(meals.map((m) => m.name)).toEqual(["Steak dinner!"]);

  meals = [];
  await click(view, "Delete meal");
  await click(view, "Confirm delete meal");
  await screen.findByText("“Steak dinner!” was already deleted.");
});

test("unsaved changes, another version and a one-off meal cannot finish together", async () => {
  const startMeal = vi.fn(async () => null);
  const cooking = { ...renderHook(useCooking).result.current, startMeal };
  const props = {
    ...{ onMissing: vi.fn(), onClose: vi.fn() },
    ...{ onOpenRecipe: vi.fn(), onCook: vi.fn() },
  };
  const user = userEvent.setup();
  renderPanel(
    <CookingContext.Provider value={cooking}>
      <Meals {...props} />
    </CookingContext.Provider>,
  );
  const press = () => screen.getByRole("button", { name: "Finish together" });
  await user.click(await screen.findByRole("button", { name: "New meal" }));
  await user.selectOptions(await screen.findByLabelText("Add a dish"), "mash");
  expect(press()).toBeDisabled();
  expect(press()).toHaveAccessibleDescription("Save the meal first.");
  const differ = /“Start cooking” is for a cook of its own/;
  expect(screen.queryByText(differ)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Discard changes" }));
  if (!screen.queryByRole("button", { name: /Steak dinner/ }))
    await user.click(screen.getByRole("button", { name: "All meals" }));
  await user.click(await screen.findByRole("button", { name: /Steak dinner/ }));
  await waitFor(() => expect(press()).toBeEnabled());
  expect(screen.getByText(differ)).toBeVisible();
  await user.click(press());
  expect(startMeal).toHaveBeenCalledWith("dinner", expect.any(Function));
  const [, titleOf] = startMeal.mock.calls[0] as unknown as [
    string,
    (id: string) => string | undefined,
  ];
  expect([titleOf("b"), titleOf("new")]).toEqual(["Mash", undefined]);
  await user.click(
    screen.getByRole("button", { name: "Move up dish 2: Mash" }),
  );
  expect(press()).toHaveAccessibleDescription(
    "Save or discard your changes first.",
  );
  meals = [{ ...meals[0], version: 2, name: "Sunday" }];
  await user.click(screen.getByRole("button", { name: "Save meal" }));
  await screen.findByRole("region", { name: "Saved version" });
  expect(press()).toBeDisabled();
  expect(press()).toHaveAccessibleDescription(
    "Choose between the two versions first.",
  );
  expect(startMeal).toHaveBeenCalledTimes(1);
});
