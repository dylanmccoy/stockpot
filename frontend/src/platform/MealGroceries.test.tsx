/* eslint-disable @typescript-eslint/no-explicit-any -- the fake server takes any request body */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RequestError } from "./api";
import { clearPrivateDrafts } from "./draftStorage";
import { Addressed, renderPanel, scripted } from "./fakeServer";
import { MealEditor } from "./MealEditor";
import type { MealDish } from "./mealApi";
import { forgetMealDrafts } from "./mealDrafts";

const request = scripted();

const TITLES: Record<string, string> = {
  steak: "Steak",
  mash: "Mash",
  sauce: "Sauce",
  pizza: "Pizza",
};
const dish = (id: string, recipe: string): MealDish => ({
  id,
  recipe_id: recipe,
  revision_id: recipe + "-1",
  included: true,
  factor: "1",
  selections: {},
  component_choices: [],
});
const meal = (id: string, name: string, ...recipes: string[]) => ({
  id,
  version: 1,
  name,
  multiplier: "1",
  dishes: recipes.map((recipe) => dish(`${id}-${recipe}`, recipe)),
});
const share = (dish_id: string, recipe: string, over: object = {}) => ({
  dish_id,
  revision_id: recipe + "-1",
  recipe_id: recipe,
  batch_id: null,
  paths: [],
  requirement_id: "r",
  original: "butter",
  optional: false,
  unit: "g",
  needed: ["40", "40"],
  shortfall: "0",
  shortfall_min: "0",
  status: "sufficient",
  ...over,
});
const butter = (over: object = {}) => ({
  id: "butter",
  food_id: "food:butter",
  food: "Butter",
  original: "30 g butter",
  unit: "g",
  shortfall: "30",
  package_size: null,
  packages: null,
  purchase_amount: "30",
  default_version: 0,
  tracking: "quantity",
  selected: false,
  optional: false,
  estimated: false,
  uncertain: false,
  contributions: [
    share("dinner-steak", "steak"),
    share("dinner-mash", "mash", { needed: ["60", "60"] }),
    share("dinner-sauce", "sauce", {
      needed: ["30", "30"],
      shortfall: "30",
      shortfall_min: "30",
      status: "short",
    }),
  ],
  ...over,
});

let meals: Array<ReturnType<typeof meal>>;
/** Every list the household has, oldest first, by the digest it was made from. */
let lists: any[];
/** Moves when stock does. */
let digest: string;
let ready: boolean;
let lines: any[];
let sent: Array<{ path: string; method: string; body: any }>;

async function fake(path: string, method = "GET", body?: any): Promise<any> {
  sent.push({ path, method, body });
  if (path === "/recipes")
    return {
      recipes: Object.entries(TITLES).map(([id, title]) => ({
        id,
        title,
        revision_id: id + "-1",
      })),
    };
  if (path === "/meals")
    return { meals: meals.map((m) => ({ ...m, dish_count: 3 })) };
  if (path === "/groceries?kind=meal")
    return {
      grocery_lists: [...lists].reverse().map((l) => ({
        id: l.id,
        created_at: l.created_at,
        version: l.version,
        meal: {
          name: l.meal.name,
          dish_titles: l.meal.dishes.map((d: any) => TITLES[d.recipe_id]),
        },
      })),
    };
  if (path === "/meals/groceries") {
    if (body.preview_digest !== digest)
      throw new RequestError("This meal's totals changed.", 409, {
        code: "preview_changed",
      });
    let found = lists.find((l) => l.digest === digest);
    if (!found) {
      const recipes = [
        ...new Set([...body.dishes.map((d: any) => d.recipe_id), "sauce"]),
      ];
      found = {
        id: "list-" + (lists.length + 1),
        digest,
        recipe_id: null,
        revision_id: null,
        plan_version: null,
        version: 1,
        created_at: `2026-12-2${lists.length + 1}T10:00:00Z`,
        meal: {
          id: body.meal_id ?? null,
          version: body.version ?? null,
          name: body.name,
          multiplier: body.multiplier,
          dishes: body.dishes.map((d: any, i: number) => ({
            ...d,
            position: i + 1,
          })),
          recipes: recipes.map((id) => ({
            recipe_id: id,
            revision_id: id + "-1",
            title: TITLES[id],
          })),
        },
        lines,
      };
      lists.push(found);
    }
    return found;
  }
  const list = lists.find((l) => path.startsWith("/groceries/" + l.id));
  if (list && method === "PUT")
    Object.assign(list, {
      version: list.version + 1,
      lines: list.lines.map((line: any, i: number) => ({
        ...line,
        ...body.lines[i],
      })),
    });
  if (list && method === "DELETE") {
    lists = lists.filter((l) => l !== list);
    return { id: list.id, deleted: true };
  }
  if (list) return list;
  const source = meals.find((m) => path === "/meals/" + m.id);
  const plan = body ?? source;
  const review = {
    multiplier: plan.multiplier,
    ready,
    dishes: plan.dishes.map((d: MealDish) => {
      const revision = {
        revision_id: d.revision_id,
        number: 1,
        title: TITLES[d.recipe_id],
      };
      return {
        ...d,
        effective_factor: d.factor,
        flags: ready ? [] : ["archived"],
        reviewed: revision,
        current: revision,
        requirements: [],
        incompatible: [],
        incompatible_components: [],
      };
    }),
  };
  if (path === "/meals/review") return review;
  if (path === "/meals/preview")
    return {
      ...review,
      preview_digest: ready ? digest : null,
      plan: ready
        ? {
            required: "short",
            optional: "ready",
            search_limited: false,
            expansion: { complete: true, problem: null },
            dishes: [],
            needs: [
              {
                food_id: "food:butter",
                food: "Butter",
                unit: "g",
                state: "",
                basis: "",
                needed: ["130", "130"],
                allocated: digest === "moved" ? "90" : "100",
                shortfall: digest === "moved" ? "40" : "30",
                shortfall_min: digest === "moved" ? "40" : "30",
                status: "short",
                estimated: false,
                accounting: null,
                contributions: [],
              },
            ],
            suggestions: [],
            prepared_stock: [],
            warnings: [],
          }
        : null,
    };
  if (source) return { ...source, ...review };
}

beforeEach(() => {
  forgetMealDrafts();
  meals = [
    meal("dinner", "Steak dinner", "steak", "mash", "sauce"),
    meal("lunch", "Lunch", "mash"),
  ];
  lists = [];
  digest = "first";
  ready = true;
  lines = [butter()];
  sent = [];
  request.mockImplementation(fake);
});
afterEach(() => clearPrivateDrafts());

type User = ReturnType<typeof userEvent.setup>;
const press = async (user: User, name: string | RegExp) =>
  user.click(await screen.findByRole("button", { name }));
const creates = () => sent.filter((s) => s.path === "/meals/groceries");
const panel = () => screen.findByRole("region", { name: "Grocery list" });
const show = () =>
  renderPanel(
    <Addressed>
      {(id, onOpen) => (
        <MealEditor
          id={id}
          onOpen={onOpen}
          onMissing={vi.fn()}
          onClose={vi.fn()}
          onOpenRecipe={vi.fn()}
          onCook={vi.fn()}
        />
      )}
    </Addressed>,
  );

async function open(name: RegExp = /^Steak dinner/) {
  const user = userEvent.setup();
  const view = show();
  await press(user, name);
  await screen.findByLabelText("Meal name");
  return { user, ...view };
}
/** Opens the dinner and shows its totals. */
async function planned() {
  const opened = await open();
  await press(opened.user, "Show totals");
  await screen.findByRole("region", { name: "Meal totals" });
  return opened;
}
async function shopping() {
  const opened = await planned();
  await press(opened.user, "Create grocery list");
  return { ...opened, list: await panel() };
}
/** Holds the reply to the next create. The server has already made the list. */
function holdCreate() {
  let release = () => {};
  request.mockImplementation((async (
    path: string,
    method?: string,
    body?: unknown,
  ) => {
    const reply = await fake(path, method, body);
    if (path === "/meals/groceries")
      await new Promise<void>((done) => {
        release = done;
      });
    return reply;
  }) as typeof request);
  return () =>
    act(async () => {
      release();
      await new Promise((done) => setTimeout(done, 20));
    });
}

test("a list is made from the totals on screen and names every dish", async () => {
  const { list } = await shopping();
  expect(creates().map((c) => c.body)).toEqual([
    {
      operation_id: expect.any(String),
      multiplier: "1",
      dishes: meals[0].dishes,
      meal_id: "dinner",
      version: 1,
      name: "Steak dinner",
      preview_digest: "first",
    },
  ]);
  expect(
    within(list).getByRole("heading", {
      name: "Grocery list for Steak dinner",
    }),
  ).toBeVisible();
  expect(list).toHaveTextContent(
    "Planned for Steak × 1, Mash × 1, Sauce × 1 · meal × 1",
  );
  expect(list).toHaveTextContent("Shortfall 30 g");
  expect(
    within(within(list).getByRole("list", { name: "Dishes using Butter" }))
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual([
    "dish 1: Steak · 40 g",
    "dish 2: Mash · 60 g",
    "dish 3: Sauce · 30 g · 30 g not covered",
  ]);
});

test("without current totals the screen says why", async () => {
  const { user } = await open();
  const button = screen.getByRole("button", { name: "Create grocery list" });
  const why = (text: string) => {
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(text);
  };
  why("Show totals first. The grocery list is made from them.");
  await press(user, "Show totals");
  await waitFor(() => expect(button).toBeEnabled());
  await user.type(screen.getByLabelText("Factor for dish 2: Mash"), "0");
  why("Update totals first. The grocery list is made from them.");
  ready = false;
  await press(user, "Update totals");
  await screen.findByText(/Stock was not checked/);
  why("This meal is not ready, so no grocery list can be made.");
  for (const name of ["dish 1: Steak", "dish 1: Mash", "dish 1: Sauce"])
    await press(user, "Remove " + name);
  why("Add a dish to make a grocery list.");
  expect(creates()).toEqual([]);
});

test("changed totals load and wait for another press", async () => {
  const { user } = await planned();
  digest = "moved";
  await press(user, "Create grocery list");
  expect(
    await screen.findByText(
      "No grocery list was made, because these totals are out of date. Check the new ones, then create the list.",
    ),
  ).toBeVisible();
  await screen.findByText("Short 40 g");
  expect(lists).toEqual([]);
  expect(creates()).toHaveLength(1);
  expect(screen.queryByRole("region", { name: "Grocery list" })).toBeNull();
  await press(user, "Create grocery list");
  await panel();
  expect(creates()[1].body.preview_digest).toBe("moved");
  expect(screen.queryByText(/No grocery list was made/)).toBeNull();
});

test("totals that could not be loaded again make no list", async () => {
  const { user } = await planned();
  digest = "moved";
  const answer = (down: boolean) =>
    request.mockImplementation((async (
      path: string,
      method?: string,
      body?: unknown,
    ) => {
      if (down && path === "/meals/preview")
        throw new TypeError("Failed to fetch");
      return fake(path, method, body);
    }) as typeof request);
  answer(true);
  await press(user, "Create grocery list");
  await screen.findByText("Totals not worked out. Failed to fetch");
  const button = screen.getByRole("button", { name: "Create grocery list" });
  await waitFor(() =>
    expect(button).toHaveAccessibleDescription(
      "Show totals again first. The grocery list is made from them.",
    ),
  );
  expect(button).toBeDisabled();
  expect(screen.queryByText(/Check the new ones/)).toBeNull();
  answer(false);
  await press(user, "Show totals");
  await waitFor(() => expect(button).toBeEnabled());
  expect(screen.getByText(/Check the new ones/)).toBeVisible();
});

test("a meal saved elsewhere makes no list and offers its saved version", async () => {
  const { user } = await planned();
  request.mockImplementation((async (
    path: string,
    method?: string,
    body?: any,
  ) => {
    if (body?.version === 1)
      throw new RequestError("This meal changed.", 409, {
        code: "meal_changed",
        version: 2,
      });
    return fake(path, method, body);
  }) as typeof request);
  meals[0] = { ...meals[0], version: 2, name: "Sunday" };
  await press(user, "Create grocery list");
  await screen.findByText(/because this meal was saved elsewhere/);
  expect(
    await screen.findByRole("region", { name: "Saved version" }),
  ).toHaveTextContent("Sunday");
  expect(lists).toEqual([]);
});

test("a draft kept against a newer saved version makes its list at once", async () => {
  const { user } = await planned();
  meals[0] = { ...meals[0], version: 2, name: "Sunday" };
  request.mockImplementation((async (
    path: string,
    method?: string,
    body?: any,
  ) => {
    if (body?.version === 1)
      throw new RequestError("This meal changed.", 409, {
        code: "meal_changed",
        version: 2,
      });
    return fake(path, method, body);
  }) as typeof request);
  await press(user, "Save meal");
  await press(user, "Keep my draft");
  await press(user, "Create grocery list");
  await panel();
  expect(creates().map((c) => c.body.version)).toEqual([2]);
});

test("pressing again opens the same list", async () => {
  const { user, list } = await shopping();
  // Another member has changed it since.
  Object.assign(lists[0], {
    version: 2,
    lines: [butter({ purchase_amount: "250" })],
  });
  await press(user, "Create grocery list");
  await waitFor(() =>
    expect(within(list).getByLabelText(/^Purchase amount/)).toHaveValue("250"),
  );
  expect(screen.getAllByRole("region", { name: "Grocery list" })).toHaveLength(
    1,
  );
  expect(lists).toHaveLength(1);
});

test("a create without a reply is asked again with the same key", async () => {
  const { user } = await planned();
  request.mockImplementation((async (
    path: string,
    method?: string,
    body?: unknown,
  ) => {
    const reply = await fake(path, method, body);
    if (path === "/meals/groceries" && creates().length === 1)
      throw new TypeError("Failed to fetch");
    return reply;
  }) as typeof request);
  await press(user, "Create grocery list");
  await screen.findByText("Failed to fetch");
  expect(screen.queryByRole("region", { name: "Grocery list" })).toBeNull();
  await press(user, "Create grocery list");
  await panel();
  expect(creates()[1].body).toEqual(creates()[0].body);
});

test("saved lists show a name or their dishes", async () => {
  const { user, unmount } = await open();
  await press(user, "All meals");
  await screen.findByText("No grocery lists for meals.");
  await press(user, "New meal");
  for (const id of ["steak", "mash"])
    await user.selectOptions(screen.getByLabelText("Add a dish"), id);
  await press(user, "Show totals");
  await screen.findByRole("region", { name: "Meal totals" });
  await press(user, "Create grocery list");
  expect(
    within(await panel()).getByRole("heading", {
      name: "Grocery list for Steak, Mash",
    }),
  ).toBeVisible();
  expect(creates()[0].body.name).toBeNull();
  expect(creates()[0].body).not.toHaveProperty("meal_id");
  unmount();
  digest = "moved";
  await fake("/meals/groceries", "POST", {
    ...meals[0],
    preview_digest: digest,
  });
  forgetMealDrafts();
  clearPrivateDrafts();
  show();
  const saved = await screen.findByRole("region", {
    name: "Meal grocery lists",
  });
  await waitFor(() =>
    expect(
      within(saved)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual([
      "Open grocery list for Steak dinner",
      "Open grocery list for Steak, Mash",
    ]),
  );
  await press(user, "Open grocery list for Steak, Mash");
  expect(await panel()).toHaveTextContent("Shortfall 30 g");
});

test("two lists of one meal share no control name", async () => {
  lines = [butter(), butter({ id: "cold", original: "cold butter" })];
  const body = { ...meals[0], preview_digest: "first" };
  await fake("/meals/groceries", "POST", body);
  digest = "moved";
  await fake("/meals/groceries", "POST", { ...body, preview_digest: "moved" });
  const user = userEvent.setup();
  show();
  await press(user, "Open grocery list 1 for Steak dinner");
  const list = await panel();
  for (const box of within(list).getAllByRole("checkbox"))
    await user.click(box);
  const names = [
    ...screen
      .getByRole("region", { name: "Meals" })
      .querySelectorAll("button, input, select"),
  ].map((control) => control.getAttribute("aria-label") ?? control.textContent);
  expect(names).toContain("Open grocery list 2 for Steak dinner");
  expect(names).toContain("Mark for purchase · Butter (2)");
  expect(new Set(names).size).toBe(names.length);
});

test("removing a list from its meal no longer calls it ready", async () => {
  const { user } = await shopping();
  expect(screen.getByText("Grocery list ready.")).toBeVisible();
  await press(user, "Remove grocery list");
  await press(user, "Confirm remove list");
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Grocery list" })).toBeNull(),
  );
  expect(screen.queryByText("Grocery list ready.")).toBeNull();
});

test("removing a list drops it from the saved lists", async () => {
  await fake("/meals/groceries", "POST", {
    ...meals[0],
    preview_digest: "first",
  });
  const user = userEvent.setup();
  show();
  await press(user, "Open grocery list for Steak dinner");
  await press(user, "Remove grocery list");
  await press(user, "Confirm remove list");
  await screen.findByText("No grocery lists for meals.");
  expect(screen.queryByRole("region", { name: "Grocery list" })).toBeNull();
});

test("a contribution names its linked recipe and dish", async () => {
  lines = [
    butter({
      contributions: [
        share("dinner-mash", "sauce", {
          batch_id: "batch",
          paths: [["u"]],
          needed: ["50", "100"],
          shortfall: "100",
        }),
      ],
    }),
  ];
  const { list } = await shopping();
  expect(
    within(list).getByText(
      "dish 2: Mash, for its Sauce · 50–100 g · up to 100 g not covered",
    ),
  ).toBeVisible();
});

test("amounts keep their unit on a line that has none", async () => {
  // Nobody counts this food, so there is no unit to buy it in yet.
  lines = [
    butter({
      food: "Oat milk",
      original: "2 glugs oat milk",
      unit: null,
      shortfall: null,
      purchase_amount: null,
      uncertain: true,
      contributions: [
        share("dinner-steak", "steak", {
          unit: "glug",
          needed: ["4", "4"],
          shortfall: null,
          status: "unknown",
        }),
      ],
    }),
  ];
  const { list } = await shopping();
  expect(
    within(list).getByText("dish 1: Steak · 4 glug · stock unknown"),
  ).toBeVisible();
});

test("an unread line shows the author’s words", async () => {
  const text = "Something nice to finish";
  lines = [
    butter({
      food_id: null,
      food: text,
      original: text,
      unit: null,
      shortfall: null,
      purchase_amount: null,
      uncertain: true,
      contributions: [
        share("dinner-steak", "steak", {
          original: text,
          needed: null,
          shortfall: null,
          status: "unknown",
        }),
      ],
    }),
  ];
  const { list } = await shopping();
  expect(within(list).getByText("Source · " + text)).toBeVisible();
  expect(
    within(list).getByText("Quantity unresolved · Uncertain"),
  ).toBeVisible();
  expect(
    within(list).getByText(`dish 1: Steak · ${text} · stock unknown`),
  ).toBeVisible();
});

test("a line that may be short reads as uncertain", async () => {
  lines = [
    butter({
      food: "Olive oil",
      shortfall: "55",
      uncertain: true,
      contributions: [
        share("dinner-mash", "mash", {
          needed: ["100", "100"],
          shortfall: "55",
          status: "unknown",
        }),
      ],
    }),
  ];
  const { list } = await shopping();
  expect(within(list).getByText("Shortfall 55 g · Uncertain")).toBeVisible();
  expect(
    within(list).getByText("dish 2: Mash · 100 g · up to 55 g not covered"),
  ).toBeVisible();
});

test("a dinner with nothing to buy says so", async () => {
  lines = [];
  const { list } = await shopping();
  expect(within(list).getByText("No purchases suggested.")).toBeVisible();
});

test("every state is a sentence", async () => {
  lines = [
    butter({
      unread_package: true,
      optional: true,
      estimated: true,
      received_purchases: [
        { received_purchase_id: "p", packages: null, amount: "250" },
      ],
      outstanding: false,
    }),
  ];
  const { list } = await shopping();
  for (const text of [
    "Shortfall 30 g · Optional · Estimated",
    /^Check the package\. Its wording could not be worked out/,
    "Received in full",
    "Received purchases so far · 1",
    "Received purchases keep this list as stock history.",
  ])
    expect(within(list).getByText(text)).toBeVisible();
  expect(screen.getByText("Grocery list ready.")).toBeVisible();
});

test("a late list reaches no other meal, plan or account", async () => {
  const { user, signOut } = await planned();
  let release = holdCreate();
  await press(user, "Create grocery list");
  await user.type(screen.getByLabelText("Factor for dish 2: Mash"), "0");
  await release();
  expect(screen.queryByRole("region", { name: "Grocery list" })).toBeNull();
  expect(
    screen.getByText(/The plan changed while its grocery list was made/),
  ).toBeVisible();

  await press(user, "Update totals");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Create grocery list" }),
    ).toBeEnabled(),
  );
  release = holdCreate();
  await press(user, "Create grocery list");
  await press(user, "All meals");
  await press(user, /^Lunch/);
  await screen.findByLabelText("Factor for dish 1: Mash");
  await release();
  expect(screen.queryByRole("region", { name: "Grocery list" })).toBeNull();
  expect(screen.queryByText(/Grocery list ready/)).toBeNull();

  await press(user, "Show totals");
  await screen.findByRole("region", { name: "Meal totals" });
  release = holdCreate();
  await press(user, "Create grocery list");
  sessionStorage.setItem("platform-token", "bob");
  await release();
  expect(screen.queryByRole("region", { name: "Grocery list" })).toBeNull();
  expect(signOut).not.toHaveBeenCalled();
});

test("signing out clears grocery edits", async () => {
  const { user, list, unmount } = await shopping();
  await user.click(within(list).getByLabelText(/^Mark for purchase/));
  expect(JSON.stringify(sessionStorage)).toContain("grocery%3Alist-1");
  const before = sent.length;
  await act(async () => {
    sessionStorage.removeItem("platform-token");
    clearPrivateDrafts();
    forgetMealDrafts();
  });
  expect(JSON.stringify(sessionStorage)).not.toContain("grocery%3A");
  expect(screen.queryByRole("region", { name: "Grocery list" })).toBeNull();
  expect(sent.slice(before)).toEqual([]);
  unmount();
  sessionStorage.setItem("platform-token", "mia");
  show();
  await press(user, "Open grocery list for Steak dinner");
  expect(
    within(await panel()).getByLabelText(/^Mark for purchase/),
  ).not.toBeChecked();
});
