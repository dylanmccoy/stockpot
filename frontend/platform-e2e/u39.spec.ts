import { expect, type Locator, type Page, type Route } from "@playwright/test";
import { focusShows, twoDevices } from "./cooking";
import { curry, makeRecipe, type Made } from "./curry";
import { call } from "./dinners";
import { onEachDevice, register, signOut, test } from "./fixtures";
import { recipeLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

// Steps that follow each tap, over a line that is slow, hangs or breaks. The cook starts at step 3 of 8.

const NOT_SAVED =
  "No answer yet, so this step may not be saved. Tap it again, or go on.";
const ELSEWHERE = "The place changed on another device";
const button = (within: Page | Locator, name: string | RegExp) =>
  within.getByRole("button", { name });
const panel = (page: Page) => page.getByRole("region", { name: "Now cooking" });
const steps = (page: Page) => page.getByRole("region", { name: "Steps" });
const missing = (page: Page) =>
  page.getByRole("region", { name: "What is missing" });
const goTo = (page: Page, step: number) =>
  button(steps(page), `Go to step ${step}`);
const row = (page: Page, step: number) =>
  goTo(page, step).locator("xpath=ancestor::li");
const isAt = async (page: Page, step: number) => {
  await expect(row(page, step)).toHaveAttribute("aria-current", "step");
  await expect(steps(page).locator("[aria-current]")).toHaveCount(1);
  await expect(panel(page)).toContainText(`Step ${step} of 8`);
};

type Cook = {
  id: string;
  version: number;
  timers: unknown[];
  parts: Array<{
    scope_id: string;
    current_step: { step_number: number } | null;
  }>;
};
const cooks = async (page: Page) =>
  (await call<{ cook_sessions: Cook[] }>(page, "GET", "/cook-sessions"))
    .cook_sessions;
const saved = (page: Page, step: number) =>
  expect
    .poll(
      async () => (await cooks(page))[0].parts[0].current_step?.step_number,
      // A tap can wait ten seconds for the one before it.
      { timeout: 15_000 },
    )
    .toBe(step);
/** Moves the cook as another device would. */
async function elsewhere(page: Page, made: Made, step: number) {
  const [{ id, version, parts }] = await cooks(page);
  const at = {
    scope_id: parts[0].scope_id,
    step_id: made.document.steps[step - 1].id,
  };
  await call(page, "POST", `/cook-sessions/${id}/move`, { version, step: at });
}
async function start(page: Page, made: Made, step = 3) {
  const { id } = await call<{ id: string }>(page, "POST", "/cook-sessions", {
    recipe_id: made.id,
    scale: "1",
  });
  if (step > 1) await elsewhere(page, made, step);
  return id;
}
const open = async (page: Page, { id }: { id: string }) => {
  await page.goto("/recipes/" + id);
  await recipeLoaded(page);
};
/** A curry on the stove, and its open page. */
async function kitchen(page: Page, step = 3) {
  await register(page, { chef: true });
  const made = await makeRecipe(page, curry());
  const id = await start(page, made, step);
  await open(page, made);
  await isAt(page, step);
  return { made, id };
}

/** Puts a hand on what this page sends about steps. */
async function lineOf(page: Page) {
  const line = {
    /** What becomes of the next requests. */
    does: "goes" as "goes" | "hangs" | "is slow",
    held: [] as Route[],
    sent: [] as Array<{ operation_id: string; step: { step_id: string } }>,
  };
  await page.route("**/api/cook-sessions/*/move", async (route) => {
    line.sent.push(
      route.request().postDataJSON() as (typeof line.sent)[number],
    );
    if (line.does === "hangs") return void line.held.push(route);
    if (line.does === "is slow")
      await new Promise((done) => setTimeout(done, 5000));
    // The page can be closed by now.
    await route.fallback().catch(() => undefined);
  });
  return line;
}

/** How long a tap takes to show in the list and in the card, in milliseconds. */
async function timeOf(page: Page, step: number, press: () => Promise<void>) {
  await page.evaluate((step) => {
    const shows = () =>
      document
        .querySelector(`[aria-label="Go to step ${step}"]`)
        ?.closest("li")
        ?.getAttribute("aria-current") === "step" &&
      !!document
        .querySelector('[aria-label="Now cooking"]')
        ?.textContent?.includes(`Step ${step} of 8`);
    const at = window as unknown as { took: Promise<number> };
    at.took = new Promise((done) =>
      window.addEventListener(
        "click",
        () => {
          const from = performance.now();
          const look = () =>
            shows()
              ? done(performance.now() - from)
              : requestAnimationFrame(look);
          look();
        },
        { capture: true, once: true },
      ),
    );
  }, step);
  await press();
  return page.evaluate(
    () => (window as unknown as { took: Promise<number> }).took,
  );
}

/**
 * The quickest of three taps, the last of them on step 4. A busy machine can only add to what the page
 * needs, about one frame.
 */
async function quickest(page: Page, press: (step: Locator) => Promise<void>) {
  const took: number[] = [];
  for (const step of [6, 5, 4])
    took.push(await timeOf(page, step, () => press(goTo(page, step))));
  return Math.min(...took);
}

const iPhone = { hasTouch: true, isMobile: true };
const PHONES = {
  390: { width: 390, height: 844 },
  402: { width: 402, height: 874 },
};

for (const [width, viewport] of Object.entries(PHONES))
  test.describe(`by touch at ${width} px`, () => {
    test.use({ viewport, ...iPhone });

    test("a slow answer", async ({ page }) => {
      await kitchen(page);
      const line = await lineOf(page);
      line.does = "is slow";
      const took = await quickest(page, (step) => step.tap());
      expect(took).toBeLessThan(100);
      await isAt(page, 4);
      await expect(steps(page).getByText("✓ Done")).toHaveCount(3);
      const [cook] = await cooks(page);
      expect(cook.parts[0].current_step?.step_number).toBe(3);
      await expectNoSideways(page);
      await expectTouchable(page);
      await saved(page, 4);
      await isAt(page, 4);
    });

    test("the words stand where the step was tapped", async ({ page }) => {
      const { made } = await kitchen(page);
      const line = await lineOf(page);
      line.does = "hangs";
      await goTo(page, 8).tap();
      await isAt(page, 8);
      const top = () =>
        goTo(page, 8).evaluate((node) => node.getBoundingClientRect().top);
      const before = await top();
      const words = row(page, 8).getByText(NOT_SAVED);
      await expect(words).toBeVisible({ timeout: 15_000 });
      await expect(words).toBeInViewport({ ratio: 1 });
      // Neither the bar nor the menu lies over it.
      const covered = (text: string) =>
        row(page, 8)
          .getByText(text)
          .evaluate((node) => {
            const { left, top, bottom } = node.getBoundingClientRect();
            return [top + 2, bottom - 2].some(
              (y) =>
                !node
                  .closest("li")!
                  .contains(document.elementFromPoint(left + 4, y)),
            );
          });
      await expect.poll(() => covered(NOT_SAVED)).toBe(false);
      expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
      await expect(page.getByText(NOT_SAVED)).toHaveCount(1);
      await expect(goTo(page, 8)).toHaveCount(1);
      await expectReadable(page);
      // Someone else has moved meanwhile, so the server refuses this one.
      await elsewhere(page, made, 5);
      await isAt(page, 5);
      await expect(row(page, 8).getByText(ELSEWHERE)).toBeInViewport({
        ratio: 1,
      });
      await expect.poll(() => covered(ELSEWHERE)).toBe(false);
      await expect(page.getByText(ELSEWHERE)).toHaveCount(1);
      expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
    });
  });

test("a request that hangs", async ({ page }) => {
  await kitchen(page);
  const line = await lineOf(page);
  line.does = "hangs";
  await goTo(page, 4).click();
  await isAt(page, 4);
  await goTo(page, 6).click();
  await isAt(page, 6);
  line.does = "goes";
  expect(line.sent).toHaveLength(1);
  await saved(page, 6);
  await isAt(page, 6);
  // The old one gets through after all, and is refused.
  await line.held[0].fallback();
  await expect.poll(() => line.sent.length).toBe(2);
  await isAt(page, 6);
  await expect(page.getByText(ELSEWHERE)).toHaveCount(0);

  line.does = "hangs";
  await goTo(page, 7).click();
  await expect(row(page, 7).getByText(NOT_SAVED)).toBeVisible({
    timeout: 15_000,
  });
  line.does = "goes";
  await goTo(page, 7).click();
  await saved(page, 7);
  await expect(page.getByText(NOT_SAVED)).toHaveCount(0);
  const [first, second] = line.sent.slice(-2);
  expect(second).toEqual(first);
  await isAt(page, 7);
});

test("three quick taps, on two devices", async ({ browser, page }) => {
  const other = await twoDevices(browser, page);
  const made = await makeRecipe(page, curry());
  await start(page, made, 1);
  await open(page, made);
  await open(other, made);
  await isAt(other, 1);
  const quick = await page.evaluate(() => {
    const from = performance.now();
    for (const step of [2, 3, 6])
      document
        .querySelector<HTMLElement>(`[aria-label="Go to step ${step}"]`)!
        .click();
    return performance.now() - from;
  });
  expect(quick).toBeLessThan(1000);
  await isAt(page, 6);
  await isAt(other, 6);
  await saved(page, 6);
  await isAt(page, 6);
  await expect(page.getByText(ELSEWHERE)).toHaveCount(0);
});

test("someone else moves the cook", async ({ browser, page }) => {
  const other = await twoDevices(browser, page);
  const made = await makeRecipe(page, curry());
  await start(page, made);
  await open(page, made);
  await open(other, made);
  const line = await lineOf(page);
  line.does = "hangs";
  await goTo(page, 4).click();
  await isAt(page, 4);
  await goTo(page, 6).click();
  await goTo(other, 5).click();
  await isAt(other, 5);
  await isAt(page, 5);
  await expect(row(page, 6).getByText(ELSEWHERE)).toBeVisible();
  await line.held[0].fallback();
  await saved(page, 5);
  await isAt(page, 5);
  // The next tap was made on what the page shows now.
  line.does = "goes";
  await goTo(page, 7).click();
  await isAt(other, 7);
  await isAt(page, 7);
  await expect(page.getByText(ELSEWHERE)).toHaveCount(0);
});

test("a reload while a tap waits", async ({ page }) => {
  await kitchen(page);
  // A request that a route holds can still go out as the page is left, so this one never does.
  await page.evaluate(() => {
    const { fetch } = window;
    window.fetch = (to, init) =>
      String(to).endsWith("/move")
        ? new Promise(() => undefined)
        : fetch(to, init);
  });
  await goTo(page, 4).click();
  await goTo(page, 6).click();
  await isAt(page, 6);
  await page.reload();
  await recipeLoaded(page);
  await isAt(page, 3);
  await expect(
    page.getByText(/may not have arrived. Press the step again/),
  ).toBeVisible();
  await goTo(page, 6).click();
  await isAt(page, 6);
  await saved(page, 6);
  await expect(page.getByText(/may not have arrived/)).toHaveCount(0);
  await signOut(page);
});

test("by keyboard", async ({ page }) => {
  await kitchen(page);
  const line = await lineOf(page);
  line.does = "hangs";
  const six = goTo(page, 6);
  await six.focus();
  await page.keyboard.press("Enter");
  await isAt(page, 6);
  await expect(six).toBeFocused();
  await expect(row(page, 6).getByText(NOT_SAVED)).toBeVisible({
    timeout: 15_000,
  });
  await expect(six).toBeFocused();
  expect(await focusShows(page)).toBeTruthy();
  line.does = "goes";
  await page.keyboard.press("Enter");
  await saved(page, 6);
  await expect(six).toBeFocused();
  // On from the last step, Tab comes to what is missing.
  await goTo(page, 8).focus();
  const add = button(missing(page), "Add to Shopping");
  await expect(async () => {
    await page.keyboard.press("Tab");
    await expect(add).toBeFocused({ timeout: 100 });
  }).toPass();
  expect(await focusShows(page)).toBeTruthy();
  await page.keyboard.press("Enter");
  await expect(missing(page)).toContainText("On the shopping list");
});

test("kitchen view", async ({ page }) => {
  await kitchen(page);
  await button(panel(page), "Kitchen view").click();
  await expect(button(page, "Exit kitchen view")).toBeVisible();
  const line = await lineOf(page);
  line.does = "hangs";
  const took = await quickest(page, (step) => step.click());
  expect(took).toBeLessThan(100);
  await goTo(page, 6).click();
  await isAt(page, 6);
  await expect(missing(page)).toHaveCount(0);
  await expect(row(page, 6).getByText(NOT_SAVED)).toBeVisible({
    timeout: 15_000,
  });
  line.does = "goes";
  await goTo(page, 7).click();
  await saved(page, 7);
  await isAt(page, 7);
  await page.unroute("**/api/cook-sessions/*/move");
  await page.route("**/api/cook-sessions/*/move", (route) =>
    route.fulfill({
      status: 422,
      json: { detail: { code: "invalid_request", message: "Not this one" } },
    }),
  );
  await goTo(page, 8).click();
  await isAt(page, 7);
  await expect(row(page, 8).getByText("Not this one.")).toBeVisible();
});

/** Where each stands on the page, from its top. */
const tops = (all: Locator[]) =>
  Promise.all(
    all.map((each) =>
      each.evaluate(
        (node) => node.getBoundingClientRect().top + window.scrollY,
      ),
    ),
  );
const inOrder = async (all: Locator[]) => {
  const found = await tops(all);
  expect(found).toEqual([...found].sort((a, b) => a - b));
};

onEachDevice(() => {
  test("what is missing stands below the steps", async ({ page }) => {
    await register(page, { chef: true });
    const made = await makeRecipe(page, curry());
    await open(page, made);
    const ingredients = page.getByRole("region", { name: "Ingredients" });
    await inOrder([missing(page), ingredients]);
    await start(page, made);
    await expect(panel(page)).toBeVisible();
    await expect(missing(page)).toHaveCount(1);
    await inOrder([panel(page), ingredients, missing(page)]);
    await inOrder([panel(page), steps(page), goTo(page, 8), missing(page)]);
    // Between the card and the steps nothing says anything about shopping.
    const between = await page.locator("article").evaluate((article) => {
      const text = (article as HTMLElement).innerText;
      return text.slice(0, text.indexOf("Garnish with cilantro and serve"));
    });
    expect(between).not.toMatch(/add to shopping|\bmissing\b.*\d/i);
    await page.getByRole("tab", { name: "Diagram" }).tap();
    const diagram = page.getByRole("tabpanel");
    await expect(diagram).toBeVisible();
    const [box, strip] = [
      (await diagram.boundingBox())!,
      (await missing(page).boundingBox())!,
    ];
    expect(strip.y).toBeGreaterThanOrEqual(box.y + box.height);
    await page.getByRole("tab", { name: "Recipe" }).tap();
    await button(missing(page), "Add to Shopping").tap();
    await expect(missing(page)).toContainText("On the shopping list");
    await expectNoSideways(page);
  });

  test("what is missing keeps its state and focus", async ({ page }) => {
    await register(page, { chef: true });
    const made = await makeRecipe(page, curry());
    await open(page, made);
    const add = button(missing(page), "Add to Shopping");
    await add.focus();
    const scroll = () => page.evaluate(() => window.scrollY);
    const before = await scroll();
    const id = await start(page, made);
    await expect(panel(page)).toBeVisible();
    await expect(add).toBeFocused();
    expect(await scroll()).toBe(before);
    // The request that was on its way is answered at the new place too.
    const held: Route[] = [];
    await page.route("**/api/shopping-list/recipes", (route) =>
      route.request().method() === "POST"
        ? void held.push(route)
        : route.fallback(),
    );
    await add.tap();
    await expect(missing(page)).toContainText("Adding…");
    const [{ version }] = await cooks(page);
    await call(page, "POST", `/cook-sessions/${id}/abandon`, { version });
    await expect(panel(page)).toHaveCount(0);
    await inOrder([missing(page), steps(page)]);
    await expect(missing(page)).toContainText("Adding…");
    await held[0].fallback();
    await expect(missing(page)).toContainText("On the shopping list");
    // What was added is known at the other place too, both ways.
    const next = await start(page, made);
    await expect(panel(page)).toBeVisible();
    await inOrder([steps(page), missing(page)]);
    await expect(missing(page)).toContainText("On the shopping list");
    const [again] = await cooks(page);
    await call(page, "POST", `/cook-sessions/${next}/abandon`, {
      version: again.version,
    });
    await expect(panel(page)).toHaveCount(0);
    await expect(missing(page)).toContainText("On the shopping list");
  });

  test("the tapped step stays in place", async ({ page }) => {
    const { made } = await kitchen(page, 1);
    const line = await lineOf(page);
    const top = (step: number) =>
      goTo(page, step).evaluate((node) => node.getBoundingClientRect().top);
    /** Longer and shorter words in the card, from the top of the page and from further down. */
    for (const step of [5, 2, 8, 1]) {
      await goTo(page, step).scrollIntoViewIfNeeded();
      const before = await top(step);
      await goTo(page, step).tap();
      await isAt(page, step);
      expect(Math.abs((await top(step)) - before)).toBeLessThanOrEqual(1);
      await saved(page, step);
      await isAt(page, step);
      expect(Math.abs((await top(step)) - before)).toBeLessThanOrEqual(1);
    }
    line.does = "hangs";
    const before = await (async () => {
      await goTo(page, 5).scrollIntoViewIfNeeded();
      return top(5);
    })();
    await goTo(page, 5).tap();
    await isAt(page, 5);
    await elsewhere(page, made, 3);
    await isAt(page, 3);
    expect(Math.abs((await top(5)) - before)).toBeLessThanOrEqual(1);
  });

  test("a cook that starts and ends under the finger", async ({ page }) => {
    await register(page, { chef: true });
    const made = await makeRecipe(page, curry());
    await open(page, made);
    const eight = button(steps(page), /^Start a timer of .*8 minutes$/);
    const top = (of: Locator) =>
      of.evaluate((node) => node.getBoundingClientRect().top);
    await eight.scrollIntoViewIfNeeded();
    let before = await top(eight);
    await eight.tap();
    await isAt(page, 4);
    // The button itself gives way a little under the finger, and comes back.
    await expect
      .poll(async () => Math.abs((await top(eight)) - before))
      .toBeLessThanOrEqual(1);
    // Someone ends it while a finger is on a step. That step stays under it until it lets go.
    const last = goTo(page, 5);
    await last.scrollIntoViewIfNeeded();
    const box = (await last.boundingBox())!;
    before = await top(last);
    const words = steps(page).getByRole("listitem").nth(4);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    const [{ id, version }] = await cooks(page);
    await call(page, "POST", `/cook-sessions/${id}/abandon`, { version });
    // Longer than a read of the cooks takes, and shorter than a long press. Time is what is tested.
    // eslint-disable-next-line no-restricted-syntax
    await page.waitForTimeout(400);
    expect(Math.abs((await top(last)) - before)).toBeLessThanOrEqual(1);
    const text = await top(words);
    await page.mouse.up();
    await expect(panel(page)).toHaveCount(0);
    expect(Math.abs((await top(words)) - text)).toBeLessThanOrEqual(1);
  });
});
