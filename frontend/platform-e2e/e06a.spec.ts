import { expect, type Locator, type Page } from "@playwright/test";
import {
  BUTTER,
  action,
  button,
  butter,
  call,
  chain,
  count,
  dish,
  lasagna,
  line,
  openMeal as openSaved,
  press,
  row,
  seed,
  steakDinner,
  type Seeded,
} from "./dinners";
import { onEachDevice, test, openLibrary } from "./fixtures";
import {
  deeper,
  fromMenu,
  openChoices,
  recipeLoaded,
  saveChoices,
} from "./loaded";

const width = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth);
/** Any line of the vertical layout, which has no rows. */
const stockWords = (page: Page) => page.locator(".reading-stock");

async function openRecipe(
  page: Page,
  title: string,
  act: (target: Locator) => Promise<void> = (target) => target.click(),
) {
  await page.reload();
  await openLibrary(page, act);
  await act(button(page, title));
  await recipeLoaded(page);
  // By keyboard the arrow keys go from one tab to the other.
  await act(page.getByRole("tab", { name: "Recipe" }));
  await page.keyboard.press("ArrowRight");
}
/** Opens a saved meal in Engineering, the format that this ticket is about. */
async function openMeal(
  page: Page,
  title: string,
  act: (target: Locator) => Promise<void> = (target) => target.click(),
) {
  await openSaved(page, title, act);
  await act(button(page, "Diagram"));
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
  // The linked recipes bring no second one.
  await fromMenu(page, "Print");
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

  const section = await openChoices(page);
  await button(page, "Use the newer Ragù").click();
  await expect(section.getByText("Changed since last review")).toHaveCount(0);
  // The page draws what is saved, as Cook does (U11A-A25).
  await expect(page.getByText(RAGU)).toHaveCount(0);
  await saveChoices(section);
  await expect(action(page, `Braise the ragù (${RAGU})`)).toBeVisible();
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
  // Stock picks inside the sauce too, as it does for a cook (U11A-A24).
  const sauceRow = row(page, "30 g butter or olive oil", "Sauce for Pasta");
  await expect(sauceRow).toContainText("Plan: 30 g olive oil");
  await expect(sauceRow).toContainText("Sufficient");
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
  const stale = page.getByText(
    /recipe changed after you saved your cooking plan/,
  );
  await expect(stale).toBeVisible();
  await expect(action(page, "Fry (Better pasta)")).toBeVisible();
  const melt = action(page, "Melt the butter (Sauce for Better pasta)");
  await expect(melt).toBeVisible();
  const rows = page.getByRole("rowheader");
  for (const [own, amount] of [
    ["10 g butter or olive oil", "10 g ·"],
    ["30 g butter or olive oil", "30 g ·"],
  ]) {
    await expect(rows.filter({ hasText: own })).toContainText(amount);
    await expect(rows.filter({ hasText: own })).not.toContainText("Plan:");
  }
  const choices = await openChoices(page);
  await deeper(choices, /More$/).click();
  await button(page, "Go back to the recipe").click();
  await button(page, "Remove my choices").click();
  await expect(stale).toHaveCount(0);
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
    if (/\/(stock|preview|groceries)/.test(path)) asked.push(path);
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

onEachDevice(() => {
  test("linked lasagna by keyboard", async ({ signedInPage: page }) => {
    const { whole } = await lasagna(page);
    await twice(page, whole);
    const act = (target: Locator) => press(page, target);
    await openRecipe(page, "Lasagna", act);
    await readLasagna(page, act);
  });

  test("linked lasagna by touch", async ({ signedInPage: page }) => {
    const { whole } = await lasagna(page);
    await twice(page, whole);
    const tap = (target: Locator) => target.tap();
    await openRecipe(page, "Lasagna", tap);
    await readLasagna(page, tap);
    await tap(button(page, "Show availability"));
    await expect(stockWords(page).first()).toBeVisible();
    expect(await width(page)).toBeLessThanOrEqual(page.viewportSize()!.width);
    await page.screenshot({
      path: `shots/e06a-lasagna-touch-${page.viewportSize()!.width}.png`,
      fullPage: true,
    });
  });
});
