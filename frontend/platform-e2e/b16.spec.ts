import { expect, type Locator, type Page } from "@playwright/test";
import { EVERY_LINE, lists, scrollTo, type Shown } from "./cards";
import { butter, button, count, seed, tabTo } from "./dinners";
import {
  openLibrary,
  register,
  SCREENS,
  storedText,
  tap,
  test,
} from "./fixtures";
import { expectFocusShown } from "./keyboard";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

const shot = (page: Page, name: string) =>
  page.screenshot({ path: `shots/b16-${name}.png` });
const NOW = /^Can make now/;
const CHECKING = "Checking stock…";
const NOT_CHECKED = "Stock not checked";
const FAILED = "Your stock could not be checked.";
const list = (page: Page) =>
  page.getByRole("list", { name: "Recipes", exact: true });

/** A promise with the function that ends it. */
function gate() {
  let open = () => undefined as void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

/** Where everything on the page is, and what each card says of its food. */
const layout = (page: Page) =>
  page.evaluate(() => {
    const box = (node: Element) => {
      const { left, top, width, height } = node.getBoundingClientRect();
      return [left, top + window.scrollY, width, height].map(Math.round);
    };
    const lines = [...document.querySelectorAll<HTMLElement>("[data-food]")];
    return {
      boxes: [
        ...document.querySelectorAll(
          "main h1, main button, main li, main li h2, main li p:not([data-food])",
        ),
      ]
        // Not what a closed menu holds.
        .filter((node) => node.checkVisibility())
        .map(box),
      lines: lines.map((line) => {
        const words = document.createRange();
        words.selectNodeContents(line);
        const card = line.closest("li > [data-ui]")!;
        return {
          says: line.textContent,
          high: line.getBoundingClientRect().height,
          rows: new Set(
            [...words.getClientRects()].map(({ top }) => Math.round(top)),
          ).size,
          cut:
            words.getBoundingClientRect().right >
            card.getBoundingClientRect().right - 2,
        };
      }),
    };
  });

for (const [name, viewport, size] of [
  ["390", SCREENS.phone, 100],
  ["1280", SCREENS.desktop, 100],
  ["390-large", SCREENS.phone, 200],
  ["1280-large", SCREENS.desktop, 200],
] as const)
  test(`nothing moves when the stock is checked, and its words fit · ${name}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    // All cards are in view, so each has its real height.
    await page.setViewportSize({ width: viewport.width, height: 12_000 });
    await register(page, { chef: true });
    await page.addStyleTag({ content: `html { font-size: ${size}%; }` });
    // More than nine, so the number of a chip can have two digits.
    const recipes: Shown[] = [
      ...EVERY_LINE,
      ...Array.from({ length: 11 }, (_, i) => ({ title: "Ready " + i })),
    ];
    const checked = gate();
    await lists(page, recipes, undefined, checked.opened);
    await openLibrary(page);
    await expect(list(page).getByText(CHECKING)).toHaveCount(recipes.length);
    // Its empty number stands beside the words and not under them.
    const height = async (name: string) =>
      (await button(page, name).locator("span").first().boundingBox())!.height;
    expect(await height("Can make now")).toBe(await height("All 21"));
    const before = await layout(page);
    for (const line of before.lines)
      expect(line).toMatchObject({ says: CHECKING, rows: 1, cut: false });
    await expectNoSideways(page);
    await expectReadable(page);
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize(viewport);
    await list(page).evaluate((node) => node.scrollIntoView());
    await shot(page, "checking-" + name);
    await page.setViewportSize({ width: viewport.width, height: 12_000 });

    checked.open();
    await expect(button(page, "Can make now 13")).toBeVisible();
    await expect(list(page).getByText(CHECKING)).toHaveCount(0);
    const after = await layout(page);
    expect(after.boxes).toEqual(before.boxes);
    expect(after.lines.map(({ high }) => high)).toEqual(
      before.lines.map(({ high }) => high),
    );
  });

for (const [name, viewport, size] of [
  ["390", SCREENS.phone, 100],
  ["1280", SCREENS.desktop, 100],
  ["390-large", SCREENS.phone, 200],
  ["1280-large", SCREENS.desktop, 200],
] as const)
  test(`nobody knows the stock · ${name}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    // Every card is near the screen, so each is on the page.
    await page.setViewportSize({ width: viewport.width, height: 12_000 });
    await register(page, { chef: true });
    await page.addStyleTag({ content: `html { font-size: ${size}%; }` });
    await lists(page, EVERY_LINE);
    await page.route("**/api/recipe-summaries", (route) =>
      route.fulfill({ status: 503, json: { detail: "Busy" } }),
    );
    await openLibrary(page);
    await expect(page.getByText(FAILED).last()).toBeVisible();
    await expect(list(page).getByText(NOT_CHECKED)).toHaveCount(
      EVERY_LINE.length,
    );
    for (const line of (await layout(page)).lines)
      expect(line).toMatchObject({ rows: 1, cut: false });
    await page.setViewportSize(viewport);
    await expectNoSideways(page);
    await expectTouchable(page);
    await expectReadable(page);
    if (size > 100) await list(page).evaluate((node) => node.scrollIntoView());
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await shot(page, `failed-${name}-${colorScheme}`);
    }
  });

for (const [name, act, viewport] of [
  ["by keyboard", null, SCREENS.desktop],
  ["by touch at 390 px", tap, SCREENS.phone],
] as const)
  test.describe(name, () => {
    test.use({ viewport, hasTouch: !!act, isMobile: !!act });
    test("Can make now and Try again, before and after the answer", async ({
      page,
    }) => {
      const use = async (name: string | RegExp) => {
        if (act) return act(button(page, name));
        await tabTo(page, button(page, name));
        await expectFocusShown(button(page, name));
        await page.keyboard.press("Enter");
      };
      await register(page, { chef: true });
      const checked = gate();
      await lists(page, EVERY_LINE, undefined, checked.opened);
      let asked = 0;
      page.on("request", (request) => {
        if (request.url().endsWith("/recipe-cards")) asked++;
      });
      let busy = true;
      await page.route("**/api/recipe-summaries", (route) =>
        busy
          ? route.fulfill({ status: 503, json: { detail: "Busy" } })
          : route.fallback(),
      );
      await openLibrary(page, act ?? undefined);
      await expect(page.getByText(FAILED).last()).toBeVisible();
      // Whatever the page asked for on arrival has failed by now.
      await page.waitForLoadState("networkidle");
      asked = 0;
      busy = false;
      await use("Try again");
      await expect(page.getByText(FAILED)).toHaveCount(0);
      await expect(list(page).getByText(CHECKING)).toHaveCount(
        EVERY_LINE.length,
      );
      await use(NOW);
      await expect(
        page.getByText("Your stock is still being checked."),
      ).toBeVisible();
      await expect(list(page).getByRole("listitem")).toHaveCount(0);
      await expect(button(page, "Can make now")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      checked.open();
      await expect(list(page).getByRole("listitem")).toHaveCount(2);
      await expect(button(page, "Can make now 2")).toBeVisible();
      await use(/^All/);
      await expect(list(page).getByRole("listitem")).toHaveCount(
        EVERY_LINE.length,
      );
      // It asked for the second part only.
      expect(asked).toBe(0);
    });
  });

test("a reload shows what the server has now", async ({ page }) => {
  await register(page, { chef: true });
  const { id } = await seed(page, {
    title: "Toast",
    ingredients: [butter("100")],
    steps: [],
  });
  await openLibrary(page);
  const card = page.locator("#recipe-" + id);
  await expect(card).toContainText("Missing butter");
  await expect(button(page, "Can make now 0")).toBeVisible();
  await count(page, "food:butter", "500");
  expect(await storedText(page)).not.toMatch(/Toast|butter/i);
  await page.reload();
  await expect(card).toContainText("You have everything");
  await expect(button(page, "Can make now 1")).toBeVisible();
});

test("after Back a late refusal moves no card", async ({ page }) => {
  // A card under the pointer lifts, which is not what is measured.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(SCREENS.phone);
  await register(page, { chef: true });
  await lists(page, EVERY_LINE);
  await openLibrary(page);
  await expect(button(page, "Can make now 2")).toBeVisible();
  await button(page, "New recipe").click();
  await expect(list(page)).toHaveCount(0);
  const failed = gate();
  await page.route("**/api/recipe-summaries", async (route) => {
    await failed.opened;
    return route.fulfill({ status: 503, json: { detail: "Busy" } });
  });
  await page.goBack();
  const card = list(page).getByRole("link", { name: "A none" });
  await expect(card).toBeVisible();
  // Longer than Back itself holds the page.
  await page.evaluate(async () => {
    for (let i = 0; i < 10; i++) await new Promise(requestAnimationFrame);
  });
  const before = (await card.boundingBox())!.y;
  failed.open();
  await expect(page.getByText(FAILED).last()).toBeVisible();
  await expect
    .poll(async () => Math.abs((await card.boundingBox())!.y - before))
    .toBeLessThanOrEqual(1);
});

test.describe("2,500 recipes", () => {
  const title = (i: number) =>
    `Soup ${String(i).padStart(4, "0")}${i % 3 ? "" : " with a title that takes two lines or more"}`;
  const MANY = Array.from({ length: 2500 }, (_, i) => ({ title: title(i) }));
  const cards = (page: Page) => list(page).locator("li[id]");
  const recipe = (page: Page, i: number) =>
    list(page).getByRole("link", { name: title(i), exact: true });
  const top = async (card: Locator) =>
    Math.round((await card.boundingBox())!.y);
  /** The numbers of the cards on the page. */
  const numbers = (page: Page) =>
    cards(page).evaluateAll((all) =>
      all.map((card) => Number(card.ariaPosInSet)),
    );
  const inARow = (found: number[]) =>
    found.map((_, i) => found[0] + i).join() === found.join();

  test.beforeEach(async ({ page }) => {
    // A card under the pointer lifts, which is not what is measured.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize(SCREENS.phone);
    await register(page, { chef: true });
    await lists(page, MANY);
    await openLibrary(page);
    await expect(button(page, "Can make now 2500")).toBeVisible();
  });

  test("the cards near the screen are there, from the first to the last", async ({
    page,
  }) => {
    for (const far of [0.2, 0.7, 1]) {
      await page.evaluate(
        (far) => window.scrollTo(0, document.body.scrollHeight * far),
        far,
      );
      await expect(async () => {
        const found = await numbers(page);
        expect(found.length).toBeGreaterThan(8);
        expect(found.length).toBeLessThan(60);
        expect(inARow(found)).toBe(true);
      }).toPass();
      // The whole screen is full of cards.
      const at = (y: number) =>
        page.evaluate(
          // One of the two is not the space between two rows.
          (y) =>
            [y, y + 20].some((y) =>
              document.elementFromPoint(100, y)?.closest("li[id]"),
            ),
          y,
        );
      await expect.poll(() => at(120)).toBe(true);
      await expect.poll(() => at(600)).toBe(true);
    }
    await expect(recipe(page, 2499)).toBeInViewport();
    expect(
      await cards(page)
        .last()
        .evaluate((card) => [card.ariaPosInSet, card.ariaSetSize]),
    ).toEqual(["2500", "2500"]);
    await page.getByRole("searchbox").fill("1234");
    await expect(cards(page)).toHaveCount(1);
    await expect(recipe(page, 1234)).toBeInViewport();
    await page.getByRole("searchbox").fill("");
    await expect(button(page, "All 2500")).toBeVisible();
    await expect(cards(page).first()).toBeInViewport();
  });

  test("Tab goes from card to card", async ({ page }) => {
    await recipe(page, 0).focus();
    for (let i = 1; i <= 40; i++) {
      await page.keyboard.press("Tab");
      await expect(recipe(page, i)).toBeFocused();
      await expect(recipe(page, i)).toBeInViewport();
    }
    // The one with the focus stays, however far the reader scrolls.
    await page.evaluate(() => window.scrollTo(0, 100_000));
    await expect(recipe(page, 0)).toHaveCount(0);
    await expect(recipe(page, 40)).toBeFocused();
  });

  test("Back finds the same place, and scrolling up from it moves nothing by itself", async ({
    page,
  }) => {
    const { id } = await seed(page, {
      title: "Soup",
      ingredients: [],
      steps: [],
    });
    await page.route("**/api/recipes/made-up-*", (route) =>
      route.continue({
        url: route
          .request()
          .url()
          .replace(/made-up-\d+/, id),
      }),
    );
    await page.evaluate(() => window.scrollTo(0, 60_000));
    await expect.poll(async () => (await numbers(page))[0]).toBeGreaterThan(99);
    const card = cards(page).nth(9);
    await expect(card).toBeVisible();
    const here = page.locator("#" + (await card.getAttribute("id")));
    await here.evaluate((node) => node.scrollIntoView({ block: "center" }));
    let before = NaN;
    await expect(async () => {
      const last = before;
      before = await top(here);
      expect(before).toBe(last);
    }).toPass();
    await here.getByRole("link").click();
    await expect(page).toHaveURL(/made-up-\d+$/);
    await page.goBack();
    await expect(here).toBeInViewport();
    await expect
      .poll(async () => Math.abs((await top(here)) - before))
      .toBeLessThan(3);

    // None of the cards above was measured yet.
    for (let i = 0; i < 30; i++) {
      const found = await page.evaluate(async () => {
        const all = [...document.querySelectorAll("li[id^='recipe-']")];
        const card = all.find((each) => each.getBoundingClientRect().top > 60)!;
        const before = card.getBoundingClientRect().top;
        window.scrollBy(0, -120);
        for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
        return card.getBoundingClientRect().top - before;
      });
      expect(Math.abs(found - 120)).toBeLessThan(2);
    }
  });

  test("recipes that come late move nothing for someone far down", async ({
    page,
  }) => {
    const checked = gate();
    const more = [{ title: "A cake" }, { title: "A pie" }, { title: "A tart" }];
    // Its first part has the old list, and its second one three recipes above that.
    await lists(page, [...MANY, ...more], undefined, checked.opened);
    await page.route("**/api/recipe-cards", (route) => route.abort());
    await page.getByRole("link", { name: "Recipes", exact: true }).click();
    await scrollTo(page, recipe(page, 60));
    await recipe(page, 60).evaluate((link) =>
      link.scrollIntoView({ block: "center" }),
    );
    const before = await top(recipe(page, 60));
    checked.open();
    await expect(button(page, "All 2503")).toBeVisible();
    // A row has two cards, so three more put it in the other column of a later row.
    expect(Math.abs((await top(recipe(page, 60))) - before)).toBeLessThan(300);
    await expect(recipe(page, 60)).toBeInViewport();
    expect(inARow(await numbers(page))).toBe(true);
  });
});
