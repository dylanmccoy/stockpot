import { expect, type Page } from "@playwright/test";
import { EVERY_LINE, lists, type Shown } from "./cards";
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
    await page.setViewportSize({ width: viewport.width, height: 5000 });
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
    await shot(page, "checking-" + name);
    await page.setViewportSize({ width: viewport.width, height: 5000 });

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
  test(`the stock could not be checked · ${name}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize(viewport);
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
    await expectNoSideways(page);
    await expectTouchable(page);
    await expectReadable(page);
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
