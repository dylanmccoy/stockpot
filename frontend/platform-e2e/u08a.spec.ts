import { readFileSync } from "node:fs";
import {
  expect,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import type { Document } from "../src/platform/api";
import { button, call, tabTo } from "./dinners";
import {
  openMore,
  register,
  SCREENS,
  settings,
  signOut,
  storedText,
  tabToken,
  tap,
  test,
} from "./fixtures";
import {
  correctLine,
  imported,
  openTools,
  recipePage,
  saveImport,
  type Imported,
} from "./imports";
import { expectFocusShown, pressEnter } from "./keyboard";
import { recipeLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

/** No step uses the flour, and the last line holds two foods. */
const BUNS = recipePage({
  title: "Buns",
  ingredients: ["2 cups flour", "1 cup milk", "Salt and pepper, to taste"],
  steps: ["Warm the milk.", "Add the salt and pepper.", "Bake for 20 minutes."],
});
/** Its data lacks the milk and says 375. No step uses the flour. */
const LOAF = recipePage({
  title: "Loaf",
  ingredients: ["2 cups flour", "3 cups milk", "1 tsp salt"],
  steps: ["Warm the milk with the salt.", "Bake at 350 degrees."],
  data: {
    ingredients: ["2 cups flour", "1 tsp salt"],
    steps: ["Warm the milk with the salt.", "Bake at 375 degrees."],
  },
});
const card = (title: string, lines: string[], steps: string[]) =>
  `<h1>${title}</h1><h2>Ingredients</h2><ul>${lines
    .map((each) => `<li>${each}</li>`)
    .join("")}</ul><h2>Directions</h2><ol>${steps
    .map((each) => `<li>${each}</li>`)
    .join("")}</ol>`;
const TWO =
  card("Garlic bread", ["1 loaf bread"], ["Toast the bread."]) +
  card("Tomato soup", ["1 kg tomatoes"], ["Simmer the tomatoes."]);

/** Opens the check of a page that this person imports, in chef mode. */
async function check(page: Page, html: string, chef = true) {
  await register(page, { chef });
  return open(page, html);
}
async function open(page: Page, html: string) {
  const item = await imported(page, html);
  await page.goto("/imports/" + item.id);
  await expect(button(page, "Save recipe")).toBeVisible();
  return item;
}
const title = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true, level: 1 });
const count = (page: Page, words: string) => button(page, words + " to check");
const nothingLeft = (page: Page) => page.getByText("Nothing left to check");
const lineOf = (page: Page, text: string) =>
  page.getByRole("button", { name: new RegExp("^Edit (step \\d+ )?" + text) });
const original = (page: Page) =>
  page.getByRole("complementary", { name: "Original" });
const at = (page: Page) => new URL(page.url()).pathname;

/** The lines as saved, such as “Icing: 1 cup sugar”, with “?” where nobody was sure. */
function told({
  ingredients,
  steps,
  ingredient_groups = [],
  instruction_groups = [],
}: Document) {
  const words =
    (groups: Document["ingredient_groups"]) =>
    ({ text, group, unresolved }: Document["steps"][number]) => {
      const section = groups?.find(({ id }) => id === group)?.title;
      return (section ? section + ": " : "") + text + (unresolved ? " ?" : "");
    };
  return {
    ingredients: ingredients.map(words(ingredient_groups)),
    steps: steps.map(words(instruction_groups)),
  };
}
type Recipe = { id: string; number: number; document: Document };
const recipesOf = async (page: Page) => {
  const { recipes } = await call<{ recipes: Array<{ id: string }> }>(
    page,
    "GET",
    "/recipes",
  );
  return Promise.all(
    recipes.map(({ id }) => call<Recipe>(page, "GET", "/recipes/" + id)),
  );
};
/** Presses Save and reads the recipe that the server made. */
async function saved(page: Page) {
  await saveImport(page);
  const { document } = await call<Recipe>(page, "GET", at(page));
  return { title: document.title, ...told(document) };
}
const importOf = (page: Page, id: string) =>
  call<Imported>(page, "GET", "/imports/" + id);

test("one main button and no checkbox", async ({ page }) => {
  await check(page, BUNS);
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(page.locator("main .bg-accent")).toHaveText(["Save recipe"]);
  await expect(page.locator("summary", { hasText: "Tools" })).toHaveCount(0);
});

test("the number leads from one thing to the next", async ({ page }) => {
  await register(page, { chef: true });
  // The card of a link says the number that its page shows.
  const box = page.getByRole("searchbox");
  await box.fill("https://kitchen.example/stew");
  await pressEnter(box);
  const card = page.getByRole("region", { name: "Imports" });
  await expect(card).toContainText("1 thing to check");
  await card.getByRole("link").click();
  await expect(count(page, "1 thing")).toBeVisible();
  await open(page, BUNS);
  const [flour, both] = [
    page.getByRole("group", { name: "No step uses it. 2 cups flour" }),
    page.getByRole("group", { name: /^Two ingredients on one line/ }),
  ];
  const number = count(page, "2 things");
  for (const thing of [flour, both, flour]) {
    await number.click();
    await expect(thing).toBeFocused();
    await expect(thing).toBeInViewport({ ratio: 1 });
  }
  await button(page, "Keep it: 2 cups flour").click();
  await count(page, "1 thing").click();
  await expect(both).toBeFocused();
  await button(page, /^Keep as one/).click();
  await expect(nothingLeft(page)).toBeVisible();
  await expect(button(page, /to check$/)).toHaveCount(0);
  await expect(page.locator("main [role=status]")).toHaveText(
    "Nothing left to check",
  );
});

const LONG = recipePage({
  title: "Long stew",
  ingredients: Array.from({ length: 30 }, (_, i) => `${i + 1} g spice ${i}`),
  steps: Array.from({ length: 30 }, (_, i) => `Stir in spice ${i} and wait.`),
});
test("the original beside the recipe and over it", async ({ page }) => {
  await page.setViewportSize(SCREENS.desktop);
  await check(page, LONG);
  const show = button(page, "Show original").first();
  const save = (await button(page, "Save recipe").boundingBox())!;
  expect(Math.abs((await show.boundingBox())!.y - save.y)).toBeLessThan(5);
  for (const width of [1280, 768]) {
    await page.setViewportSize({ width, height: 800 });
    await show.click();
    const beside = original(page);
    await expect(beside).toBeVisible();
    const scrolls = beside.locator("[data-original]");
    const recipe = page.getByRole("region", { name: "Ingredients" });
    expect((await beside.boundingBox())!.x).toBeGreaterThan(
      (await recipe.boundingBox())!.x + 100,
    );
    const top = () => page.evaluate(() => window.scrollY);
    const inside = () => scrolls.evaluate((box) => box.scrollTop);
    await page.evaluate(() => window.scrollTo(0, 600));
    const before = await top();
    await scrolls.hover();
    await page.mouse.wheel(0, 300);
    // To the end of the wheel, because WebKit scrolls there bit by bit.
    await expect.poll(inside).toBe(300);
    expect(await top()).toBe(before);
    await page.getByRole("region", { name: "Steps" }).hover();
    await page.mouse.wheel(0, 300);
    await expect.poll(top).toBeGreaterThan(before);
    expect(await inside()).toBe(300);
    await button(page, "Close the original").click();
    await expect(beside).toHaveCount(0);
    await page.evaluate(() => window.scrollTo(0, 0));
  }
  await page.setViewportSize(SCREENS.phone);
  await button(page, "Show original").last().click();
  const sheet = page.getByRole("dialog", { name: "Original" });
  await expect(sheet).toContainText("Stir in spice 0 and wait.");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});

test("presses for the six pages", async ({ browser }) => {
  test.slow();
  /** What the screen before this one took, counted in the same way on `137eb977`. */
  const before = {
    chal_plain_unstructured: 1,
    chal_temp_conflict: 2,
    reg_nested_howto: 0,
    rep_grouped_bread: 1,
    rep_jsonld_soup: 0,
    sealed_pasta: 0,
  };
  const now: Record<string, number> = {};
  for (const [name, most] of Object.entries(before)) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await register(page, { chef: true });
    await openMore(page);
    await button(page, "Paste or upload a recipe").click();
    await page.getByLabel("Or a saved web page").setInputFiles({
      name: "page.html",
      mimeType: "text/html",
      buffer: readFileSync(`../backend/tests/fixtures/p09/${name}.html`),
    });
    await button(page, "Import").click();
    const done = page.getByText(/is saved$/).first();
    const save = button(page, "Save recipe");
    await expect(done.or(save).first()).toBeVisible();
    now[name] = 0;
    if (await save.isVisible()) {
      now[name] = 1;
      await saveImport(page);
      await expect(done).toBeVisible();
    }
    expect(await recipesOf(page), name).toHaveLength(1);
    expect(now[name], name).toBeLessThanOrEqual(most);
    await context.close();
  }
  // Together 3 instead of 4.
  expect(now).toEqual({ ...before, chal_temp_conflict: 1 });
});

test("a page with two recipes", async ({ page }) => {
  const first = await check(page, TWO);
  const both = page.getByRole("region", { name: "Recipes on this page" });
  await expect(both).toContainText(
    "This page holds 2 recipes. Save each one you want.",
  );
  await correctLine(page, /^Edit 1 loaf/, "2 loaves bread");
  await button(page, "Tomato soup").click();
  await expect(title(page, "Tomato soup")).toBeVisible();
  const second = at(page);
  expect(second).not.toBe("/imports/" + first.id);
  await expect(lineOf(page, "2 loaves")).toHaveCount(0);
  await page.goBack();
  await expect(lineOf(page, "2 loaves bread")).toBeVisible();
  await button(page, "Save recipe").click();
  await expect(page.getByText("Garlic bread is saved")).toBeVisible();
  await expect(page.getByText(/^This was saved before/)).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Open the recipe" }),
  ).toBeVisible();
  await expect(both.getByRole("listitem")).toHaveText([
    /Garlic bread/,
    "Tomato soup",
  ]);
  await button(page, "Tomato soup").click();
  await expect(title(page, "Tomato soup")).toBeVisible();
  await expect.poll(() => at(page)).toBe(second);
  await button(page, "Save recipe").click();
  await expect(page.getByText("Tomato soup is saved")).toBeVisible();
  const recipes = (await recipesOf(page)).map(({ document }) => told(document));
  expect(recipes.map(({ ingredients }) => ingredients[0]).sort()).toEqual([
    "1 kg tomatoes",
    "2 loaves bread",
  ]);
  await page.getByRole("link", { name: "Open the recipe" }).click();
  await expect.poll(() => at(page)).toMatch(/^\/recipes\//);
});

test("reject in one press, with a reason", async ({ page }) => {
  const { id } = await check(page, BUNS);
  const why = page.getByLabel("Why (optional)");
  await expect(why.getByRole("option")).toHaveText([
    "No reason",
    "It is the wrong recipe",
    "Something is missing",
    "Something is wrong",
    "I do not want it",
    "Something else",
  ]);
  await why.selectOption("Something is missing");
  const request = page.waitForRequest(/\/reject$/);
  await button(page, "Reject").click();
  expect((await request).postDataJSON()).toMatchObject({
    reason: "missing_content",
  });
  await expect(page.getByText("Buns was not saved")).toBeVisible();
  await expect.poll(() => at(page)).toBe("/recipes");
  expect((await importOf(page, id)).state).toBe("rejected");
  expect(await recipesOf(page)).toEqual([]);
});

/** Everything that shows at once: doubts of each kind, reasons, both titles and an open line. */
const CROWDED = LOAF.replace(
  "</html>",
  card(
    "A second recipe on the same page with a long name",
    ["1 kg tomatoes"],
    ["Simmer."],
  ) + "</html>",
);
for (const [name, viewport, size] of [
  ["390 px", SCREENS.phone, 100],
  ["390 px with 200% text", SCREENS.phone, 200],
  ["768 px", { width: 768, height: 1024 }, 100],
  ["1280 px", SCREENS.desktop, 100],
] as const)
  test(`readable, reachable and not sideways · ${name}`, async ({ page }) => {
    test.slow();
    await page.setViewportSize(viewport);
    await register(page, { chef: true });
    const item = await imported(page, CROWDED);
    const looks = async () => {
      await expectNoSideways(page);
      await expectReadable(page);
      await expectTouchable(page);
    };
    const bigger = () =>
      page.addStyleTag({ content: `html { font-size: ${size}%; }` });
    await page.goto("/imports/" + item.id);
    await expect(button(page, "Save recipe")).toBeVisible();
    await bigger();
    await looks();
    await lineOf(page, "1 tsp salt").click();
    await expect(page.getByLabel("Ingredient", { exact: true })).toBeFocused();
    await looks();
    await button(page, "Show original").first().click();
    await expect(page.getByText("The line you tapped")).toBeVisible();
    await looks();
    if (viewport === SCREENS.phone) await page.keyboard.press("Escape");
    await button(page, "Save recipe").click();
    await expect(page.getByText(/^This was saved before/)).toBeVisible();
    await looks();
  });

test("nothing moves with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(SCREENS.phone);
  await check(page, BUNS);
  await count(page, "2 things").click();
  await button(page, "Show original").first().click();
  await expect(page.getByRole("dialog", { name: "Original" })).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document
          .getAnimations()
          .filter((each) => Number(each.effect?.getTiming().duration) > 1)
          .length,
    ),
  ).toBe(0);
});

test("offline", async ({ page, context }) => {
  await check(page, BUNS);
  await correctLine(page, /^Edit step 1/, "Heat the milk.");
  await context.setOffline(true);
  await button(page, "Save recipe").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await button(page, "Remove it: 2 cups flour").click();
  await expect(lineOf(page, "2 cups flour")).toHaveCount(0);
  await context.setOffline(false);
  const { ingredients, steps } = await saved(page);
  expect(ingredients).not.toContain("2 cups flour");
  expect(steps[0]).toBe("Heat the milk.");
});

test("no ID in chef mode", async ({ page }) => {
  const item = await check(page, CROWDED);
  await button(page, "Show original").first().click();
  const words = await page.locator("main").innerText();
  const names = await page
    .locator("main [aria-label]")
    .evaluateAll((all) => all.map((each) => each.ariaLabel));
  const { ingredients, steps } = item.document;
  for (const id of [
    item.id,
    ...ingredients.map((line) => line.id),
    ...steps.map((line) => line.id),
  ])
    expect(words + names.join()).not.toContain(id.slice(0, 8));
  expect(words + names.join()).not.toMatch(
    /[0-9a-f]{16}|digest|draft|temp:|[a-z]_[a-z]|doubt|span|evidence/,
  );
});

test("a step added by hand settles its ingredient", async ({ page }) => {
  await check(page, BUNS);
  await button(page, "Add a step").click();
  await page.getByLabel("New steps").fill("Mix in the flour.");
  await button(page, "Done").click();
  await expect(count(page, "1 thing")).toBeVisible();
  await expect(page.getByText("No step uses it.")).toHaveCount(0);
  await button(page, /^Keep as one/).click();
  expect(await saved(page)).toMatchObject({
    ingredients: ["2 cups flour", "1 cup milk", "Salt and pepper, to taste"],
    steps: [{}, {}, {}, "Mix in the flour."].map((each, i) =>
      i === 3 ? each : expect.any(String),
    ),
  });
});

const LOAVES: Array<
  [what: string, answers: RegExp[], ingredients: string[], step: string]
> = [
  [
    "page, remove and leave out",
    [/^Use this: Bake at 350/, /^Remove it: 2 cups/, /^Leave it out: 3 cups/],
    ["1 tsp salt"],
    "Bake at 350 degrees.",
  ],
  [
    "data, keep and add",
    [/^Use this: Bake at 375/, /^Keep it: 2 cups/, /^Add it: 3 cups/],
    ["2 cups flour", "3 cups milk", "1 tsp salt"],
    "Bake at 375 degrees.",
  ],
  [
    "none",
    [],
    ["2 cups flour ?", "3 cups milk ?", "1 tsp salt"],
    "Bake at 350 degrees.",
  ],
];
for (const [what, answers, ingredients, step] of LOAVES)
  test(`each answer, up to the saved recipe · ${what}`, async ({ page }) => {
    await check(page, LOAF);
    for (const [index, answer] of answers.entries()) {
      await expect(
        count(page, `${3 - index} thing${index === 2 ? "" : "s"}`),
      ).toBeVisible();
      await button(page, answer).click();
    }
    expect(await saved(page)).toEqual({
      title: "Loaf",
      ingredients,
      steps: ["Warm the milk with the salt.", step],
    });
  });

test("each answer, up to the saved recipe · split, in its section", async ({
  page,
}) => {
  await check(
    page,
    "<h1>Eggs</h1><h2>Ingredients</h2><h3>Pan</h3><ul><li>2 eggs</li><li>Salt and pepper, to taste</li></ul>" +
      "<h2>Directions</h2><ol><li>Fry the eggs with the salt and pepper.</li></ol>",
  );
  await button(page, /^Split them/).click();
  await expect(lineOf(page, "Pepper, to taste")).toBeVisible();
  expect((await saved(page)).ingredients).toEqual([
    "Pan: 2 eggs",
    "Pan: Salt, to taste",
    "Pan: Pepper, to taste",
  ]);
});

test("each answer, up to the saved recipe · one text for two lines", async ({
  page,
}) => {
  const whole =
    "Whisk the eggs with sugar until pale and thick, then fold in the sifted flour gently.";
  await check(
    page,
    recipePage({
      title: "Sponge",
      ingredients: ["2 eggs", "1 cup sugar", "1 cup flour"],
      steps: [
        "Whisk the eggs with sugar until pale and thick",
        "then fold in the sifted flour gently for 2 minutes.",
      ],
      data: { steps: [whole] },
    }),
  );
  await button(page, "Use this: " + whole).click();
  await expect(nothingLeft(page)).toBeVisible();
  expect((await saved(page)).steps).toEqual([whole]);
});

test("a corrected line is saved without a mark", async ({ page }) => {
  await check(page, LOAF);
  await correctLine(page, /^Edit 2 cups flour/, "2 cups rye flour");
  await button(page, "Add an ingredient").click();
  await page.getByLabel("New ingredients").fill("3 cups milk");
  await button(page, "Done").click();
  await correctLine(page, /^Edit step 2/, "Bake at 360 degrees.");
  await expect(nothingLeft(page)).toBeVisible();
  const { ingredients, steps } = await saved(page);
  expect(ingredients).toEqual([
    "2 cups rye flour",
    "1 tsp salt",
    "3 cups milk",
  ]);
  expect(steps[1]).toBe("Bake at 360 degrees.");
});

test("lines corrected by hand, up to the saved recipe", async ({ page }) => {
  await check(
    page,
    recipePage({
      title: "Cake",
      ingredients: [
        "2 cups flour",
        "1 egg",
        "Bake for 20 minutes.",
        "1 cup jam",
      ],
      steps: ["Mix the flour, the egg and the jam."],
    }),
  );
  const box = page.getByLabel("Ingredient", { exact: true });
  await lineOf(page, "2 cups flour").click();
  await box.fill("2 cups flour\n\n1 tsp salt");
  await button(page, "Cancel").click();
  await expect(lineOf(page, "1 tsp salt")).toHaveCount(0);
  await correctLine(page, /^Edit 2 cups flour/, "2 cups flour\n\n1 tsp salt");
  await lineOf(page, "Bake for 20 minutes.").click();
  await button(page, "Move to steps").click();
  await lineOf(page, "1 cup jam").click();
  await page.getByLabel("Section (optional)").fill("Filling");
  await button(page, "Done").click();
  await expect(page.getByRole("heading", { name: "Filling" })).toBeVisible();
  await lineOf(page, "1 egg").click();
  await button(page, "Move up").click();
  await button(page, "Move up").click();
  await expect(button(page, "Move up")).toBeDisabled();
  await button(page, "Done").click();
  await button(page, "Add a step").click();
  await page.getByLabel("New steps").fill("A\nB\n\nC\nD\nE");
  await button(page, "Done").click();
  await lineOf(page, "C").click();
  await button(page, "Remove").click();
  await button(page, "Change the name").click();
  await page.getByLabel("Name of the recipe").fill("Jam cake");
  await button(page, "Done").click();
  await expect(title(page, "Jam cake")).toBeVisible();
  // The text of a line that is still open is saved too.
  await lineOf(page, "E").click();
  await page.getByLabel("Step", { exact: true }).fill("Eat.");
  expect(await saved(page)).toEqual({
    title: "Jam cake",
    ingredients: ["1 egg", "2 cups flour", "1 tsp salt", "Filling: 1 cup jam"],
    steps: [
      "Mix the flour, the egg and the jam.",
      "Bake for 20 minutes.",
      "A",
      "B",
      "D",
      "Eat.",
    ],
  });
});

test("a line is found in the original and added from it", async ({ page }) => {
  await check(
    page,
    recipePage({
      title: "Toast",
      ingredients: ["2 slices bread", "1 tbsp butter"],
      steps: ["Toast the bread.", "Spread the butter.", "Serve it warm."],
      data: {
        ingredients: ["2 slices bread", "1 tbsp butter", "1 pinch salt"],
        steps: ["Toast the bread.", "Spread the butter."],
      },
    }),
  );
  await correctLine(page, /^Edit 1 tbsp butter/, "2 tbsp butter");
  await button(page, "Show original").first().click();
  const mark = original(page).locator("[aria-current]");
  await expect(mark).toContainText("The line you tapped");
  await expect(mark).toContainText("1 tbsp butter");
  await expect(mark).toBeInViewport();
  const add = button(page, "Add it: 1 pinch salt");
  if (await add.isVisible()) await add.click();
  await lineOf(page, "1 pinch salt").click();
  await expect(mark).toHaveCount(0);
  await expect(
    original(page).getByText("The page does not show this line."),
  ).toBeVisible();
  await button(page, "Cancel").click();
  const last = original(page).getByRole("button", { name: "Serve it warm." });
  await last.click();
  await original(page).getByRole("button", { name: "Add to steps" }).click();
  expect((await saved(page)).steps).toEqual([
    "Toast the bread.",
    "Spread the butter.",
    "Serve it warm.",
  ]);
});

test("saved, and Undo", async ({ page }) => {
  const { id } = await check(page, BUNS);
  await saveImport(page);
  const message = page.getByRole("dialog").filter({ hasText: "Buns is saved" });
  await message.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Buns was removed")).toBeVisible();
  await expect.poll(() => at(page)).toBe("/recipes");
  await expect(page.getByText("No recipes yet")).toBeVisible();
  expect(await recipesOf(page)).toEqual([]);
  const gone = await page.request.get("/api/imports/" + id, {
    headers: { Authorization: "Bearer " + (await tabToken(page)) },
  });
  expect(gone.status()).toBe(404);
});

test("a refused Undo says why", async ({ page }) => {
  await check(page, BUNS);
  await saveImport(page);
  const [{ id, document, ...rest }] = await recipesOf(page);
  await call(page, "PUT", "/recipes/" + id, {
    base_revision: (rest as unknown as { revision_id: string }).revision_id,
    document: { ...document, title: "Buns of ours" },
  });
  await page
    .getByRole("dialog")
    .filter({ hasText: "Buns is saved" })
    .getByRole("button", { name: "Undo" })
    .click();
  await expect(
    page.getByText(/^Buns is still there\. The recipe was edited since/),
  ).toBeVisible();
  expect(await recipesOf(page)).toHaveLength(1);
});

/** The same person in another browser. */
async function secondDevice(browser: Browser, page: Page) {
  const other = await (await browser.newContext()).newPage();
  const token = await tabToken(page);
  await other.goto("/platform.html");
  await other.evaluate(
    (value) => sessionStorage.setItem("platform-token", value!),
    token,
  );
  return other;
}

test("two devices · changed elsewhere", async ({ page }) => {
  const { id } = await check(page, LOAF);
  await button(page, "Add it: 3 cups milk").click();
  await correctLine(page, /^Edit 2 cups flour/, "2 cups rye flour");
  const { draft_id, document } = await importOf(page, id);
  document.steps[0].text = "Warm the milk gently.";
  await call(page, "PUT", "/imports/" + id, { draft_id, document });
  await button(page, "Save recipe").click();
  await expect(page.getByRole("region", { name: "Your edits" })).toContainText(
    "2 cups rye flour",
  );
  await expect(
    page.getByRole("region", { name: "The newer version" }),
  ).toContainText("Warm the milk gently.");
  expect(await recipesOf(page)).toEqual([]);
  await button(page, "Keep my edits").click();
  expect(await saved(page)).toEqual({
    title: "Loaf",
    ingredients: ["2 cups rye flour", "3 cups milk", "1 tsp salt"],
    steps: ["Warm the milk with the salt.", "Bake at 350 degrees."],
  });

  await page.goto("/imports/" + (await imported(page, BUNS)).id);
  await correctLine(page, /^Edit 2 cups flour/, "Mine");
  const buns = await importOf(page, at(page).split("/")[2]);
  buns.document.title = "Theirs";
  await call(page, "PUT", "/imports/" + buns.id, {
    draft_id: buns.draft_id,
    document: buns.document,
  });
  await button(page, "Save recipe").click();
  await button(page, "Use the newer version").click();
  await expect(title(page, "Theirs")).toBeVisible();
  await expect(lineOf(page, "Mine")).toHaveCount(0);
  await expect(lineOf(page, "2 cups flour")).toBeVisible();
});

/** Archives a recipe and removes it for good, which keeps its import. */
async function removeForGood(page: Page, recipe: string) {
  const { revision_id: base_revision } = await call(page, "GET", recipe);
  await call(page, "POST", recipe + "/archive", { base_revision });
  const { preview_digest } = await call<{ preview_digest: string }>(
    page,
    "POST",
    recipe + "/purge/preview",
    { base_revision },
  );
  await call(page, "POST", recipe + "/purge", {
    base_revision,
    preview_digest,
  });
}

test("two devices · closed elsewhere", async ({ page, browser }) => {
  await check(page, BUNS);
  const other = await secondDevice(browser, page);
  const cases: Array<[(id: string) => Promise<void>, RegExp, boolean]> = [
    [async () => saveImport(other), /^This was saved before\. Change/, true],
    [
      async () => {
        await saveImport(other);
        await removeForGood(other, at(other));
      },
      /^This was saved before, and its recipe was removed/,
      false,
    ],
    [
      async () => {
        await button(other, "Reject").click();
        await expect(other.getByText("Buns was not saved")).toBeVisible();
      },
      /^This import was rejected/,
      false,
    ],
  ];
  for (const [close, words, link] of cases) {
    const { id } = await open(page, BUNS.replace("Buns", "Buns "));
    await correctLine(page, /^Edit 2 cups flour/, "Mine");
    await other.goto("/imports/" + id);
    await close(id);
    await button(page, "Save recipe").click();
    await expect(page.getByText(words)).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Your edits that were not saved" }),
    ).toContainText("Mine");
    await expect(
      page.getByRole("link", { name: "Open the recipe" }),
      words.source,
    ).toHaveCount(link ? 1 : 0);
  }
  await other.context().close();
});

/** Lets the next request arrive and drops its reply. */
const loseReply = (page: Page, path: RegExp) =>
  page.route(
    path,
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );

test("a lost reply", async ({ page }) => {
  await check(page, BUNS);
  await loseReply(page, /\/approve$/);
  await button(page, "Save recipe").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await correctLine(page, /^Edit 2 cups flour/, "Mine");
  await button(page, "Save recipe").click();
  await expect(
    page.getByText(/^The recipe was saved without your last edits/),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Your edits that were not saved" }),
  ).toContainText("Mine");
  await expect(
    page.getByRole("link", { name: "Open the recipe" }),
  ).toBeVisible();
  expect(await recipesOf(page)).toHaveLength(1);

  // Without an edit the second press is the same save.
  await open(page, BUNS.replace("20 minutes", "21 minutes"));
  await loseReply(page, /\/approve$/);
  await button(page, "Save recipe").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await saveImport(page);
  expect(await recipesOf(page)).toHaveLength(2);
  await loseReply(page, /\/undo$/);
  const undo = page
    .getByRole("dialog")
    .filter({ hasText: "Buns is saved" })
    .getByRole("button", { name: "Undo" });
  await undo.click();
  await expect(page.getByText(/^Buns may still be there/)).toBeVisible();
  await page
    .getByRole("dialog")
    .filter({ hasText: "Buns may still be there" })
    .getByRole("button", { name: "Undo" })
    .click();
  await expect(page.getByText("Buns was removed")).toBeVisible();
  expect(await recipesOf(page)).toHaveLength(1);

  const { id } = await open(page, BUNS.replace("20 minutes", "22 minutes"));
  await loseReply(page, /\/reject$/);
  await button(page, "Reject").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await button(page, "Reject").click();
  await expect(page.getByText("Buns was not saved")).toBeVisible();
  expect((await importOf(page, id)).state).toBe("rejected");
});

test("new doubts move nothing under a finger", async ({ page }) => {
  await register(page, { chef: true });
  // The last line is one that the fixture's model does not find.
  const html = recipePage({
    title: "Dough",
    ingredients: ["1 cup milk", "2 cups flour", "DIFFER 2 g salt"],
    steps: ["Mix the milk, the salt and the flour.", "Rest."],
  }).replace("<h2>Directions", "<h2>Steps");
  let done = false;
  await page.route(/\/api\/imports\/[^/]+(\/check)?$/, async (route) => {
    const reply = await route.fetch();
    const json = await reply.json();
    if (!done && route.request().method() === "GET") {
      if (json.check) json.check.done = false;
      if (json.doubts) json.doubts = [];
    }
    await route.fulfill({ response: reply, json });
  });
  const { id } = await imported(page, html);
  await expect
    .poll(async () => (await importOf(page, id)).doubts.length, {
      timeout: 15_000,
    })
    .toBe(1);
  await page.goto("/imports/" + id);
  await expect(nothingLeft(page)).toBeVisible();
  const step = lineOf(page, "Rest");
  await step.click();
  await page.getByLabel("Step", { exact: true }).fill("Rest for an hour");
  const box = page.getByLabel("Step", { exact: true });
  const place = async () => Math.round((await box.boundingBox())!.y);
  await page.evaluate(() => window.scrollBy(0, 40));
  const before = await place();
  done = true;
  await expect(count(page, "1 thing")).toBeVisible({ timeout: 10_000 });
  await expect(
    page.getByText("A second look did not find this line."),
  ).toBeVisible();
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("Rest for an hour");
  expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(2);
  await button(page, /^Remove it: DIFFER/).click();
  await page.unrouteAll({ behavior: "ignoreErrors" });
  expect(await saved(page)).toEqual({
    title: "Dough",
    ingredients: ["1 cup milk", "2 cups flour"],
    steps: ["Mix the milk, the salt and the flour.", "Rest for an hour"],
  });
});

test("closed imports and an earlier look", async ({ page }) => {
  await register(page);
  await page.goto("/imports");
  const link = page.getByLabel("Public recipe URL");
  await link.fill("https://recipes.example/soup");
  await button(page, "Fetch URL for review").click();
  await correctLine(page, /^Edit Salt/, "Sea salt");
  const first = at(page);
  await saveImport(page);
  await page.goto(first);
  await expect(page.getByText(/^This was saved before\. Change/)).toBeVisible();
  await expect(title(page, "Soup")).toBeVisible();
  await expect(page.getByText("Sea salt")).toBeVisible();
  await expect(button(page, /^(Edit|Save recipe|Reject|Add )/)).toHaveCount(0);
  await button(page, "Show original").click();
  await expect(original(page)).toContainText("Simmer");
  await page.goto("/imports");
  await link.fill("https://recipes.example/soup");
  await button(page, "Fetch URL for review").click();
  await button(page, "Recheck source").click();
  await expect(
    page.getByText(
      "You imported this page before. Saving it makes a second recipe.",
    ),
  ).toBeVisible();
  await button(page, /^Show the earlier one/).click();
  await expect(
    page.getByRole("dialog", { name: "The earlier import" }),
  ).toContainText("Sea salt");
});

test("the tools in dev mode", async ({ page }) => {
  const item = await check(page, BUNS, false);
  await openTools(page);
  await expect(
    page.getByText("Source digest · " + item.source.digest),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Local AI check" }),
  ).toBeVisible();
  await page.getByText("First reading").click();
  await expect(page.getByText("2 cups flour").last()).toBeVisible();
  await correctLine(page, /^Edit 2 cups flour/, "3 cups flour");
  await button(page, "Save corrections").click();
  await expect(page.getByText(/^Your corrections are saved/)).toBeVisible();
  const { document, state } = await importOf(page, item.id);
  expect(document.ingredients[0].text).toBe("3 cups flour");
  expect(state).toBe("review");
  await lineOf(page, "1 cup milk").click();
  await expect(
    page.getByRole("region", { name: "Interpretation of 1 cup milk" }),
  ).toBeVisible();
  await saveImport(page);
  await page.goto("/imports/" + item.id);
  await openTools(page);
  await expect(
    page.getByText("Source digest · " + item.source.digest),
  ).toBeVisible();
  await expect(button(page, "Save corrections")).toHaveCount(0);
  await page.goto("/imports");
  await expect(
    page.getByRole("region", { name: "All imports" }).getByRole("listitem"),
  ).toHaveText([/Buns.*Saved/]);
});

test("a refused page", async ({ page }) => {
  await register(page, { chef: true });
  const text =
    "Pan bread\nIngredients\n2 cups flour\nSteps\nMix it.\npassword: hunter2hunter2";
  await openMore(page);
  await button(page, "Paste or upload a recipe").click();
  await page.getByLabel("Text of the recipe").fill(text);
  await button(page, "Import").click();
  await expect(page.getByRole("alert")).toContainText(
    "This page holds something that looks like a password or key, so it was not kept. Paste its link, or copy only the text of the recipe.",
  );
  await expect(page.getByLabel("Text of the recipe")).toHaveValue(text);
});

test("a line that was left open is found and cleared", async ({ page }) => {
  await check(page, LOAF);
  expect((await saved(page)).ingredients).toEqual([
    "2 cups flour ?",
    "3 cups milk ?",
    "1 tsp salt",
  ]);
  await recipeLoaded(page);
  const line = (words: string) =>
    page.getByRole("listitem").filter({ hasText: words });
  await expect(line("2 cups flour").first()).toContainText("Not sure");
  await line("2 cups flour").first().getByRole("button").click();
  const sheet = page.getByRole("dialog", { name: "2 cups flour" });
  await expect(sheet).toContainText("Nobody was sure about this line");
  await button(page, "Review ingredient").click();
  await expect(page.getByLabel("Ingredient 1")).toBeFocused();
  await button(page, "This line is right: 2 cups flour").click();
  await page.getByLabel("Ingredient 2").fill("2 cups milk");
  await button(page, "Save recipe").click();
  // The editor shows this line too, so the page has to be back first.
  await recipeLoaded(page);
  await expect(line("2 cups milk").first()).toBeVisible();
  const [recipe] = await recipesOf(page);
  expect(told(recipe.document).ingredients).toEqual([
    "2 cups flour",
    "2 cups milk",
    "1 tsp salt",
  ]);
});

test("a reload keeps everything", async ({ page }) => {
  const item = await check(
    page,
    LOAF.replace("</html>", "<h2>Notes</h2><p>Use a heavy tin.</p></html>"),
  );
  const number = page.locator("main [role=status]");
  await button(page, "Add it: 3 cups milk").click();
  await correctLine(page, /^Edit step 1/, "Heat the milk.");
  const fine = button(page, /^It is fine/);
  while (await fine.count()) await fine.first().click();
  await lineOf(page, "1 tsp salt").click();
  const box = page.getByLabel("Ingredient", { exact: true });
  await box.fill("2 tsp sal");
  const before = await number.textContent();
  await page.reload();
  await expect(box).toHaveValue("2 tsp sal");
  await expect(lineOf(page, "3 cups milk")).toBeVisible();
  await expect(lineOf(page, "Heat the milk.")).toBeVisible();
  await expect(number).toHaveText(before!);
  // Nothing of it reached the server.
  expect((await importOf(page, item.id)).draft_id).toBe(item.draft_id);
});

test("the next person sees nothing of it", async ({ page }) => {
  const item = await check(page, BUNS);
  await correctLine(page, /^Edit 2 cups flour/, "Private flour");
  await lineOf(page, "1 cup milk").click();
  await page.getByLabel("Ingredient", { exact: true }).fill("Private milk");
  expect(await storedText(page)).toContain("Private milk");
  await settings(page).click();
  await signOut(page);
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(await storedText(page)).not.toContain("Private");
  await register(page, { chef: true });
  await page.goto("/imports/" + item.id);
  await expect(
    page.getByRole("heading", { name: "Page not found" }),
  ).toBeVisible();
  await expect(page.getByText(/Buns|flour|milk/)).toHaveCount(0);
});

test("by keyboard", async ({ page }) => {
  await check(page, LOAF);
  const enter = async (control: Locator) => {
    await tabTo(page, control);
    await expectFocusShown(control);
    await page.keyboard.press("Enter");
  };
  await enter(count(page, "3 things"));
  const flour = page.getByRole("group", { name: /^No step uses it/ });
  await expect(flour).toBeFocused();
  await expectFocusShown(flour);
  // Its control goes with the answer, so the focus moves to the next thing.
  await enter(button(page, "Keep it: 2 cups flour"));
  await expect(
    page.getByRole("group", { name: /^Only one part of the page/ }),
  ).toBeFocused();
  await enter(button(page, "Add it: 3 cups milk"));
  await expect(
    page.getByRole("group", { name: /^The page gives this line/ }),
  ).toBeFocused();
  await enter(button(page, "Use this: Bake at 375 degrees."));
  await expect(title(page, "Loaf")).toBeFocused();
  await enter(lineOf(page, "1 tsp salt"));
  await expect(page.getByLabel("Ingredient", { exact: true })).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.type(" or less");
  await enter(button(page, "Done"));
  await expect(lineOf(page, "1 tsp salt or less")).toBeFocused();
  await enter(button(page, "Show original").last());
  await expect(original(page)).toBeVisible();
  await enter(button(page, "Close the original"));
  await expect(button(page, "Show original").last()).toBeFocused();
  await enter(button(page, "Save recipe"));
  await page.waitForURL(/\/recipes\/.+/);
  expect((await recipesOf(page)).map(({ document }) => told(document))).toEqual(
    [
      {
        ingredients: ["2 cups flour", "3 cups milk", "1 tsp salt or less"],
        steps: ["Warm the milk with the salt.", "Bake at 375 degrees."],
      },
    ],
  );
  await open(page, BUNS);
  await page.getByLabel("Why (optional)").focus();
  await page.keyboard.type("I do");
  await enter(button(page, "Reject"));
  await expect(page.getByText("Buns was not saved")).toBeVisible();
});

test.describe("by touch at 390 px", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("by touch at 390 px", async ({ page }) => {
    await check(page, LOAF);
    await count(page, "3 things").tap();
    await button(page, "Remove it: 2 cups flour").tap();
    await button(page, "Leave it out: 3 cups milk").tap();
    await button(page, "Use this: Bake at 350 degrees.").tap();
    await lineOf(page, "1 tsp salt").tap();
    await page.getByLabel("Ingredient", { exact: true }).fill("2 tsp salt");
    await button(page, "Done").tap();
    await button(page, "Show original").first().tap();
    const sheet = page.getByRole("dialog", { name: "Original" });
    await expect(sheet.getByText("The line you tapped")).toBeVisible();
    await sheet.getByRole("button", { name: "Close" }).tap();
    await saveImport(page, tap);
    expect(
      (await recipesOf(page)).map(({ document }) => told(document)),
    ).toEqual([
      {
        ingredients: ["2 tsp salt"],
        steps: ["Warm the milk with the salt.", "Bake at 350 degrees."],
      },
    ]);
    await open(page, BUNS);
    await button(page, "Reject").tap();
    await expect(page.getByText("Buns was not saved")).toBeVisible();
  });
});
