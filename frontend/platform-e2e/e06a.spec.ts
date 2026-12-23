import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./fixtures";

type Seeded = {
  id: string;
  revision_id: string;
  document: { outputs?: Array<{ id: string }>; [field: string]: unknown };
};

/** Calls the API as the signed-in user, for the parts of a journey that are not under test. */
async function call<T = Seeded>(
  page: Page,
  method: string,
  path: string,
  body?: object,
) {
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const response = await page.request.fetch("/api" + path, {
    method,
    data:
      body && !path.endsWith("/preview")
        ? { operation_id: randomUUID(), ...body }
        : body,
    headers: { Authorization: "Bearer " + token },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as T;
}
const seed = (page: Page, document: object) =>
  call(page, "POST", "/recipes", { document });

/** A line in grams. More than one food makes them the author's alternatives. */
const line = (
  id: string,
  text: string,
  value: string,
  ...foods: Array<[food: string, food_id: string | null]>
) => ({
  id: "temp:" + id,
  text,
  interpretation: {
    requirements: [
      {
        choices: foods.map(([food, food_id]) => ({
          food,
          food_id,
          amount: { value, unit: "g" },
        })),
      },
    ],
  },
});
const BUTTER: [string, string] = ["butter", "food:butter"];
const butter = (value: string) =>
  line("butter", `${value} g butter`, value, BUTTER);

type Use = {
  recipe: Seeded;
  label: string;
  amount: string;
  /** The step that takes it. Leave it out for a use that names none. */
  step?: string;
};
/**
 * A recipe whose steps form a chain. The first takes every ingredient line, and each one
 * passes its result to the next.
 */
function chain(
  title: string,
  lines: Array<ReturnType<typeof line>>,
  steps: string[],
  { makes, uses = [] }: { makes?: string; uses?: Use[] } = {},
) {
  const amounts = lines.map((l) => ({
    id: l.id,
    value: l.interpretation.requirements[0].choices[0].amount.value,
  }));
  return {
    title,
    ingredients: lines,
    steps: steps.map((text, i) => ({ id: "temp:step" + i, text: text + "." })),
    engineering: {
      complete: true,
      totals: amounts.map(({ id, value }) => ({
        ingredient_id: id,
        quantity: value,
        unit: "g",
      })),
      actions: steps.map((label, i) => ({
        id: "act" + i,
        step_id: "temp:step" + i,
        label,
        inputs: i
          ? [{ source: "output", source_id: "out" + (i - 1) }]
          : amounts.map(({ id, value }) => ({
              source: "ingredient",
              source_id: id,
              quantity: value,
            })),
        outputs: [{ id: "out" + i, label: label + " result" }],
      })),
    },
    ...(makes && {
      outputs: [{ label: title, yield: { amount: makes, unit: "g" } }],
    }),
    components: uses.map(({ recipe, label, amount, step }) => ({
      label,
      recipe_id: recipe.id,
      revision_id: recipe.revision_id,
      output_id: recipe.document.outputs![0].id,
      amount,
      unit: "g",
      ...(step && { action_id: "act" + steps.indexOf(step) }),
    })),
  };
}

async function count(page: Page, food: string, amount: string, unit = "g") {
  const mode = { scope: "food", target: food, mode: "quantity" };
  const { preview_digest } = await call<{ preview_digest: string }>(
    page,
    "POST",
    "/stock/settings/preview",
    mode,
  );
  await call(page, "POST", "/stock/settings", { ...mode, preview_digest });
  await call(page, "POST", "/stock/change", {
    food_id: food,
    action: "recalibrate",
    version: 0,
    amount,
    unit,
    reason: "Count",
  });
}

/** Cheese is divided between the béchamel and the topping. */
async function lasagna(page: Page) {
  const cheese = await seed(
    page,
    chain(
      "Grated cheese",
      [line("cheese", "50 g parmesan", "50", ["parmesan", null])],
      ["Grate the cheese"],
      { makes: "50" },
    ),
  );
  const ragu = await seed(
    page,
    chain(
      "Ragù",
      [line("mince", "300 g beef mince", "300", ["beef mince", null])],
      ["Brown the mince", "Simmer the ragù"],
      { makes: "300" },
    ),
  );
  const bechamel = await seed(
    page,
    chain(
      "Béchamel",
      [line("milk", "170 g milk", "170", ["milk", null])],
      ["Warm the milk", "Whisk in the cheese"],
      {
        makes: "200",
        uses: [
          {
            recipe: cheese,
            label: "Cheese",
            amount: "30",
            step: "Whisk in the cheese",
          },
        ],
      },
    ),
  );
  const pasta = await seed(
    page,
    chain(
      "Fresh pasta",
      [line("flour", "100 g flour", "100", ["flour", null])],
      ["Knead the dough", "Roll the sheets"],
      { makes: "100" },
    ),
  );
  const assembly = "Layer the lasagna";
  const whole = await seed(
    page,
    chain(
      "Lasagna",
      [line("basil", "5 g basil", "5", ["basil", null])],
      ["Pick the basil", assembly, "Bake the lasagna"],
      {
        uses: [
          { recipe: ragu, label: "Ragù", amount: "300", step: assembly },
          {
            recipe: bechamel,
            label: "Béchamel",
            amount: "200",
            step: assembly,
          },
          { recipe: pasta, label: "Sheets", amount: "100", step: assembly },
          {
            recipe: cheese,
            label: "Topping",
            amount: "20",
            step: "Bake the lasagna",
          },
        ],
      },
    ),
  );
  return { whole, ragu, bechamel, pasta, cheese };
}

const width = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth);
const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
/** One action in the diagram, by its label and recipe. */
const action = (page: Page, name: string) =>
  page.getByRole("article", { name, exact: true });
/** One ingredient line of a dish or linked recipe. */
const row = (page: Page, text: string, owner: string) =>
  page
    .getByRole("rowheader")
    .filter({ hasText: text })
    .filter({ hasText: owner });
/** Any line of the vertical layout, which has no rows. */
const stockWords = (page: Page) => page.locator(".reading-stock");

/** Moves focus with Tab alone and checks that the focused control shows it. */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeEnabled();
  for (let i = 0; i < 300; i++) {
    if (
      await target.evaluate((node) => node === node.ownerDocument.activeElement)
    ) {
      expect(
        await target.evaluate((node) => getComputedStyle(node).outlineStyle),
      ).not.toBe("none");
      return;
    }
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached " + target.toString());
}
async function press(page: Page, target: Locator) {
  await tabTo(page, target);
  await page.keyboard.press("Enter");
}

async function openRecipe(
  page: Page,
  title: string,
  act: (target: Locator) => Promise<void> = (target) => target.click(),
) {
  await page.reload();
  await act(button(page, "Load library"));
  await act(button(page, title));
  await act(button(page, "Engineering"));
}
async function openMeal(
  page: Page,
  title: string,
  act: (target: Locator) => Promise<void> = (target) => target.click(),
) {
  await page.reload();
  await act(button(page, "Meals"));
  await act(page.getByRole("button", { name: title }));
  await expect(page.getByText("Ready to use.")).toBeVisible();
  await act(button(page, "Read the meal"));
}
const twice = (page: Page, recipe: Seeded) =>
  call(page, "PUT", `/recipes/${recipe.id}/cooking-plan`, {
    base_revision: recipe.revision_id,
    version: 0,
    scale: "2",
    selections: {},
    checked: [],
    component_choices: [],
  });

const RAGU = "Ragù for Lasagna";
const WHISK = "Whisk in the cheese (Béchamel for Lasagna)";
const GRATE = "Grate the cheese (Grated cheese for Lasagna)";
const LAYER = "Layer the lasagna (Lasagna)";
const TO_WHISK = `[Grated cheese] to ${WHISK}`;

/** At 2×, ragù, béchamel and pasta collapse apart, and tracing cheese opens the béchamel. */
async function readLasagna(
  page: Page,
  act: (target: Locator) => Promise<void>,
) {
  await expect(action(page, WHISK)).toContainText("60 g");
  await expect(action(page, "Bake the lasagna (Lasagna)")).toContainText(
    "40 g",
  );
  // One batch, with a control for each of its two uses.
  await expect(action(page, GRATE)).toHaveCount(1);
  await expect(
    action(page, GRATE).getByRole("button", { name: /^\[Grated cheese/ }),
  ).toHaveCount(2);

  for (const name of ["Ragù (1)", "Béchamel (1)", "Fresh pasta (1)"]) {
    await act(button(page, name));
    await expect(button(page, name)).toHaveAttribute("aria-expanded", "false");
    await expect(button(page, name)).toContainText("collapsed");
    await expect(action(page, LAYER)).toBeVisible();
  }
  await act(page.getByRole("button", { name: /^Trace 50 g parmesan/ }).first());
  await expect(button(page, "Béchamel (1)")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(button(page, "Ragù (1)")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(action(page, WHISK)).toContainText("In trace");
  await act(button(page, "Béchamel (1)"));
  await act(button(page, TO_WHISK));
  await expect(button(page, "Béchamel (1)")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(
    action(page, WHISK).getByRole("button", {
      name: /^\[Grated cheese\] from/,
    }),
  ).toBeFocused();
}

test("linked lasagna", async ({ signedInPage: page }) => {
  const { whole } = await lasagna(page);
  await twice(page, whole);
  await openRecipe(page, "Lasagna");
  await expect(row(page, "300 g beef mince", RAGU)).toContainText("600 g");
  await readLasagna(page, (target) => target.click());
  await expect(button(page, "Print")).toHaveCount(1);
  await page.screenshot({
    path: "shots/e06a-lasagna-desktop.png",
    fullPage: true,
  });
});

test("a reviewed linked method survives reload", async ({
  signedInPage: page,
}) => {
  const { ragu } = await lasagna(page);
  const document = structuredClone(ragu.document) as Seeded["document"] & {
    engineering: { actions: Array<{ label: string }> };
  };
  document.engineering.actions[1].label = "Braise the ragù";
  await call(page, "PUT", "/recipes/" + ragu.id, {
    base_revision: ragu.revision_id,
    document,
  });
  await openRecipe(page, "Lasagna");
  await expect(action(page, LAYER)).toContainText(
    "Ragù: not worked out. Changed since last review.",
  );
  await expect(page.getByText(RAGU)).toHaveCount(0);

  await button(page, "Open cooking plan").click();
  await button(page, "Use current revision for Ragù").click();
  await expect(
    page.getByText("Preview updated. Save to keep these choices."),
  ).toBeVisible();
  // The open plan draws at once. Only saving it keeps it.
  await expect(action(page, `Braise the ragù (${RAGU})`)).toBeVisible();
  await button(page, "Save cooking plan").click();
  await expect(page.getByText("Cooking plan saved.")).toBeVisible();
  await button(page, "Ragù (1)").click();
  await button(page, "Vertical").click();
  await button(page, "Show availability").click();

  await openRecipe(page, "Lasagna");
  await expect(action(page, `Braise the ragù (${RAGU})`)).toBeVisible();
  await expect(button(page, "Ragù (1)")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(button(page, "Auto")).toHaveAttribute("aria-pressed", "true");
  await expect(button(page, "Show availability")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(page.getByText(/^Tracing/)).toHaveCount(0);
});

/** Pasta and its linked sauce, each with butter or olive oil. Only the oil is on hand. */
async function pasta(page: Page) {
  await count(page, "food:olive-oil", "100");
  const either = (value: string) =>
    line("fat", `${value} g butter or olive oil`, value, BUTTER, [
      "olive oil",
      "food:olive-oil",
    ]);
  const sauce = await seed(
    page,
    chain("Sauce", [either("30")], ["Melt the butter"], { makes: "50" }),
  );
  return seed(
    page,
    chain("Pasta", [either("10")], ["Fry"], {
      uses: [{ recipe: sauce, label: "Sauce", amount: "50", step: "Fry" }],
    }),
  );
}

test("an alternative picked by stock still draws", async ({
  signedInPage: page,
}) => {
  await pasta(page);
  await openRecipe(page, "Pasta");
  await expect(action(page, "Melt the butter (Sauce for Pasta)")).toBeVisible();
  await expect(row(page, "10 g butter or olive oil", "Pasta")).toContainText(
    "Plan: 10 g olive oil",
  );
  await button(page, "Show availability").click();
  await expect(
    row(page, "10 g butter or olive oil", "Pasta").first(),
  ).toContainText("Sufficient");
  // The cooking plan keeps butter in the sauce, so the diagram does too.
  const sauceRow = row(page, "30 g butter or olive oil", "Sauce for Pasta");
  await expect(sauceRow).not.toContainText("Plan:");
  await expect(sauceRow).not.toContainText("Sufficient");
  await expect(sauceRow).toContainText("butter: Missing · 30 g not covered");
});

test("a plan for an earlier revision draws the recipe as written", async ({
  signedInPage: page,
}) => {
  const recipe = await pasta(page);
  await count(page, "food:unsalted-butter", "100");
  await twice(page, recipe);
  await call(page, "PUT", "/recipes/" + recipe.id, {
    base_revision: recipe.revision_id,
    document: { ...recipe.document, title: "Better pasta" },
  });
  await openRecipe(page, "Better pasta");
  // Neither the earlier scale nor the unsalted butter on hand shows.
  await expect(page.getByText(/plan is for an earlier revision/)).toBeVisible();
  await expect(action(page, "Fry")).toBeVisible();
  await expect(
    page.getByRole("rowheader").filter({ hasText: "10 g butter or olive oil" }),
  ).not.toContainText("Plan:");
  await expect(page.getByText(/need a cooking plan for this/)).toBeVisible();

  const melt = action(page, "Melt the butter (Sauce for Better pasta)");
  await expect(melt).toHaveCount(0);
  await button(page, "Open cooking plan").click();
  await button(page, "Discard saved plan").click();
  await button(page, "Confirm discard plan").click();
  await expect(melt).toBeVisible();
});

test("a satisfying food that another dish takes leaves the line short", async ({
  signedInPage: page,
}) => {
  await count(page, "food:unsalted-butter", "50");
  const steak = await seed(page, chain("Steak", [butter("50")], ["Sear"]));
  const mash = await seed(page, chain("Mash", [butter("50")], ["Boil"]));
  await call(page, "POST", "/meals", {
    name: "Pair",
    multiplier: "1",
    dishes: [dish(steak), dish(mash)],
  });
  await openMeal(page, "Pair (2 dishes)");
  await button(page, "Show availability").click();
  const words = page.getByRole("rowheader").locator(".reading-stock");
  await expect(words.filter({ hasText: /^Sufficient/ })).toHaveCount(1);
  await expect(words.filter({ hasText: /^Short · 50 g/ })).toHaveCount(1);
  await expect(words.filter({ hasText: "Missing" })).toHaveCount(0);
});

const dish = (recipe: Seeded, factor = "1") => ({
  recipe_id: recipe.id,
  revision_id: recipe.revision_id,
  factor,
});
/** 100 g butter for a dinner that needs 130 g. The mash has no diagram. */
async function steakDinner(page: Page) {
  await count(page, "food:butter", "100");
  const steak = await seed(
    page,
    chain("Steak", [butter("10")], ["Sear the steak", "Baste it"]),
  );
  const mash = await seed(page, {
    title: "Mash",
    ingredients: [
      line("potatoes", "225 g potatoes", "225", ["potatoes", null]),
      butter("10"),
    ],
    steps: [{ text: "Boil the potatoes." }, { text: "Mash in the butter." }],
  });
  const sauce = await seed(
    page,
    chain("Sauce", [butter("30")], ["Whisk the sauce"]),
  );
  const greens = await seed(
    page,
    chain("Greens", [butter("20")], ["Steam the greens"]),
  );
  const meal = await call<{ id: string }>(page, "POST", "/meals", {
    name: "Steak dinner",
    multiplier: "1",
    dishes: [dish(steak, "4"), dish(mash, "6"), dish(sauce)],
  });
  return { steak, mash, sauce, greens, meal };
}
const availability = (page: Page) =>
  page.getByRole("region", { name: "Availability", exact: true });
const mashCard = (page: Page) => action(page, "Written recipe: dish 2: Mash");
const SHORT = "Butter · Short 30 g";
const expectShares = (page: Page) =>
  expect(availability(page).locator("li li")).toContainText([
    "dish 1: Steak · 40 g",
    "dish 2: Mash · 60 g",
    "dish 3: Sauce · 30 g · 30 g not covered",
  ]);

test("steak dinner", async ({ signedInPage: page }) => {
  await steakDinner(page);
  await openMeal(page, "Steak dinner (3 dishes)");
  const serving = action(page, "Serving point");
  for (const name of ["dish 1: Steak", "dish 2: Mash", "dish 3: Sauce"])
    await expect(serving).toContainText(name);
  await expect(mashCard(page)).toContainText("Boil the potatoes.");
  await expect(mashCard(page)).toContainText("Mash in the butter.");
  await expect(mashCard(page)).toContainText("60 g butter");

  await button(page, "Show availability").click();
  await expect(availability(page)).toContainText(SHORT);
  await expectShares(page);
  const steakButter = row(page, "10 g butter", "dish 1: Steak");
  await expect(steakButter).toContainText("Sufficient");
  await expect(steakButter).toContainText("for every dish: Short 30 g");
  const sauceButter = row(page, "30 g butter", "dish 3: Sauce");
  await expect(sauceButter).toContainText("Short · 30 g not covered");
  await expect(sauceButter).not.toContainText("Missing");
  await page.screenshot({
    path: "shots/e06a-dinner-desktop.png",
    fullPage: true,
  });

  await page.getByLabel("Factor for dish 1: Steak").fill("2");
  await expect(steakButter).toContainText("20 g butter");
  await expect(availability(page)).toContainText("Butter · Short 10 g");

  await button(page, "Replace dish 3: Sauce").click();
  await page
    .getByLabel("Replacement for dish 3: Sauce")
    .selectOption({ label: "Greens" });
  await expect(action(page, "Steam the greens (dish 3: Greens)")).toBeVisible();
  await expect(page.getByText("Whisk the sauce")).toHaveCount(0);

  await page.getByLabel("Include dish 1: Steak").uncheck();
  await expect(serving).not.toContainText("Steak");
  await expect(page.getByText("Sear the steak")).toHaveCount(0);
});

test("steak dinner by keyboard", async ({ signedInPage: page }) => {
  await steakDinner(page);
  const act = (target: Locator) => press(page, target);
  await openMeal(page, "Steak dinner (3 dishes)", act);
  await expect(action(page, "Serving point")).toBeVisible();
  await act(button(page, "dish 1: Steak (1)"));
  await expect(button(page, "dish 1: Steak (1)")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await act(page.getByRole("button", { name: /^Trace 30 g butter/ }).first());
  await expect(page.getByText(/^Tracing/)).toContainText("dish 3: Sauce");
  await page.keyboard.press("Escape");
  await expect(page.getByText(/^Tracing/)).toHaveCount(0);
  await act(button(page, "Show availability"));
  await expect(availability(page)).toContainText(SHORT);
  await act(button(page, "Group dishes"));
  await expect(page.getByRole("group", { name: "Dishes" })).toHaveCount(0);
  await expect(row(page, "10 g butter", "dish 1: Steak")).toBeVisible();
});

test("a handoff is followed by keyboard", async ({ signedInPage: page }) => {
  const { whole } = await lasagna(page);
  await twice(page, whole);
  const act = (target: Locator) => press(page, target);
  await openRecipe(page, "Lasagna", act);
  await readLasagna(page, act);
  const focused = page.locator(":focus");
  expect(
    await focused.evaluate((node) => getComputedStyle(node).outlineStyle),
  ).not.toBe("none");
});

test("availability on phone and desktop", async ({ signedInPage: page }) => {
  await steakDinner(page);
  const asked: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    // The meals screen itself lists the saved grocery lists.
    if (/\/(stock|preview|groceries\/)/.test(path)) asked.push(path);
  });
  for (const size of [
    { width: 1280, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    await openMeal(page, "Steak dinner (3 dishes)");
    const view = page.getByRole("region", { name: "Meal to read" });
    await expect(action(page, "Serving point")).toBeVisible();
    await expect(stockWords(page)).toHaveCount(0);
    await expect(availability(page)).toHaveCount(0);
    const clean = await view.innerHTML();
    await button(page, "Show availability").click();
    await expect(availability(page)).toContainText(SHORT);
    await expect(stockWords(page).first()).toBeVisible();
    expect(await width(page)).toBeLessThanOrEqual(size.width);
    // Without colour, every state still reads.
    await page.emulateMedia({ forcedColors: "active" });
    await page.addStyleTag({ content: "html { filter: grayscale(1); }" });
    await view.screenshot({
      path: `shots/e06a-availability-mono-${size.width}.png`,
    });
    await page.emulateMedia({ forcedColors: null });
    await button(page, "Show availability").click();
    await expect(availability(page)).toHaveCount(0);
    expect(await view.innerHTML()).toBe(clean);
  }
  // The preview's own stock check is the only one asked for.
  expect(asked).toEqual(["/api/meals/preview", "/api/meals/preview"]);
});

test("stock states from real balances", async ({ signedInPage: page }) => {
  const food = async (name: string) =>
    (
      await call<{ id: string }>(page, "POST", "/catalog/foods", {
        name,
        form: "",
      })
    ).id;
  const foods = {
    plenty: await food("plenty"),
    none: await food("none"),
    whole: await food("whole"),
    around: await food("around"),
  };
  await count(page, foods.plenty, "500");
  await count(page, foods.none, "0");
  await count(page, foods.whole, "3", "unit");
  const mode = { scope: "food", target: foods.around, mode: "presence" };
  const { preview_digest } = await call<{ preview_digest: string }>(
    page,
    "POST",
    "/stock/settings/preview",
    mode,
  );
  await call(page, "POST", "/stock/settings", { ...mode, preview_digest });
  await call(page, "POST", "/stock/change", {
    food_id: foods.around,
    action: "recalibrate",
    version: 0,
    presence: "available",
    reason: "Count",
  });
  const lines = Object.entries(foods).map(([id, food_id]) =>
    line(id, `20 g ${id}`, "20", [id, food_id]),
  );
  const one = await seed(page, chain("One", lines, ["Mix"]));
  const two = await seed(page, chain("Two", lines, ["Stir"]));
  await call(page, "POST", "/meals", {
    name: "Pair",
    multiplier: "1",
    dishes: [dish(one), dish(two)],
  });
  await openMeal(page, "Pair (2 dishes)");
  await button(page, "Show availability").click();
  for (const owner of ["dish 1: One", "dish 2: Two"])
    for (const [text, word] of [
      ["20 g plenty", /^Sufficient$/],
      ["20 g none", /^Missing/],
      ["20 g whole", /^Uncertain/],
      ["20 g around", /^Uncertain, amount not checked$/],
    ] as const)
      await expect(
        row(page, text, owner).locator(".reading-stock").first(),
      ).toHaveText(word);
});

test("reading writes nothing", async ({ signedInPage: page }) => {
  const { steak, meal } = await steakDinner(page);
  const { whole } = await lasagna(page);
  const state = async () => ({
    stock: await call(page, "GET", "/stock"),
    meal: await call(page, "GET", "/meals/" + meal.id),
    plan: await call(page, "GET", `/recipes/${whole.id}/cooking-plan`),
    recipes: await call(page, "GET", "/recipes"),
    learned: await call(page, "GET", "/learning"),
    cooked: [
      await call(page, "GET", `/recipes/${steak.id}/cook-records`),
      await call(page, "GET", `/recipes/${whole.id}/cook-records`),
      await call(page, "GET", `/recipes/${steak.id}/cook-reviews`),
    ],
  });
  const before = await state();
  const writes: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      request.method() !== "GET" &&
      !/^\/api\/(meals|components)\/(review|preview)$/.test(path)
    )
      writes.push(request.method() + " " + path);
  });

  await openMeal(page, "Steak dinner (3 dishes)");
  await expect(action(page, "Serving point")).toBeVisible();
  // An unsaved change is read, not kept.
  await page.getByLabel("Meal multiplier").fill("2");
  await expect(
    page.getByRole("list", { name: "Planned amounts" }),
  ).toContainText("dish 1: Steak · 8×");
  await button(page, "Show availability").click();
  await button(page, "Group dishes").click();
  await page
    .getByRole("button", { name: /^Trace/ })
    .first()
    .click();

  await openRecipe(page, "Lasagna");
  await expect(action(page, LAYER)).toBeVisible();
  await button(page, "Ragù (1)").click();
  await button(page, "Vertical").click();
  await button(page, "Show linked recipes").click();
  expect(writes).toEqual([]);
  expect(await state()).toEqual(before);
});

test.describe("on a touch phone", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });

  test("linked lasagna by touch at 390 px", async ({ signedInPage: page }) => {
    const { whole } = await lasagna(page);
    await twice(page, whole);
    const tap = (target: Locator) => target.tap();
    await openRecipe(page, "Lasagna", tap);
    await readLasagna(page, tap);
    await tap(button(page, "Show availability"));
    await expect(stockWords(page).first()).toBeVisible();
    expect(await width(page)).toBeLessThanOrEqual(390);
    await page.screenshot({
      path: "shots/e06a-lasagna-touch.png",
      fullPage: true,
    });
  });
});
