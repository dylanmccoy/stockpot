import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, type Locator, type Page } from "@playwright/test";
import { button, call, seed, tabTo } from "./dinners";
import {
  openLibrary,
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
import { pressEnter } from "./keyboard";
import { fromMenu, recipeLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

const DAL = "https://kitchen.example/dal";
const STEW = "https://kitchen.example/stew";
const BLOCKED = "https://kitchen.example/blocked";
const BOX = "Search, or paste a recipe link";
const PLAIN =
  "Pan bread\nIngredients\n2 cups flour\n1 tsp salt\nSteps\nMix the flour and salt.\nBake for 30 minutes.";

const box = (page: Page) => page.getByRole("searchbox", { name: BOX });
const card = (page: Page, name: string | RegExp) =>
  page
    .getByRole("region", { name: "Imports" })
    .getByRole("group", { name, exact: true });
const recipe = (page: Page, name: string) =>
  page
    .getByRole("list", { name: "Recipes", exact: true })
    .getByRole("link", { name, exact: true });
const control = (page: Page, name: string | RegExp) =>
  page.getByRole("region", { name: "Imports" }).getByRole("button", { name });
/** A message is a dialog too. */
const panel = (page: Page) =>
  page.getByRole("dialog", { name: "Paste or upload a recipe" });
const at = (page: Page) => new URL(page.url()).pathname;
const links = async (page: Page) =>
  (await call<{ links: object[] }>(page, "GET", "/imports/links")).links;

/** Pastes with the keys, as a cook does. */
async function paste(page: Page, text: string) {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate((words) => navigator.clipboard.writeText(words), text);
  await box(page).focus();
  await page.keyboard.press("ControlOrMeta+V");
}

type Shown = {
  title: string;
  missing?: string[];
  unsure?: number;
  of?: number;
  minutes?: number | null;
  cooked?: number;
};
/** Lists recipes that the household does not have, so each has just the foods the test wants. */
const lists = (page: Page, recipes: Shown[], after?: Promise<void>) =>
  page.route("**/api/recipe-summaries", async (route) => {
    await after;
    return route.fulfill({
      json: {
        recipes: recipes.map(
          (
            {
              title,
              missing = [],
              unsure = 0,
              of = 12,
              minutes = 25,
              cooked = 3,
            },
            i,
          ) => ({
            id: "made-up-" + i,
            revision_id: "r" + i,
            title,
            servings: 4,
            total_minutes: minutes,
            picture: {
              kind: null,
              version: 0,
              updated_at: null,
              photo: null,
              drawing: null,
            },
            drawing: {
              dish_type: i % 2 ? "soup" : "salad",
              color: "red",
              ingredients: ["tomato"],
            },
            cooked_count: cooked,
            last_cooked_at: null,
            last_rating: 5,
            clean_plates_count: 3,
            status: missing.length ? "missing" : unsure ? "unsure" : "ready",
            food_count: of,
            missing_count: missing.length,
            unsure_count: unsure,
            missing: missing.map((name) => ({
              food_id: name,
              name,
              lines: [],
            })),
            unsure: [],
          }),
        ),
      },
    });
  });
async function shows(page: Page, recipes: Shown[]) {
  await lists(page, recipes);
  await openLibrary(page);
  await expect(recipe(page, recipes[0].title)).toBeVisible();
}
const FOODS = [
  "Lemons",
  "Parmesan",
  "Basil",
  "Extra virgin olive oil",
  "Monterey Jack",
  "Garlic",
];
/** Each kind of line, with a long title next to a short one. */
const EVERY_LINE: Shown[] = [
  { title: "A none" },
  { title: "B one", missing: ["Lemons"] },
  {
    title: "C eleven, and a title that takes more than one line on a phone",
    missing: Array.from({ length: 11 }, (_, i) => "Food " + i),
  },
  {
    title: "D long name",
    missing: ["Black mustard seeds from the shop around the corner"],
  },
  { title: "E six", missing: FOODS },
  { title: "F three", missing: FOODS.slice(0, 3), minutes: null },
  { title: "G unsure", unsure: 12 },
  { title: "H one unsure", unsure: 1 },
  { title: "I nobody knows", unsure: 0, of: 0 },
  { title: "J many unsure", unsure: 28 },
];

for (const [name, viewport, size] of [
  ["390 px", SCREENS.phone, 100],
  ["1280 px", SCREENS.desktop, 100],
  ["390 px with 200% text", SCREENS.phone, 200],
  ["1280 px with 200% text", SCREENS.desktop, 200],
] as const)
  test(`cards of a row are equally high, and the food line fits · ${name}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await register(page, { chef: true });
    await page.addStyleTag({ content: `html { font-size: ${size}%; }` });
    await shows(page, EVERY_LINE);
    const cards = await page
      .getByRole("list", { name: "Recipes", exact: true })
      .evaluate(async (list) => {
        const found = [];
        for (const item of list.children as HTMLCollectionOf<HTMLElement>) {
          // The browser gives a card its real height once it is seen.
          item.scrollIntoView();
          await new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          );
          const [card] = item.children;
          const line = item.querySelector<HTMLElement>("[data-food]")!;
          const range = document.createRange();
          range.selectNodeContents(line);
          const words = range.getBoundingClientRect();
          found.push({
            left: Math.round(item.getBoundingClientRect().left),
            row: item.offsetTop,
            height: Math.round(card.getBoundingClientRect().height),
            line: line.textContent,
            lines: Math.round(
              line.offsetHeight / parseFloat(getComputedStyle(line).lineHeight),
            ),
            // The line grows with its words, so only the card shows whether they fit.
            cut: words.right > card.getBoundingClientRect().right - 2,
          });
        }
        return found;
      });
    for (const { line, lines, cut } of cards)
      expect([line, lines, cut]).toEqual([line, 1, false]);
    for (const { row, height } of cards)
      expect(height).toBe(cards.find((first) => first.row === row)!.height);
    const columns = new Set(cards.map(({ left }) => left)).size;
    expect(columns).toBe((viewport.width === 390 ? 2 : 4) / (size / 100));
    const said = cards.map(({ line }) => line);
    expect(said[0]).toBe("You have everything");
    expect(said[2]).toBe("Missing 11 of 12");
    expect(said[3]).toBe("Missing 1 thing");
    expect(said[5]).toMatch(/^Missing lemons(, parmesan)?(, basil| \+\d)$/);
    await expectNoSideways(page);
  });

test("one paste makes a recipe, and Undo removes it", async ({ page }) => {
  await register(page, { chef: true });
  await paste(page, DAL);
  await expect(card(page, "Coconut dal is saved")).toContainText(
    "Nothing to check",
  );
  await expect(recipe(page, "Coconut dal")).toBeVisible();
  await expect(box(page)).toHaveValue("");
  await control(page, "Undo: Coconut dal").click();
  await expect(card(page, "Coconut dal is saved")).toHaveCount(0);
  await expect(recipe(page, "Coconut dal")).toHaveCount(0);
  await expect(page.getByText("No recipes yet")).toBeVisible();
  expect(await links(page)).toEqual([]);
});

test("an import goes on while its page is left", async ({ page }) => {
  await register(page, { chef: true });
  await paste(page, DAL + "?slow");
  await expect(card(page, /^(Waiting to read|Reading)/)).toBeVisible();
  await settings(page).click();
  await expect(button(page, "Sign out")).toBeVisible();
  await expect.poll(() => links(page)).toMatchObject([{ stage: "saved" }]);
  await page.goBack();
  await expect(card(page, "Coconut dal is saved")).toBeVisible();
  await paste(page, STEW);
  await expect(card(page, "Beef stew")).toContainText("to check");
  await page.reload();
  await expect(card(page, "Coconut dal is saved")).toBeVisible();
  await card(page, "Beef stew").getByRole("link").click();
  await expect(page.getByRole("heading", { name: "Beef stew" })).toBeVisible();
  await expect.poll(() => at(page)).toMatch(/^\/imports\/.+/);
});

test("a text in place of its page", async ({ page }) => {
  await register(page, { chef: true });
  await paste(page, BLOCKED);
  const failed = card(page, "kitchen.example could not be imported");
  await expect(failed).toContainText("The page is blocked.");
  await control(page, "Paste the text: kitchen.example").click();
  await page.getByLabel("Text of the recipe").fill(PLAIN);
  await button(page, "Import").click();
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(() => links(page)).toEqual([]);
});

test("a pasted text saves itself or opens its check", async ({ page }) => {
  await register(page, { chef: true });
  await paste(page, PLAIN);
  await expect(page.getByLabel("Text of the recipe")).toHaveValue(PLAIN);
  await button(page, "Import").click();
  // The page of the import, or the list with its message. The server decides which.
  await expect(
    page
      .getByText("Pan bread is saved")
      .or(page.getByRole("heading", { name: "Pan bread" }))
      .first(),
  ).toBeVisible();
  await openLibrary(page);
  await openMore(page);
  await button(page, "Paste or upload a recipe").click();
  await expect(page.getByLabel("Text of the recipe")).toHaveValue("");
  await page.getByLabel("Or a saved web page").setInputFiles({
    name: "stew.html",
    mimeType: "text/html",
    buffer: Buffer.from(
      '<script type="application/ld+json">{"@type":"Recipe","name":"Bread","recipeIngredient":["Flour"],"recipeInstructions":["Bake at 375 degrees"]}</script>' +
        "<h1>Bread</h1><h2>Ingredients</h2><ul><li>Flour</li></ul><h2>Directions</h2><p>Bake at 350 degrees</p>",
    ),
  });
  await button(page, "Import").click();
  await expect(page.getByRole("heading", { name: "Bread" })).toBeVisible();
  await page.goBack();
  await expect(card(page, "Bread")).toContainText("Waiting to be checked");
});

test("a photo never shows in the list", async ({ page }) => {
  await register(page, { chef: true });
  const { id } = await seed(page, {
    title: "Soup",
    ingredients: [],
    steps: [],
  });
  const sent = await page.request.put(`/api/recipes/${id}/picture/photo`, {
    data: readFileSync("platform-e2e/images/rotated-photo.jpg"),
    headers: {
      Authorization: "Bearer " + (await tabToken(page)),
      "Content-Type": "image/jpeg",
      "X-Operation-Key": randomUUID(),
      "X-Picture-Version": "0",
    },
  });
  expect(sent.ok(), await sent.text()).toBeTruthy();
  const { recipes } = await call<{
    recipes: Array<{ picture: { kind: string } }>;
  }>(page, "GET", "/recipe-summaries");
  expect(recipes[0].picture.kind).toBe("photo");
  await openLibrary(page);
  const list = page.getByRole("list", { name: "Recipes", exact: true });
  await expect(list.locator("svg path").first()).toBeAttached();
  await expect(list.locator("img")).toHaveCount(0);
});

test("a lost reply and a reload make one import", async ({ page }) => {
  await register(page, { chef: true });
  const sent: object[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/imports/links"))
      sent.push(request.postDataJSON());
  });
  await page.route("**/api/imports/links", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort("failed");
  });
  await paste(page, DAL);
  await expect(card(page, /^No answer yet/)).toBeVisible();
  await page.unroute("**/api/imports/links");
  await page.reload();
  await expect(card(page, "Coconut dal is saved")).toHaveCount(1);
  await expect(card(page, /^No answer yet/)).toHaveCount(0);
  expect(await links(page)).toHaveLength(1);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
});

test("offline", async ({ page, context }) => {
  await register(page, { chef: true });
  await seed(page, { title: "Soup", ingredients: [], steps: [] });
  await openLibrary(page);
  await context.setOffline(true);
  await box(page).fill(DAL);
  await button(page, "Import page").click();
  await expect(card(page, /^No answer yet/)).toBeVisible();
  await box(page).fill("so");
  await expect(recipe(page, "Soup")).toBeVisible();
  await context.setOffline(false);
  await expect(card(page, "Coconut dal is saved")).toBeVisible();
});

test("two devices", async ({ page, browser }) => {
  await register(page, { chef: true });
  await paste(page, BLOCKED);
  await expect(card(page, /could not be imported$/)).toBeVisible();
  const token = await tabToken(page);
  const other = await (await browser.newContext()).newPage();
  await other.goto("/");
  await other.evaluate(
    (value) => sessionStorage.setItem("platform-token", value),
    token!,
  );
  await other.goto("/");
  await control(other, "Dismiss: kitchen.example").click();
  await expect(card(other, /could not be imported$/)).toHaveCount(0);
  await control(page, "Try again: kitchen.example").click();
  await expect(card(page, /could not be imported$/)).toHaveCount(0);
  await expect(
    page.getByText(/This import was changed somewhere else/),
  ).toBeVisible();
});

test("Undo after an edit", async ({ page }) => {
  await register(page, { chef: true });
  await paste(page, DAL);
  await recipe(page, "Coconut dal").click();
  await recipeLoaded(page);
  await fromMenu(page, "Edit recipe");
  await page.getByLabel("Title").fill("Red dal");
  await button(page, "Save recipe").click();
  await expect(
    page.getByRole("heading", { name: "Red dal", level: 1 }),
  ).toBeVisible();
  await openLibrary(page);
  await control(page, /^Undo/).click();
  await expect(card(page, /is saved$/)).toContainText(
    "The recipe was edited since.",
  );
  await expect(recipe(page, "Red dal")).toBeVisible();
});

test("Back finds the same place", async ({ page }) => {
  // A card under the pointer lifts, which is not what is measured.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(SCREENS.phone);
  await register(page, { chef: true });
  const { id } = await seed(page, {
    title: "Soup",
    ingredients: [],
    steps: [],
  });
  const many = Array.from({ length: 120 }, (_, i) => ({
    title: `Soup ${String(i).padStart(3, "0")}${i % 3 ? "" : " with a title of two lines"}`,
    minutes: 20,
  }));
  await shows(page, [...many, { title: "Bread", minutes: 90 }]);
  await box(page).fill("soup");
  await button(page, /^30 min or less/).click();
  const middle = recipe(page, "Soup 071");
  await middle.evaluate((link) => link.scrollIntoView({ block: "center" }));
  const place = async () => Math.round((await middle.boundingBox())!.y);
  // Until the cards around it have their real height.
  let before = NaN;
  await expect(async () => {
    const last = before;
    before = await place();
    expect(before).toBe(last);
  }).toPass();
  // Opens a page that exists, from the same link.
  await page.route("**/api/recipes/made-up-71", (route) =>
    route.continue({ url: route.request().url().replace("made-up-71", id) }),
  );
  let asked = 0;
  await middle.click();
  await expect(page).toHaveURL(/made-up-71$/);
  await page.route("**/api/recipe-summaries", (route) => {
    asked++;
    return route.abort();
  });
  await page.goBack();
  await expect(middle).toBeVisible();
  await expect.poll(place).toBeGreaterThan(before - 3);
  await expect.poll(place).toBeLessThan(before + 3);
  await expect(box(page)).toHaveValue("soup");
  await expect(button(page, /^30 min or less/)).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect.poll(() => asked).toBeGreaterThan(0);
});

test("a busy list moves no card", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(SCREENS.phone);
  await register(page, { chef: true });
  await shows(page, EVERY_LINE);
  const first = recipe(page, "A none");
  await settings(page).click();
  await expect(button(page, "Sign out")).toBeVisible();
  let answer = () => undefined as void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/recipe-summaries", async (route) => {
    await answered;
    return route.fulfill({ status: 503, json: { detail: "Busy" } });
  });
  await page.goBack();
  await expect(first).toBeVisible();
  const place = async () => Math.round((await first.boundingBox())!.y);
  const before = await place();
  const problem = page.getByText("Your recipes could not load.");
  // Held down, so nothing is drawn yet.
  await first.hover();
  await page.mouse.down();
  answer();
  await page.waitForResponse("**/api/recipe-summaries");
  expect(await place()).toBe(before);
  await page.mouse.move(1, 300);
  await page.mouse.up();
  await expect(problem).toBeAttached();
  expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(1);
});

test.describe("by touch, below the cards", () => {
  test.use({ hasTouch: true, isMobile: true });
  // Two leave the page short. Of ten, some are above the screen once the button is kept in place.
  // On the low screen the page can scroll on a little, but not once the cards have their height.
  for (const [count, screen] of [
    [2, SCREENS.phone],
    [10, SCREENS.phone],
    [10, { width: 375, height: 667 }],
  ] as const)
    test(`${count} recipes that come just before a tap at ${screen.height} px`, async ({
      page,
    }) => {
      await page.setViewportSize(screen);
      await register(page);
      await expect(page.getByText("No recipes yet")).toBeVisible();
      let answer = () => undefined as void;
      const answered = new Promise<void>((resolve) => (answer = resolve));
      const recipes = Array.from({ length: count }, (_, i) => ({
        title: "Soup " + i,
        minutes: null,
        cooked: 0,
      }));
      await lists(page, recipes, answered);
      await openLibrary(page, tap);
      await page.getByText("⋯ Advanced import").tap();
      const last = button(page, "Import YAML / JSON");
      await last.scrollIntoViewIfNeeded();
      const { x, y, width, height } = (await last.boundingBox())!;
      answer();
      await expect(recipe(page, "Soup 0")).toBeVisible();
      // The cards get their real height as they are drawn.
      await page.evaluate(async () => {
        for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
      });
      const now = (await last.boundingBox())!.y;
      // The finger was on its way to where the button was.
      await page.touchscreen.tap(x + width / 2, y + height / 2);
      await expect(page).toHaveURL(/\/recipes\/import-text$/);
      expect(Math.abs(now - y)).toBeLessThanOrEqual(1);
    });
});

const LINK = {
  job_id: "j",
  state: "submitted",
  title: null,
  cancelling: false,
  problem: null,
  reason: null,
  retries_left: 3,
  fallback: null,
  import_id: null,
  recipe_id: null,
  doubt_count: null,
  review_reasons: null,
  matches: [],
  matches_truncated: false,
  started_at: "2026-12-24T10:00:00Z",
  site: "example.com",
};
/** Answers for the links of the household. The test changes `now` between two reads. */
async function linksAre(page: Page, now: { links: object[] }) {
  await page.route("**/api/imports/links", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: now })
      : route.fallback(),
  );
}
const one = (changes: object = {}) => ({
  ...LINK,
  link_id: "one",
  stage: "reading",
  done: false,
  ...changes,
});
const two = (changes: object = {}) =>
  one({ link_id: "two", site: "b.example", ...changes });
const FAILED = {
  stage: "failed",
  done: true,
  reason:
    "The page asks for a sign-in, so nobody but its readers can open it. Paste the recipe instead.",
};

test("a card that changes moves nothing under a finger", async ({ page }) => {
  // A card under the pointer lifts, which is not what is measured.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(SCREENS.phone);
  await register(page, { chef: true });
  const now = { links: [one(), two()] as object[] };
  await linksAre(page, now);
  await shows(page, EVERY_LINE);
  const used = control(page, "Cancel: b.example");
  const place = async (target: Locator) =>
    Math.round((await target.boundingBox())!.y);
  await used.focus();
  let before = await place(used);
  now.links = [one(FAILED), two()];
  await expect(card(page, /could not be imported$/)).toBeVisible();
  expect(Math.abs((await place(used)) - before)).toBeLessThanOrEqual(1);
  now.links = [two()];
  await expect(card(page, /could not be imported$/)).toHaveCount(0);
  expect(Math.abs((await place(used)) - before)).toBeLessThanOrEqual(1);
  await expect(used).toBeFocused();

  // Pressed: nothing is drawn until the finger is up.
  const pressed = recipe(page, "B one");
  await pressed.hover();
  before = await place(pressed);
  await page.mouse.down();
  now.links = [one(FAILED), two()];
  await page.waitForResponse("**/api/imports/links");
  await page.waitForResponse("**/api/imports/links").catch(() => undefined);
  expect(await place(pressed)).toBe(before);
  await page.mouse.up();
  await expect(page).toHaveURL(/made-up-1$/);
});

test("a pasted link that is taken moves nothing under a finger", async ({
  page,
}) => {
  // A card under the pointer lifts, which is not what is measured.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(SCREENS.phone);
  await register(page, { chef: true });
  await linksAre(page, { links: [] as object[] });
  await shows(page, EVERY_LINE);
  let take = () => undefined as void;
  const taken = new Promise<void>((resolve) => (take = resolve));
  await page.route("**/api/imports/links", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await taken;
    return route.fulfill({ json: one() });
  });
  await paste(page, "https://example.com/dal");
  await expect(card(page, /^Sending the link/)).toBeVisible();
  const pressed = recipe(page, "B one");
  await pressed.hover();
  const place = async () => Math.round((await pressed.boundingBox())!.y);
  const before = await place();
  await page.mouse.down();
  const answer = page.waitForResponse(
    (reply) => reply.request().method() === "POST",
  );
  take();
  await answer;
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  expect(await place()).toBe(before);
  await page.mouse.up();
  await expect(page).toHaveURL(/made-up-1$/);
});

test("where the focus goes", async ({ page }) => {
  await register(page, { chef: true });
  const now = { links: [one()] as object[] };
  await linksAre(page, now);
  await openLibrary(page);
  await control(page, "Cancel: example.com").focus();
  now.links = [one(FAILED)];
  await expect(card(page, /could not be imported$/)).toBeFocused();
  now.links = [];
  await openLibrary(page);
  await expect(card(page, /could not be imported$/)).toHaveCount(0);

  // The card itself is gone.
  await page.unroute("**/api/imports/links");
  await paste(page, BLOCKED);
  await pressEnter(control(page, "Dismiss: kitchen.example"));
  await expect(
    page.getByRole("heading", { name: "Recipes", exact: true }),
  ).toBeFocused();
});

for (const [name, viewport] of Object.entries({
  ...SCREENS,
  tablet: { width: 768, height: 1024 },
}))
  test(`readable, reachable and not sideways · ${name}`, async ({ page }) => {
    // Colors that fade in a card out of view would stand still halfway.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize(viewport);
    await register(page, { chef: name === "phone" });
    await linksAre(page, {
      links: [
        one(),
        two(FAILED),
        one({
          link_id: "3",
          stage: "question",
          done: true,
          matches: [
            { id: "i", title: "Old dal", state: "approved", recipe_id: "r" },
          ],
        }),
        one({
          link_id: "4",
          stage: "ready_to_check",
          done: true,
          title: "Stew",
          import_id: "i4",
          doubt_count: 1,
          review_reasons: [],
        }),
        one({
          link_id: "5",
          stage: "saved",
          done: true,
          title: "Pie",
          import_id: "i5",
          recipe_id: "r5",
        }),
      ],
    });
    await shows(page, EVERY_LINE);
    await openMore(page);
    await page.getByLabel("Show archived recipes").check();
    await box(page).fill(DAL);
    await expect(card(page, "Pie is saved")).toBeVisible();
    await expectNoSideways(page);
    await expectTouchable(page);
    await expectReadable(page);
    await button(page, "Paste or upload a recipe").click();
    await expect(panel(page)).toBeVisible();
    await expectNoSideways(page);
    await expectTouchable(page);
    await expectReadable(page);
    if (name !== "phone") return;
    await page.keyboard.press("Escape");
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    await expectNoSideways(page);
  });

test("nothing moves with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await register(page, { chef: true });
  await linksAre(page, { links: [one()] });
  await shows(page, EVERY_LINE);
  await recipe(page, "A none").hover();
  await openMore(page);
  await button(page, "Paste or upload a recipe").click();
  await expect(panel(page)).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.getAnimations().filter(({ playState }) => playState !== "idle")
          .length,
    ),
  ).toBe(0);
});

test("no ID in chef mode", async ({ page }) => {
  await register(page, { chef: true });
  await paste(page, STEW + "\n" + DAL);
  await expect(card(page, "Beef stew")).toContainText("to check");
  await expect(card(page, "Coconut dal is saved")).toBeVisible();
  await openMore(page);
  await page.getByLabel("Show archived recipes").check();
  await expect(page.getByText("No recipe is archived.")).toBeVisible();
  const words = await page.getByRole("main").innerText();
  expect(words).not.toMatch(
    /[0-9a-f]{8}|\b\w+_\w+\b|revision|digest|JSON|YAML|undefined|null/i,
  );
});

test("the next person sees nothing of it", async ({ page }) => {
  await register(page, { chef: true });
  await page.route("**/api/imports/links", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.abort("failed");
  });
  await paste(page, DAL);
  await expect(card(page, /^No answer yet/)).toBeVisible();
  await openMore(page);
  await button(page, "Paste or upload a recipe").click();
  await page.getByLabel("Text of the recipe").fill("Private pie");
  await page.keyboard.press("Escape");
  await box(page).fill("private");
  await button(page, /^Can make now/).click();
  expect(await storedText(page)).toContain("Private pie");
  // A reply that is still on its way.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.unroute("**/api/imports/links");
  await page.route(
    "**/api/imports/links",
    async (route) => {
      await gate;
      await route.fulfill({
        json: { links: [one({ stage: "saved", done: true, title: "Secret" })] },
      });
    },
    { times: 1 },
  );
  await openLibrary(page);
  await signOut(page);
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(await storedText(page)).toBe("{}{}");
  await register(page, { chef: true });
  release();
  await expect(box(page)).toHaveValue("");
  await expect(button(page, "All 0")).toHaveAttribute("aria-pressed", "true");
  await expect(card(page, /./)).toHaveCount(0);
  await expect(page.getByText(/Secret|kitchen\.example/)).toHaveCount(0);
  await openMore(page);
  await button(page, "Paste or upload a recipe").click();
  await expect(page.getByLabel("Text of the recipe")).toHaveValue("");
});

for (const [name, act, viewport] of [
  ["by keyboard", null, SCREENS.desktop],
  ["by touch at 390 px", tap, SCREENS.phone],
] as const)
  test.describe(name, () => {
    test.use({ viewport, hasTouch: !!act, isMobile: !!act });
    test("search, link, text and cards", async ({ page }) => {
      await register(page, { chef: true });
      const use = async (target: Locator) => {
        if (act) return act(target);
        await tabTo(page, target);
        await page.keyboard.press("Enter");
      };
      /** The whole card shows the focus, not the link in it. */
      const openCard = async (link: Locator) => {
        if (act) return act(link);
        await box(page).focus();
        while (!(await link.evaluate((a) => a === document.activeElement)))
          await page.keyboard.press("Tab");
        const shown = link.locator("xpath=ancestor::*[@data-ui][1]");
        await expect(shown).not.toHaveCSS("outline-style", "none");
        await page.keyboard.press("Enter");
      };
      await use(box(page));
      await page.keyboard.type(DAL);
      await use(button(page, "Import page"));
      await expect(card(page, "Coconut dal is saved")).toBeVisible();
      await expect(recipe(page, "Coconut dal")).toBeVisible();
      await page.keyboard.type(BLOCKED);
      await use(button(page, "Import page"));
      await use(control(page, "Try again: kitchen.example"));
      await expect
        .poll(() => links(page))
        .toMatchObject([{ stage: "failed", retries_left: 2 }, {}]);
      await use(control(page, "Paste the text: kitchen.example"));
      await expect(page.getByLabel("Text of the recipe")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(panel(page)).toHaveCount(0);
      await use(control(page, "Dismiss: kitchen.example"));
      await expect(card(page, /could not be imported$/)).toHaveCount(0);
      await use(button(page, /^Can make now/));
      await use(button(page, /^All/));
      await openMore(page, use);
      await use(button(page, "Paste or upload a recipe"));
      await expect(panel(page)).toBeVisible();
      await page.keyboard.press("Escape");
      await openCard(recipe(page, "Coconut dal"));
      await expect(page).toHaveURL(/\/recipes\/.+/);
    });
  });
