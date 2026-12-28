import { mkdirSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { button, call, count, tabTo } from "./dinners";
import {
  DEVICES,
  onEachDevice,
  register,
  SCREENS,
  storedText,
  test,
} from "./fixtures";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import { pressEnter } from "./keyboard";
import {
  details,
  housemate,
  inStock,
  inStockNow,
  listed,
  openShopping,
  said,
  tick,
} from "./shopping";
import { frame, middle, ownClock, tapAt } from "./taps";

// U27. The shopping list in the words of the recipe.

const recipe = (page: Page, title: string, ...lines: Array<string | object>) =>
  call<{ id: string }>(page, "POST", "/recipes", {
    document: {
      title,
      ingredients: lines.map((each) =>
        typeof each === "string" ? { text: each } : each,
      ),
      steps: [{ text: "Cook." }],
    },
  });
/** Puts what a recipe lacks on the list, away from the screen under test. */
const add = (page: Page, { id }: { id: string }, scale = "1") =>
  call(page, "POST", "/shopping-list/recipes", {
    recipes: [{ recipe_id: id, scale }],
  });
/** A line that only counts tomatoes, however it is worded. */
const tomatoes = (text: string, value: string) => ({
  text,
  interpretation: {
    requirements: [
      {
        choices: [
          { food: "tomato", food_id: "food:tomato", amount: { value } },
        ],
      },
    ],
  },
});
const CHILI = [
  "1 can (15 oz) black beans",
  "2 cans (14 oz) chickpeas",
  "400 g chopped tomatoes",
  "1 1/2 cups all-purpose flour",
];
const IPHONE = { width: 402, height: 874 };
/** What stands under the title of a line. */
const under = (page: Page, title: string, words: string) =>
  expect(tick(page, title)).toHaveAccessibleDescription(words);
const undo = (page: Page, message: string) =>
  button(page, "Undo").and(said(page, message).getByRole("button"));

test.describe("on a phone", () => {
  test.use({ viewport: DEVICES.phone, hasTouch: true, isMobile: true });

  test("the four lines, by touch", async ({ page }) => {
    await register(page, { chef: true });
    const chili = await recipe(page, "Chili", ...CHILI);
    await add(page, chili);
    await openShopping(page, (link) => link.tap());
    await under(page, "1 can (15 oz) black beans", "Chili");
    await under(page, "2 cans (14 oz) chickpeas", "Chili");
    await under(page, "400 g tomato", "Chili: 400 g chopped tomatoes");
    await under(page, "1½ cups all-purpose flour", "Chili");
    // Twice the recipe. The words of the recipe are not taken for what to buy.
    await add(page, chili, "2");
    await under(page, "2 cans (15 oz) black beans", "Chili");
    await under(page, "4 cans (14 oz) chickpeas", "Chili");
    const chopped = "Chili: the recipe has 400 g chopped tomatoes";
    await under(page, "800 g tomato", chopped);
    await under(page, "3 cups all-purpose flour", "Chili");
    // A second recipe with the same foods.
    const soup = await recipe(page, "Soup", CHILI[0], "2 tomatoes");
    await add(page, soup);
    await under(page, "3 cans (15 oz) black beans", "Chili · Soup");
    await under(page, "800 g tomato + 2", chopped + " · Soup");
    await page.reload();
    await under(page, "3 cans (15 oz) black beans", "Chili · Soup");
    await under(page, "800 g tomato + 2", chopped + " · Soup");

    await tick(page, "3 cans (15 oz) black beans").tap();
    await expect(tick(page, "3 cans (15 oz) black beans")).toBeChecked();
    await details(page, "800 g tomato + 2").tap();
    await expect(page.getByText(chopped, { exact: true })).toBeVisible();
    await expect(page.getByText("Soup: 2 tomatoes")).toBeVisible();
  });

  test("with some at home, and an amount of one's own, by touch", async ({
    page,
  }) => {
    await register(page, { chef: true });
    await count(page, "food:black-beans", "425");
    await count(page, "food:chickpeas", "212");
    await add(page, await recipe(page, "Chili", ...CHILI), "2");
    await openShopping(page, (link) => link.tap());
    await under(page, "1 can (15 oz) black beans", "Chili");
    const chickpeas = "Chili: the recipe has 2 cans (14 oz) chickpeas";
    await under(page, "1.38 kg chickpeas", chickpeas);
    // The box has the exact amount, and what is typed there wins.
    await details(page, "1 can (15 oz) black beans").tap();
    const has = "Chili: the recipe has 1 can (15 oz) black beans";
    await expect(page.getByText(has, { exact: true })).toBeVisible();
    const amount = page.getByLabel("Amount", { exact: true });
    await expect(amount).toHaveValue("425");
    // Nothing was changed, so nothing is.
    await amount.fill("42");
    await amount.fill("425");
    await button(page, "Save").tap();
    await expect(said(page, "Saved 1 can (15 oz) black beans")).toBeVisible();
    await details(page, "1 can (15 oz) black beans").tap();
    await amount.fill("850");
    await button(page, "Save").tap();
    await expect(said(page, "Saved 850 g black beans")).toBeVisible();
    await under(page, "850 g black beans", has);
  });

  test("buying puts the exact amount in stock, by touch", async ({ page }) => {
    await register(page, { chef: true });
    await count(page, "food:black-beans", "425");
    await add(page, await recipe(page, "Chili", CHILI[0], CHILI[3]), "2");
    await openShopping(page, (link) => link.tap());
    await tick(page, "1 can (15 oz) black beans").tap();
    await expect(tick(page, "1 can (15 oz) black beans")).toBeChecked();
    await inStock(page).tap();
    await expect(said(page, "Bought 1 thing")).toBeVisible();
    // 30 oz: what was there, and just what was missing.
    const all = 30 * 28.349523125;
    const stock = async () => {
      const [over, by = "1"] = (await inStockNow(page, "food:black-beans"))!
        .split("/")
        .map(Number);
      return over / Number(by);
    };
    expect(await stock()).toBeCloseTo(all, 6);
    await page.getByText("Bought lately").tap();
    await expect(
      button(page, /^Take back 1 can \(15 oz\) black beans, bought on /),
    ).toBeVisible();
    await undo(page, "Bought 1 thing").tap();
    await expect(tick(page, "1 can (15 oz) black beans")).toBeChecked();
    expect(await stock()).toBe(425);
  });

  test("words that arrive move nothing, by touch", async ({
    browser,
    page,
  }) => {
    await ownClock(page);
    await register(page, { chef: true });
    const bob = await housemate(browser, page);
    await add(page, await recipe(page, "Salad", "2 tomatoes", "3 lemons"));
    await add(
      page,
      await recipe(
        page,
        "Broth",
        ...["1 onion", "2 carrots", "1 lb ground beef", "200 g rice"],
        ...["4 cups low-sodium chicken stock", "1 tsp salt", "3 eggs"],
        ...["100 g butter", "1 cup milk", "2 tbsp olive oil"],
      ),
    );
    await openShopping(page, (link) => link.tap());
    const used = tick(page, "200 g rice");
    await used.tap();
    await expect(used).toBeChecked();
    const top = async () => (await used.boundingBox())!.y;
    const before = await top();
    const long = "2 very ripe tomatoes that still hang on their own vine";
    await add(
      bob,
      await recipe(bob, "Bruschetta for everybody", tomatoes(long, "2")),
    );
    await under(
      page,
      "4 tomatoes",
      "Salad · Bruschetta for everybody: " + long,
    );
    await frame(page);
    expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);

    // A line of several rows is one control, so a double tap ticks it and takes the tick back.
    const four = tick(page, "4 tomatoes");
    await four.scrollIntoViewIfNeeded();
    const at = await middle(four);
    await tapAt(page, 100_000, at);
    await expect(four).toBeChecked();
    await tapAt(page, 100_200, at);
    await expect(four).not.toBeChecked();
    // Only this one was meant.
    await expect(used).toBeChecked();
    await expect(tick(page, "3 lemons")).not.toBeChecked();
    await expect
      .poll(async () =>
        (await listed(page)).items
          .filter(({ ticked_by }) => ticked_by)
          .map(({ name }) => name),
      )
      .toEqual(["Rice"]);
  });
});

test("details, messages and names, by keyboard", async ({ browser, page }) => {
  await register(page, { chef: true });
  await add(page, await recipe(page, "Chili", CHILI[0], CHILI[2]));
  const bob = await housemate(browser, page);
  await openShopping(page);
  const beans = tick(page, "1 can (15 oz) black beans");
  await tabTo(page, beans);
  await page.keyboard.press("Space");
  await expect(beans).toBeChecked();
  await add(bob, await recipe(bob, "Soup", CHILI[0]));
  const both = "2 cans (15 oz) black beans";
  await expect(tick(page, both)).not.toBeChecked();
  await expect(
    page.getByText("1 can (15 oz) not ticked yet", { exact: true }),
  ).toBeVisible();
  await pressEnter(details(page, both));
  const sheet = page.getByRole("dialog", {
    name: "2 cans (15 oz) black beans",
  });
  await expect(sheet).toBeVisible();
  for (const title of ["Chili", "Soup"])
    await expect(
      sheet.getByText(`${title}: 1 can (15 oz) black beans`, { exact: true }),
    ).toBeVisible();
  const remove = sheet.getByRole("button", { name: /^Remove .*Soup/ });
  await pressEnter(remove);
  await pressEnter(
    page
      .getByRole("dialog", { name: /^Remove / })
      .getByRole("button", { name: "Remove", exact: true }),
  );
  await expect(
    said(page, /^Removed 1 can \(15 oz\) black beans/),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(beans).toBeChecked();
});

test("a list and a tick that the version before kept in the tab", async ({
  page,
}) => {
  await register(page, { chef: true });
  await add(page, await recipe(page, "Chili", CHILI[0], CHILI[2]));
  await openShopping(page);
  await page.route("**/api/shopping-list/tick", (route) => route.abort());
  await tick(page, "1 can (15 oz) black beans").click();
  await expect(page.getByText("Not saved yet").first()).toBeVisible();
  // What it kept knew nothing of the words.
  expect(await storedText(page)).toContain("recipe_lines");
  await page.evaluate(() => {
    const without = (_: string, value: unknown) =>
      value && typeof value === "object" && "recipe_lines" in value
        ? { ...value, recipe_lines: undefined }
        : value;
    for (const [key, text] of Object.entries(sessionStorage))
      if (text.includes("recipe_lines"))
        sessionStorage.setItem(key, JSON.stringify(JSON.parse(text), without));
  });
  expect(await storedText(page)).not.toContain("recipe_lines");
  await page.unroute("**/api/shopping-list/tick");
  await page.reload();
  await expect(tick(page, "1 can (15 oz) black beans")).toBeChecked();
  await expect(page.getByText("Not saved yet")).toHaveCount(0);
  await expect
    .poll(async () =>
      (await listed(page)).items.map(({ ticked_by }) => !!ticked_by),
    )
    .toEqual([true, false]);
});

/** The recipes of the ticket and what a household has of them. */
async function household(page: Page) {
  await register(page, { chef: true });
  await count(page, "food:chickpeas", "300");
  await add(
    page,
    await recipe(page, "Chili", ...CHILI, "1 tsp salt", "2 onions, chopped"),
  );
  await add(
    page,
    await recipe(page, "Weeknight soup", CHILI[0], "4 cups chicken broth"),
  );
  await add(
    page,
    await recipe(page, "Salad", "2 ripe tomatoes", "1 cup 2% milk"),
  );
  await add(
    page,
    await recipe(page, "Pasta for two", "1 lb ground beef", CHILI[2]),
    "2",
  );
}

test.describe("readable, reachable and not sideways", () => {
  onEachDevice(() => {
    for (const colorScheme of ["light", "dark"] as const)
      test("the list and its details, " + colorScheme, async ({ page }) => {
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        await household(page);
        await openShopping(page);
        await expect(tick(page, "2 cans (15 oz) black beans")).toBeVisible();
        const check = async () => {
          await expectReadable(page);
          await expectTouchable(page);
          await expectNoSideways(page);
        };
        await check();
        await expect(page.locator("main")).not.toContainText(
          /food:|category:|\d{4,}\/|[0-9a-f]{8}-/,
        );
        await details(page, "2 cans (15 oz) black beans").click();
        await expect(page.getByLabel("Name").first()).toBeVisible();
        await check();
      });
  });

  for (const size of [100, 200])
    test(`long words with text at ${size}%`, async ({ page }) => {
      await page.setViewportSize(SCREENS.phone);
      await register(page, { chef: true });
      const long =
        "2 tomatoes from Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch";
      await add(
        page,
        await recipe(
          page,
          "Salad",
          tomatoes(long, "2"),
          tomatoes("3 beef tomatoes", "3"),
        ),
      );
      await page.addStyleTag({ content: `html { font-size: ${size}%; }` });
      await openShopping(page);
      const line = tick(page, "5 tomatoes");
      await expect(line).toHaveAccessibleDescription(/Llanfair.*beef/);
      await expectNoSideways(page);
      await expectTouchable(page);
      await details(page, "5 tomatoes").click();
      await expect(page.getByLabel("Name")).toBeVisible();
      await expectNoSideways(page);
    });
});

for (const colorScheme of ["light", "dark"] as const)
  test.describe("cups against grams, " + colorScheme, () => {
    test.use({ viewport: IPHONE, hasTouch: true, isMobile: true });
    test("a cup that the list counts in grams says about", async ({ page }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await register(page, { chef: true });
      const FLOUR = "food:all-purpose-flour";
      await count(page, FLOUR, "62.5");
      await add(page, await recipe(page, "Chili", CHILI[0], CHILI[3]));
      await add(page, await recipe(page, "Salad", "1 cup 2% milk"));
      await openShopping(page, (link) => link.tap());
      const cup = "about 1 cup all-purpose flour";
      await under(page, cup, "Chili");
      await expect(
        page.getByText("About 1 cup all-purpose flour"),
      ).toBeVisible();
      mkdirSync("shots/u27/after", { recursive: true });
      await page.screenshot({
        path: `shots/u27/after/about-402-${colorScheme}.png`,
      });
      // It ends in light.
      await expectReadable(page);
      await tick(page, cup).tap();
      await inStock(page).tap();
      await expect(said(page, "Bought 1 thing")).toBeVisible();
      // What a cup weighs, and not a cup.
      await expect.poll(() => inStockNow(page, FLOUR)).toBe("375/2");
    });
  });

// The iPhone of the household is 402 px wide. `U27_SHOTS=before` takes the same pictures of an older build.
const WHEN = process.env.U27_SHOTS ?? "after";
for (const [width, height] of [
  [390, 844],
  [IPHONE.width, IPHONE.height],
  [1280, 720],
])
  for (const colorScheme of ["light", "dark"] as const)
    test(`pictures · ${width} · ${colorScheme}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await household(page);
      await openShopping(page);
      const beans = page.getByRole("checkbox", { name: /black beans$/ });
      await expect(beans).toBeVisible();
      mkdirSync("shots/u27/" + WHEN, { recursive: true });
      const shot = (what: string) =>
        page.screenshot({
          path: `shots/u27/${WHEN}/${what}-${width}-${colorScheme}.png`,
        });
      // The whole list on one screen, so that the menu below covers none of it.
      const all = await page.evaluate(() => document.body.scrollHeight);
      await page.setViewportSize({ width, height: Math.max(height, all) });
      await shot("list");
      await page.setViewportSize({ width, height });
      await button(page, /^Details of .* black beans$/).click();
      await expect(page.getByLabel("Name").first()).toBeVisible();
      await shot("details");
    });
