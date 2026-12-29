import { mkdirSync } from "node:fs";
import { expect, type Locator, type Page, type Route } from "@playwright/test";
import { curry, makeRecipe } from "./curry";
import { butter, button, call, line, seed } from "./dinners";
import {
  devMode,
  openLibrary,
  place,
  register,
  SCREENS,
  tap,
  test,
} from "./fixtures";
import { imported, recipePage, saveImport } from "./imports";
import { expectFocusShown, pressEnter } from "./keyboard";
import { fromMenu, recipeLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import {
  change,
  counted,
  historyLine,
  openFood,
  openPart,
  dinner,
} from "./pantry";
import {
  details,
  inStock,
  listed,
  openShopping,
  said,
  tick,
  typed,
} from "./shopping";

// Small faults that nobody else owns (U19). Each test is one of them.

const bar = (page: Page) => page.getByRole("region", { name: "Cooking now" });
const menu = (page: Page) => page.getByRole("navigation", { name: "Pages" });
const cutOff = (page: Page) =>
  page.getByRole("status").filter({ hasText: "Connection interrupted" });
const cards = (page: Page) =>
  page.getByRole("list", { name: "Recipes", exact: true }).getByRole("link");
const box = async (part: Locator) => (await part.boundingBox())!;
const topOf = async (part: Locator) => Math.round((await box(part)).y);
/** Goes to another address inside the app, also without a connection. */
const go = (page: Page, path: string) =>
  page.evaluate((path) => {
    history.pushState(null, "", path);
    dispatchEvent(new PopStateEvent("popstate"));
  }, path);
const shot = async (page: Page, name: string) => {
  const folder = "shots/u19/" + (process.env.U19_SHOTS ?? "after");
  mkdirSync(folder, { recursive: true });
  await page.screenshot({
    path: `${folder}/${name}.png`,
    animations: "disabled",
  });
};
const large = (page: Page) =>
  page.evaluate(() =>
    document.documentElement.style.setProperty("font-size", "200%"),
  );

type Cook = {
  id: string;
  timers: unknown[];
  parts: Array<{ scope_id: string }>;
};
const cooks = async (page: Page) =>
  (await call<{ cook_sessions: Cook[] }>(page, "GET", "/cook-sessions"))
    .cook_sessions;
/** Starts a cook at step 4 with timers of these lengths, as another device would. */
async function start(
  page: Page,
  title: string,
  timers: Array<[string, number]>,
) {
  const made = await makeRecipe(page, curry({ title }));
  const { id } = await call(page, "POST", "/cook-sessions", {
    recipe_id: made.id,
    scale: "1",
  });
  const [{ scope_id }] = (await cooks(page)).find(
    (each) => each.id === id,
  )!.parts;
  const step = { scope_id, step_id: made.document.steps[3].id };
  await call(page, "POST", `/cook-sessions/${id}/move`, { version: 1, step });
  const time = ([label, duration_seconds]: [string, number]) =>
    call(page, "POST", `/cook-sessions/${id}/timers`, {
      ...{ version: 1, label, duration_seconds, step },
    });
  for (const each of timers) await time(each);
  return { ...made, time };
}

/** Holds each request there without an answer until `release`, which lets the later ones through too. */
async function hold(page: Page, path: string, method: string) {
  const held: Route[] = [];
  let holding = true;
  await page.route(path, (route) => {
    if (!holding || route.request().method() !== method)
      return route.fallback();
    held.push(route);
  });
  return {
    held,
    release: async () => {
      holding = false;
      // The page may have given one up.
      for (const route of held) await route.fallback().catch(() => undefined);
    },
  };
}

test("the list of cooks hangs", async ({ page }) => {
  await page.clock.install();
  await register(page, { chef: true });
  const { time } = await start(page, "Curry", [["Rice", 600]]);
  await openLibrary(page);
  await expect(bar(page)).toContainText(/Rice (10:00|9:\d\d)/);
  const { held, release } = await hold(page, "**/api/cook-sessions", "GET");
  await expect.poll(() => held.length).toBe(1);
  await time(["Beans", 600]);
  await page.clock.fastForward(10_000);
  await expect(bar(page)).toContainText(
    "No answer, so this may be out of date. Timers go on.",
  );
  await expect(bar(page)).toContainText(/Rice 9:\d\d/);
  await expect(bar(page)).not.toContainText("Beans");
  // It asks again by itself.
  await expect.poll(() => held.length).toBeGreaterThan(1);
  await release();
  await expect(bar(page)).toContainText("Beans");
  await expect(bar(page)).not.toContainText("out of date");
});

test("a slow start makes one timer", async ({ page }) => {
  await page.clock.install();
  await register(page, { chef: true });
  const made = await start(page, "Curry", [["Rice", 600]]);
  await page.goto("/recipes/" + made.id);
  await recipeLoaded(page);
  const reads = await hold(page, "**/api/cook-sessions", "GET");
  const writes = await hold(page, "**/api/cook-sessions/*/timers", "POST");
  await button(page, /^Start a timer of .*8 minutes$/)
    .first()
    .click();
  await expect.poll(() => writes.held.length).toBe(1);
  await expect.poll(() => reads.held.length).toBeGreaterThan(0);
  await page.clock.fastForward(15_000);
  await expect(bar(page)).toContainText("may be out of date");
  await writes.release();
  await reads.release();
  await expect(bar(page)).toContainText("Cook onion");
  await expect(bar(page)).not.toContainText("out of date");
  expect(writes.held).toHaveLength(1);
  expect((await cooks(page))[0].timers).toHaveLength(2);
});

test.describe("on a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });

  test("two messages above a full bar", async ({ page }) => {
    await register(page, { chef: true });
    for (const title of ["Rice", "Beans", "Weeknight chicken curry"])
      await start(page, title, [
        ["Step 6 · 10 minutes", 600],
        ["Cook onion", 480],
      ]);
    await typed(page, "3 lemons", "2 limes", "1 mango");
    await openShopping(page, tap);
    const timers = bar(page).getByRole("listitem").getByRole("listitem");
    await expect(timers).toHaveCount(6);
    await tap(tick(page, "3 lemons"));
    await tap(inStock(page));
    const first = said(page, "Bought 1 thing");
    await expect(first).toBeVisible();
    await tap(tick(page, "2 limes"));
    await tap(tick(page, "1 mango"));
    await tap(inStock(page));
    const second = said(page, "Bought 2 things");
    await expect(second).toBeVisible();
    await large(page);
    await shot(page, "messages-390-200");

    // They stay for as long as the pointer is on one.
    await second.hover();
    for (const timer of await timers.all()) {
      await timer.scrollIntoViewIfNeeded();
      await expect(timer.getByRole("button")).toBeInViewport({ ratio: 0.9 });
    }
    await expect(menu(page)).toBeInViewport({ ratio: 1 });
    // Each is read and closed above the bar, however much of the other is in view.
    for (const message of [first, second]) {
      const close = button(message, "Close message");
      for (const part of [message.getByText(/^Bought/), close]) {
        await part.scrollIntoViewIfNeeded();
        await expect(part).toBeInViewport({ ratio: 0.95 });
        await expect(async () => {
          const { y, height } = await box(part);
          expect(y).toBeGreaterThanOrEqual(0);
          expect(y + height).toBeLessThanOrEqual((await topOf(bar(page))) + 1);
        }).toPass();
      }
      await expectNoSideways(page);
      await tap(close);
      await expect(message).toHaveCount(0);
    }
  });

  test("a removal by touch", async ({ page }) => {
    await register(page, { chef: true });
    await typed(page, "3 lemons");
    await openShopping(page, tap);
    await tap(details(page, "3 lemons"));
    await tap(button(page, "Remove 3 lemons"));
    await tap(removal(page).getByRole("button", { name: "Remove" }));
    await expect(said(page, "Removed 3 lemons")).toBeVisible();
    await tap(button(said(page, "Removed 3 lemons"), "Close message"));
    await expect(page.getByText("Nothing to buy")).toBeVisible();
  });
});

for (const [device, viewport] of Object.entries(SCREENS))
  test(`a lost connection moves no card · ${device}`, async ({
    context,
    page,
  }) => {
    // A card under the pointer lifts, which is not what is measured.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize(viewport);
    await register(page, { chef: true });
    for (let n = 0; n < 12; n++)
      await seed(page, {
        title: "Soup " + String(n).padStart(2, "0"),
        ingredients: [],
        steps: [{ text: "Cook." }],
      });
    await start(page, "Curry", [["Rice", 600]]);
    await page.reload();
    await expect(cards(page)).toHaveCount(13);
    await expect(bar(page)).toContainText("Rice");
    const first = cards(page).first();
    const last = cards(page).last();

    const top = await topOf(first);
    await context.setOffline(true);
    await expect(cutOff(page)).toBeVisible();
    await shot(page, "no-connection-" + viewport.width);
    expect(await topOf(first)).toBe(top);
    await expectNoSideways(page);
    // What stays at the bottom covers nothing of itself, nor the end of the page.
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    const at = await box(cutOff(page));
    const { y, height } = await box(last);
    expect(y + height).toBeLessThanOrEqual(at.y + 1);
    expect(at.y + at.height).toBeLessThanOrEqual((await topOf(bar(page))) + 1);
    // Also not when it goes, at the end of the page.
    const end = await topOf(last);
    await context.setOffline(false);
    await expect(cutOff(page)).toHaveCount(0);
    expect(await topOf(last)).toBe(end);

    // Back to a list that shows at once.
    await page.evaluate(() => scrollTo(0, 0));
    await expect.poll(() => topOf(first)).toBe(top);
    await first.click();
    await recipeLoaded(page);
    await context.setOffline(true);
    await expect(cutOff(page)).toBeVisible();
    // The list of links is the last thing that the page asks for.
    const failed = page.waitForEvent("requestfailed", (request) =>
      request.url().endsWith("/imports/links"),
    );
    await page.goBack();
    await expect(cards(page)).toHaveCount(13);
    await expect.poll(() => topOf(first)).toBe(top);
    await failed;
    await expect(cutOff(page)).toBeVisible();
    // Long enough to draw what came of it. WebKit does not tell when it is idle.
    await page.evaluate(
      () =>
        new Promise((done) =>
          "requestIdleCallback" in window
            ? requestIdleCallback(done, { timeout: 1000 })
            : setTimeout(done, 1000),
        ),
    );
    expect(await topOf(first)).toBe(top);
  });

test("a message stands above a lost connection", async ({ context, page }) => {
  await page.setViewportSize(SCREENS.phone);
  await register(page, { chef: true });
  await typed(page, "3 lemons");
  await openShopping(page);
  await tick(page, "3 lemons").click();
  await inStock(page).click();
  const message = said(page, "Bought 1 thing");
  await expect(message).toBeVisible();
  // It stays for as long as the pointer is on it.
  await message.hover();
  await context.setOffline(true);
  await expect(cutOff(page)).toBeVisible();
  await expect(async () => {
    const { y, height } = await box(message);
    expect(y + height).toBeLessThanOrEqual((await topOf(cutOff(page))) + 1);
  }).toPass();
});

test("Retry connection by keyboard", async ({ context, page }) => {
  await register(page, { chef: true });
  await context.setOffline(true);
  const retry = button(cutOff(page), "Retry connection");
  await retry.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(retry).toBeFocused();
  await expectFocusShown(retry);
  await page.keyboard.press("Enter");
  await expect(retry).toBeVisible();
  await context.setOffline(false);
  await expect(cutOff(page)).toHaveCount(0);
});

const removal = (page: Page) =>
  page.getByRole("dialog", { name: /^Remove .*\?$/ });
const amount = (page: Page) => page.getByLabel("Amount", { exact: true });

test("a removal without an answer", async ({ page }) => {
  await register(page, { chef: true });
  await typed(page, "3 lemons", "2 eggs");
  await openShopping(page);
  await details(page, "3 lemons").click();
  await amount(page).fill("4");
  const keys: string[] = [];
  let lose = true;
  const arrived: Array<Promise<unknown>> = [];
  await page.route("**/api/shopping-list/items/*", async (route) => {
    const request = route.request();
    if (request.method() !== "DELETE") return route.fallback();
    keys.push(JSON.stringify(request.postDataJSON()));
    if (!lose) return route.fallback();
    const made = route.fetch();
    arrived.push(made);
    await made;
    await route.abort().catch(() => undefined);
  });
  await pressEnter(button(page, "Remove 3 lemons"));
  await pressEnter(removal(page).getByRole("button", { name: "Remove" }));
  await expect.poll(() => keys.length).toBeGreaterThan(0);
  await expect(details(page, "3 lemons")).toHaveCount(0);
  // Nothing is said before the server said it, and no edit is offered back.
  await expect(said(page, /^Removed/)).toHaveCount(0);
  await expect(page.getByText(/^Your change of/)).toHaveCount(0);
  await page.reload();
  await expect(tick(page, "2 eggs")).toBeVisible();
  await expect(details(page, "3 lemons")).toHaveCount(0);
  lose = false;
  await expect(said(page, "3 lemons")).toBeVisible();
  expect(new Set(keys).size).toBe(1);
  await expect(page.getByText(/^Your change of/)).toHaveCount(0);
  expect((await listed(page)).items).toHaveLength(1);
  // The browser stays until each one that was lost has arrived.
  await Promise.all(arrived);
});

test("a removal belongs to the list", async ({ page }) => {
  await register(page, { chef: true });
  const [lemons] = await typed(page, "3 lemons");
  await openShopping(page);
  await details(page, "3 lemons").click();
  await amount(page).fill("4");
  const { held, release } = await hold(
    page,
    "**/api/shopping-list/items/*",
    "DELETE",
  );
  await button(page, "Remove 3 lemons").click();
  await removal(page).getByRole("button", { name: "Remove" }).click();
  await expect.poll(() => held.length).toBe(1);
  await expect(details(page, "3 lemons")).toHaveCount(0);
  // Someone else was first with a change, so it stays, and so does the edit.
  await call(page, "PATCH", "/shopping-list/items/" + lemons.id, {
    version: lemons.version,
    amount: "12",
  });
  await release();
  await expect(
    said(page, "was not removed, because someone changed it since"),
  ).toBeVisible();
  await details(page, "12 lemons").click();
  await expect(
    page.getByRole("group", { name: "Someone else changed this" }),
  ).toContainText("Yours: 4 lemons");
  expect((await listed(page)).items).toHaveLength(1);
});

const WORDS = "1350 g for the recipe's “225 g potatoes”";
test("potatoes at scale 6", async ({ page }) => {
  await register(page, { chef: true });
  const pie = await seed(page, {
    title: "Pie",
    ingredients: [line("p", "225 g potatoes", "225", ["potatoes", null])],
    steps: [{ text: "Cook." }],
  });
  const add = (scale: string) =>
    call(page, "POST", "/shopping-list/recipes", {
      recipes: [{ recipe_id: pie.id, scale }],
    });
  await add("6");
  await openShopping(page);
  await expect(page.getByText(/225 g potatoes/)).toBeVisible();
  await shot(page, "potatoes-1280");
  await expect(tick(page, WORDS)).toBeVisible();
  await details(page, WORDS).click();
  await expect(page.getByRole("dialog", { name: WORDS })).toBeVisible();
  await page.keyboard.press("Escape");
  await tick(page, WORDS).click();
  await inStock(page).click();
  await expect(page.getByText("Nothing to buy")).toBeVisible();
  await page.locator("summary").filter({ hasText: "Bought lately" }).click();
  await expect(page.getByText(WORDS)).toBeVisible();
  await add("1");
  await expect(tick(page, "225 g potatoes")).toBeVisible();
  // Only the words shown changed.
  expect((await listed(page)).items[0]).toMatchObject({
    name: "225 g potatoes",
  });
});

test("what leaves stock moves nothing under a finger", async ({ page }) => {
  await page.setViewportSize(SCREENS.phone);
  await register(page, { chef: true });
  await counted(page, "food:butter", "500");
  const toast = await seed(page, {
    title: "Toast",
    ingredients: [butter("100")],
    steps: [{ text: "Cook." }],
  });
  const { id } = await call(page, "POST", "/cook-sessions", {
    recipe_id: toast.id,
    scale: "1",
  });
  const { held, release } = await hold(page, "**/cook-reviews", "POST");
  await page.goto(`/cooking/${id}/finish`);
  await expect.poll(() => held.length).toBe(1);
  await page.locator("summary").filter({ hasText: "leaves stock" }).click();
  const lower = page.getByRole("checkbox", {
    name: "Lower stock by what was used",
  });
  // The finger is on its way when the answer comes.
  const { x, y, width, height } = await box(lower);
  await release();
  await expect(page.getByText("Did anything run out?")).toBeVisible();
  expect(await topOf(lower)).toBe(Math.round(y));
  await page.mouse.click(x + width / 2, y + height / 2);
  await expect(lower).not.toBeChecked();
});

test("a count taken back is not none", async ({ page }) => {
  await register(page, { chef: true });
  await counted(page, "food:butter", "500");
  await dinner(page, "Toast", 0, ["food:butter", "butter", "100", "g"]);
  await openFood(page, "Butter");
  await openPart(page, "History");
  const undo = historyLine(page, /^Counted 500 g/);
  await undo.getByRole("button", { name: /^Undo/ }).click();
  await expect(historyLine(page, "Undone 500 g → Needs a count")).toBeVisible();
  await expect(page.getByRole("form", { name: "Count Butter" })).toContainText(
    "Needs a count",
  );
  await page.getByRole("searchbox").fill("");
  const soon = page.getByRole("list", { name: "Buy soon" });
  await expect(soon).toHaveCount(0);

  const toast = page.getByRole("listitem").filter({ hasText: "Toast" });
  await openLibrary(page);
  await expect(toast).toContainText("Not sure about 1 food");
  await page.goto("/foods/food:butter");
  await expect(page.getByText("Needs a count", { exact: true })).toBeVisible();
  await expect(page.getByText(/\b0 g/)).toHaveCount(0);

  // Somebody who counts none says so.
  await change(page, "food:butter", { action: "recalibrate", amount: "0" });
  await place(page, "Stock").click();
  await expect(soon.getByRole("listitem")).toContainText("None left");
  await openLibrary(page);
  await expect(toast).toContainText("Missing butter");
});

test("Foods asks about an amount", async ({ page }) => {
  await register(page, { chef: true });
  const food = "food:yellow-onion";
  const soup = await seed(page, {
    title: "Soup",
    ingredients: [{ text: "1 cooking onion" }],
    steps: [{ text: "Cook." }],
  });
  type Line = {
    unresolved: boolean;
    interpretation: null | {
      unresolved: string[];
      requirements: Array<{
        choices: Array<{ food_id: string | null; amount: { value: unknown } }>;
      }>;
    };
  };
  const now = () =>
    call<{ revision_id: string; document: { ingredients: Line[] } }>(
      page,
      "GET",
      "/recipes/" + soup.id,
    );
  await page.goto("/foods");
  await pressEnter(button(page, "cooking onion"));
  const sheet = page.getByRole("dialog", { name: /^Choose a food for/ });
  await sheet.getByLabel(/^Search foods/).fill("Yellow onion");
  await pressEnter(sheet.getByRole("button", { name: /^Find foods/ }));
  const pick = button(page, /^Select Yellow onion/);
  await pressEnter(pick);
  const asked = sheet.getByText(
    "“1 cooking” is not an amount Stockpot can read.",
  );
  await expect(asked).toBeVisible();
  await expect(button(page, "Save Yellow onion")).toBeFocused();
  await expectFocusShown(button(page, "Save Yellow onion"));
  await shot(page, "foods-asks-1280");
  // Going back changes no recipe.
  await pressEnter(button(page, "Choose another food"));
  expect((await now()).revision_id).toBe(soup.revision_id);
  await sheet.getByLabel(/^Search foods/).fill("Yellow onion");
  await pressEnter(sheet.getByRole("button", { name: /^Find foods/ }));
  await pressEnter(pick);
  await expect(asked).toBeVisible();
  await pressEnter(button(page, "Save Yellow onion"));
  await expect(sheet).toHaveCount(0);
  const [{ interpretation }] = (await now()).document.ingredients;
  expect(interpretation).toMatchObject({
    unresolved: ["1 cooking"],
    requirements: [{ choices: [{ food_id: food, amount: { value: null } }] }],
  });
});

const tool = (page: Page, name: string) =>
  page.getByRole("group", { name, exact: true });
const revisionOf = async (page: Page, id: string) =>
  (await call<{ revision_id: string }>(page, "GET", "/recipes/" + id))
    .revision_id;
/** Opens a tool of the recipe from its menu and closes it again, by keyboard. */
async function openAndClose(page: Page, name: string) {
  await fromMenu(page, name, pressEnter);
  await expect(tool(page, name)).toBeFocused();
  await expect(tool(page, name)).toBeInViewport();
  await expectNoSideways(page);
  await pressEnter(tool(page, name).getByRole("button", { name: "Close" }));
  await expect(tool(page, name)).toBeHidden();
  await expectFocusShown(button(page, "More actions"));
}

test("dev tools open from the menu", async ({ page }) => {
  await page.setViewportSize(SCREENS.phone);
  await register(page, { chef: true });
  const { id } = await seed(page, {
    title: "Toast",
    ingredients: [{ text: "100 g bread" }],
    steps: [{ text: "Toast the bread." }],
  });
  const before = await revisionOf(page, id);
  await devMode(page);
  await page.goto("/recipes/" + id);
  await recipeLoaded(page);
  const TOOLS = ["Print", "Units and measurements", "Change what I use"];
  for (const name of TOOLS) await expect(tool(page, name)).toHaveCount(0);
  for (const old of [/^Revision \d/, /History and lifecycle/, /Edit recipe/])
    await expect(page.getByText(old)).toHaveCount(0);
  // The last things on the page belong to the recipe itself.
  await expect(button(page, "Library")).toHaveCount(0);
  await expect(button(page, "Kitchen view")).toHaveCount(0);
  await shot(page, "dev-recipe-390");
  for (const name of TOOLS) await openAndClose(page, name);
  expect(await revisionOf(page, id)).toBe(before);
  // The browser's own print command needs none of them.
  await page.reload();
  await recipeLoaded(page);
  await expect(tool(page, "Print")).toHaveCount(0);
  await page.evaluate(() => dispatchEvent(new Event("beforeprint")));
  await page.emulateMedia({ media: "print" });
  const sheet = page.locator("[data-print-sheet]");
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText("100 g bread");
  await expect(sheet).toContainText("Toast the bread.");
});

test("dev tools of an import and of a diagram change no revision", async ({
  page,
}) => {
  await page.setViewportSize(SCREENS.phone);
  await register(page, { chef: true });
  const made = await makeRecipe(page, curry({ title: "Curry" }));
  const item = await imported(
    page,
    recipePage({
      title: "Toast",
      ingredients: ["100 g bread"],
      steps: ["Toast the bread."],
    }),
  );
  await page.goto("/imports/" + item.id);
  await saveImport(page);
  const toast = page.url().split("/").pop()!;
  const both = () =>
    Promise.all([made.id, toast].map((id) => revisionOf(page, id)));
  const before = await both();
  await openLibrary(page);
  await devMode(page);
  for (const [id, names] of [
    [made.id, ["How this recipe opens"]],
    [toast, ["Check the web page again", "Where it came from"]],
  ] as const) {
    await page.goto("/recipes/" + id);
    await recipeLoaded(page);
    for (const name of names) {
      await expect(tool(page, name)).toHaveCount(0);
      await openAndClose(page, name);
    }
  }
  expect(await both()).toEqual(before);
});

test("each page without a connection", async ({ page }) => {
  test.slow();
  await register(page, { chef: true });
  const { id } = await start(page, "Curry", [["Rice", 600]]);
  const [{ id: cook }] = await cooks(page);
  const heading = (name: string | RegExp) =>
    page.getByRole("heading", { name, level: 1 });
  let lost = false;
  await page.route("**/api/**", (route) =>
    lost ? route.abort() : route.fallback(),
  );
  for (const [path, title] of [
    ["/recipes", "Recipes"],
    ["/recipes/" + id, "Curry"],
    ["/recipes/" + id + "/history", /history/i],
    ["/recipes/" + id + "/cooks", /cook/i],
    ["/cooking/" + cook, "Cooking Curry"],
    ["/cooking", "Cooking now"],
    ["/meals", "Dinner"],
    ["/shopping", "Shopping"],
    ["/stock", "Stock"],
    ["/foods", "Foods"],
    ["/foods/food:onion", /Onion/],
    ["/images", /image|picture|photo/i],
    ["/imports", "Imports"],
  ] as const)
    await test.step(path, async () => {
      lost = true;
      // Opened for the first time, so nothing of it is known yet.
      await page.goto("/settings").catch(() => undefined);
      await go(page, path);
      const again = button(page, "Try again");
      await expect(again.first()).toBeVisible();
      await expect(
        page.getByText("The server gave no answer.").first(),
      ).toBeVisible();
      await expect(page.getByText(/failed to fetch/i)).toHaveCount(0);
      lost = false;
      await expect(async () => {
        // A page of several parts has one for each.
        if (await again.count()) await again.first().click({ timeout: 500 });
        await expect(again).toHaveCount(0, { timeout: 500 });
      }).toPass();
      await expect(heading(title)).toBeVisible();
    });
});

test("at every width, in both themes", async ({ context, page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await register(page, { chef: true });
  await start(page, "Curry", [["Rice", 600]]);
  await typed(page, "3 lemons");
  await openLibrary(page);
  await context.setOffline(true);
  await expect(cutOff(page)).toBeVisible();
  await expect(bar(page)).toContainText("No connection, so this may be");
  for (const viewport of Object.values(SCREENS)) {
    await page.setViewportSize(viewport);
    await expectNoSideways(page);
  }
  await place(page, "Shopping").click();
  for (const viewport of Object.values(SCREENS)) {
    await page.setViewportSize(viewport);
    // At the end of the page they lie over nothing. Elsewhere axe cannot tell their color.
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await expectReadable(page);
    await expectTouchable(page);
    await expect
      .poll(() => page.evaluate(() => document.getAnimations().length))
      .toBe(0);
  }
  await large(page);
  for (const viewport of Object.values(SCREENS)) {
    await page.setViewportSize(viewport);
    await expectNoSideways(page);
    await expect(menu(page)).toBeInViewport({ ratio: 1 });
  }
});
