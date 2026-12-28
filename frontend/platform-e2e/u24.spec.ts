import { expect, type Locator, type Page } from "@playwright/test";
import { lists, scrollTo } from "./cards";
import { BUTTER, button, call, line, press, seed, tabTo } from "./dinners";
import {
  DEVICES,
  openLibrary,
  openMore,
  register,
  SCREENS,
  tap,
  test,
} from "./fixtures";
import { expectFocusShown } from "./keyboard";
import { recipeLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

type Press = (control: Locator) => Promise<void>;
const MORE = "More recipes with these words";
const LOOKING = "Looking in ingredients and steps…";
const NOT_SEARCHED = "Ingredients and steps were not searched.";
const NOTHING = "No recipe matches. Try another word or filter.";
const WORDS = "**/api/recipe-words?*";

const shot = (page: Page, name: string) =>
  page.screenshot({ path: `shots/u24-${name}.png` });
const list = (page: Page) =>
  page.getByRole("list", { name: "Recipes", exact: true });
const others = (page: Page) => page.getByRole("list", { name: MORE });
const cards = (inside: Locator) => inside.locator("li[id]");
const search = (page: Page) => page.getByRole("searchbox");
/** What is on the page to be read. What is only announced has a twin there. */
const read = (page: Page, text: string) => page.getByText(text).last();
const top = async (card: Locator) => Math.round((await card.boundingBox())!.y);

const LONG_STEP =
  "Heat the oil in a heavy pan until it shimmers, let the onions sweat slowly with the lid on, then stir in the ground cumin, the turmeric and the chopped chillies and keep stirring until everything smells toasted and the paste comes away from the pan.";
const DISHES = [
  { title: "Cumin bread", ingredients: ["500 g flour"], steps: ["Knead."] },
  {
    title: "Chili",
    total_minutes: 20,
    ingredients: ["1 tsp ground cumin", "2 tomatoes, diced"],
    steps: ["Simmer for an hour."],
  },
  { title: "Dal", ingredients: ["200 g lentils"], steps: [LONG_STEP] },
  { title: "Crème brûlée", ingredients: ["4 eggs"], steps: ["Bake."] },
  { title: "Pork chops", ingredients: ["2 chops"], steps: ["Fry."] },
];
const document = ({
  ingredients,
  steps,
  ...rest
}: (typeof DISHES)[number]) => ({
  ...rest,
  ingredients: ingredients.map((text) => ({ text })),
  steps: steps.map((text) => ({ text })),
});

async function kitchen(page: Page) {
  await register(page, { chef: true });
  for (const dish of DISHES) await seed(page, document(dish));
  await openLibrary(page);
  await expect(button(page, "All 5")).toBeVisible();
}

test("finds what stands in ingredients and steps", async ({ page }) => {
  await kitchen(page);
  const asked: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/recipe-words")
      asked.push(url.searchParams.get("q")!);
    expect(request.method()).toBe("GET");
  });
  await search(page).pressSequentially("cumin", { delay: 20 });
  await expect(cards(others(page))).toHaveCount(2);
  expect(asked).toEqual(["cumin"]);
  await expect(cards(list(page))).toHaveText(/^Cumin bread/);
  await expect(cards(others(page)).first()).toContainText("1 tsp ground cumin");
  await expect(others(page).locator("mark")).toHaveText(["cumin", "cumin"]);
  await expect(button(page, "All 3")).toBeVisible();
  await expect(button(page, "30 min or less 1")).toBeVisible();
  // Marked without color too.
  for (const mark of await others(page).locator("mark").all()) {
    await expect(mark).toHaveCSS("text-decoration-line", "underline");
    await expect(mark).toHaveCSS("font-weight", "700");
  }
  for (const [typed, title] of [
    ["ork", "Pork chops"],
    ["creme", "Crème brûlée"],
  ]) {
    await search(page).fill(typed);
    await expect(cards(list(page))).toHaveCount(1);
    await expect(list(page).getByRole("link", { name: title })).toBeVisible();
    await expect(read(page, "No other recipe matches.")).toBeVisible();
    await expect(button(page, "All 1")).toBeVisible();
  }
  await search(page).fill("simmer tomato");
  await expect(cards(others(page))).toHaveCount(1);
  await expect(others(page).locator("mark")).toHaveText(["tomatoes", "Simmer"]);
  for (const odd of ['"', "*", "a AND", "1/2", "salt -pepper", "(", "NEAR("]) {
    await search(page).fill(odd);
    await expect(page.getByText(LOOKING)).toHaveCount(0);
    await expect(page.getByText(NOT_SEARCHED)).toHaveCount(0);
  }
  await search(page).fill("https://example.org/cumin");
  await expect(cards(list(page))).toHaveCount(5);
  await expect(page.getByText(MORE)).toHaveCount(0);
  await page.reload();
  await expect(button(page, "All 5")).toBeVisible();
  await expect(search(page)).toHaveValue("");
});

test("the answer moves no card", async ({ page }) => {
  await kitchen(page);
  let open = () => undefined as void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  await page.route(WORDS, async (route) => {
    await opened;
    await route.continue();
  });
  await search(page).fill("cumin");
  await expect(read(page, LOOKING)).toBeVisible();
  const card = cards(list(page)).first();
  const before = await top(card);
  open();
  await expect(cards(others(page))).toHaveCount(2);
  expect(await top(card)).toBe(before);
});

test("each state", async ({ page, context }) => {
  await kitchen(page);
  let open = () => undefined as void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  await page.route(WORDS, async (route) => {
    await opened;
    await route.abort();
  });
  await page.setViewportSize(SCREENS.phone);
  await search(page).fill("cumin");
  await expect(read(page, LOOKING)).toBeVisible();
  await expect(page.getByText(/No (other )?recipe matches/)).toHaveCount(0);
  await expectReadable(page);
  await shot(page, "looking-390");
  open();
  const again = button(page, "Try again");
  await expect(again).toBeVisible();
  // Out from under the line about the connection, where axe can tell the colors of both.
  await again.evaluate((it) => it.scrollIntoView({ block: "center" }));
  for (const colorScheme of ["light", "dark"] as const) {
    await expectReadable(page);
    await expectTouchable(page);
    await page.emulateMedia({ colorScheme });
    await shot(page, "failed-390-" + colorScheme);
  }
  await page.unroute(WORDS);
  await press(page, again);
  await expect(cards(others(page))).toHaveCount(2);
  await expectFocusShown(page.getByRole("heading", { name: MORE }));
  await context.setOffline(true);
  await search(page).fill("chili");
  await expect(cards(list(page))).toHaveCount(1);
  await expect(page.getByText("There is no connection.")).toBeVisible();
  await expect(read(page, NOT_SEARCHED)).toBeVisible();
  await context.setOffline(false);
  await search(page).fill("zucchini");
  await expect(page.getByText(NOTHING)).toBeVisible();
  await expectReadable(page);
  await shot(page, "nothing-390");
  await search(page).fill("a".repeat(301));
  await expect(page.getByText(NOT_SEARCHED, { exact: false })).not.toHaveCount(
    0,
  );
  await expectNoSideways(page);
  await expectReadable(page);
  await shot(page, "too-long-390");
});

test("archived recipes by title", async ({ page }) => {
  await kitchen(page);
  const old = await seed(
    page,
    document({ title: "Old soup", ingredients: ["1 tsp cumin"], steps: [] }),
  );
  await call(page, "POST", `/recipes/${old.id}/archive`, {
    base_revision: old.revision_id,
  });
  await openLibrary(page);
  await openMore(page);
  await page.getByLabel("Show archived recipes").check();
  const archived = page.getByRole("region", { name: "Archived recipes" });
  await expect(archived.getByRole("link")).toHaveText("Old soup (archived)");
  await search(page).fill("cumin");
  await expect(cards(others(page))).toHaveCount(2);
  await expect(
    archived.getByText(
      "No archived recipe matches. Only their titles are searched.",
    ),
  ).toBeVisible();
  await search(page).fill("soup");
  await expect(archived.getByRole("link")).toHaveText("Old soup (archived)");
});

test("every size, light and dark", async ({ page }) => {
  // No picture of a color on its way to another.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await kitchen(page);
  await search(page).fill("cumin");
  await expect(cards(others(page))).toHaveCount(2);
  for (const { width, height } of [
    ...Object.values(DEVICES),
    { width: 402, height: 874 },
  ])
    for (const size of width === 390 ? [100, 200] : [100])
      for (const colorScheme of ["light", "dark"] as const) {
        await page.setViewportSize({ width, height });
        await page.evaluate(
          (size) =>
            (window.document.documentElement.style.fontSize = size + "%"),
          size,
        );
        await expectNoSideways(page);
        await expectReadable(page);
        await expectTouchable(page);
        // The check of the contrast has used both.
        await page.emulateMedia({ colorScheme });
        const name = [width, size > 100 && "large", colorScheme]
          .filter(Boolean)
          .join("-");
        await page.evaluate(() => window.scrollTo(0, 0));
        await shot(page, "after-" + name);
        await others(page).evaluate((node) =>
          node.scrollIntoView({ block: "center" }),
        );
        await shot(page, "lines-" + name);
      }
});

test("by keyboard", async ({ page }) => {
  await kitchen(page);
  await tabTo(page, search(page));
  await page.keyboard.type("cumin");
  await expect(cards(others(page))).toHaveCount(2);
  const dal = others(page).getByRole("link", { name: "Dal", exact: true });
  await tabTo(page, dal);
  await expectFocusShown(dal);
  await press(page, dal);
  await recipeLoaded(page);
  await page.goBack();
  await expect(dal).toBeVisible();
});

for (const width of [390, 402])
  test.describe(`by touch at ${width} px`, () => {
    test.use({
      viewport: { width, height: width === 402 ? 874 : 844 },
      hasTouch: true,
      isMobile: true,
    });
    test("finds a recipe by a step, opens it, comes back and clears", async ({
      page,
    }) => {
      // A card under the pointer lifts, which is not what is measured.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await kitchen(page);
      for (let i = 0; i < 24; i++) {
        const title = `${i % 2 ? "Cumin stew" : "Bowl"} ${String(i).padStart(2, "0")}`;
        await seed(page, {
          title,
          steps: [{ text: `Toast the cumin for bowl ${i}.` }],
          ingredients: [line("butter", "100 g butter", "100", BUTTER)],
        });
      }
      await openLibrary(page, tap as Press);
      await search(page).tap();
      await page.keyboard.type("cumin");
      await expect(button(page, "All 27")).toBeVisible();
      const bowl = others(page).getByRole("link", { name: "Bowl 14" });
      await scrollTo(page, bowl);
      const card = cards(others(page)).filter({
        has: page.getByRole("link", { name: "Bowl 14" }),
      });
      await expect(card.locator("mark")).toHaveText("cumin");
      await card.evaluate((node) => node.scrollIntoView({ block: "center" }));
      let before = NaN;
      await expect(async () => {
        const last = before;
        before = await top(card);
        expect(before).toBe(last);
      }).toPass();
      await bowl.tap();
      await recipeLoaded(page);
      await page.goBack();
      await expect(card.locator("mark")).toHaveText("cumin");
      await expect
        .poll(async () => Math.abs((await top(card)) - before))
        .toBeLessThan(3);
      await button(page, "Uses…").tap();
      const picker = page.getByRole("dialog", { name: "Recipes that use…" });
      await picker.getByLabel("Search foods").fill("butter");
      await picker.getByRole("button", { name: "Find foods" }).tap();
      await picker.getByRole("button", { name: "Butter", exact: true }).tap();
      await expect(button(page, "All 24")).toBeVisible();
      await button(page, /^30 min or less/).tap();
      await expect(button(page, "30 min or less 0")).toBeVisible();
      await button(page, "Take away Butter").tap();
      await expect(cards(others(page))).toHaveText(/^Chili/);
      await search(page).fill("");
      await expect(page.getByText(MORE)).toHaveCount(0);
      await expect(cards(list(page))).toHaveCount(1);
    });
  });

test("2,500 recipes in the second list", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(SCREENS.phone);
  await register(page, { chef: true });
  await lists(
    page,
    Array.from({ length: 2500 }, (_, i) => ({
      title: `${i < 20 ? "Cumin" : "Soup"} ${String(i).padStart(4, "0")}`,
    })),
  );
  await page.route(WORDS, (route) =>
    route.fulfill({
      json: {
        recipes: Array.from({ length: 2500 }, (_, i) => ({
          id: "made-up-" + i,
          lines: [["Add the ", "cumin", ` to bowl ${i}`]],
        })),
      },
    }),
  );
  await openLibrary(page);
  await search(page).fill("cumin");
  await expect(button(page, "All 2500")).toBeVisible();
  await expect(cards(list(page)).first()).toBeInViewport();
  for (const far of [0.3, 1]) {
    await page.evaluate(
      (far) => window.scrollTo(0, window.document.body.scrollHeight * far),
      far,
    );
    await expect
      .poll(() =>
        page.evaluate(() =>
          [500, 520].some((y) =>
            window.document.elementFromPoint(100, y)?.closest("li[id]"),
          ),
        ),
      )
      .toBe(true);
    await expect.poll(() => cards(others(page)).count()).toBeLessThan(60);
  }
  // The page grows while the last cards get their real height.
  await expect(async () => {
    await page.evaluate(() => window.scrollTo(0, 1e9));
    await expect(others(page).getByText("to bowl 2499")).toBeInViewport({
      timeout: 200,
    });
  }).toPass();
});
