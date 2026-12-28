import { expect, type Locator, type Page } from "@playwright/test";
import { scrollTo } from "./cards";
import { button, call, line, press, seed, tabTo } from "./dinners";
import {
  DEVICES,
  openLibrary,
  register,
  SCREENS,
  settings,
  storedText,
  tap,
  test,
} from "./fixtures";
import { expectFocusShown, pressEnter } from "./keyboard";
import { recipeLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

type Press = (control: Locator) => Promise<void>;
const click: Press = (control) => control.click();
const BUTTER = ["butter", "food:butter"] as [string, string];
const RICE = ["rice", "food:rice"] as [string, string];
const ONION = ["yellow onion", "food:yellow-onion"] as [string, string];

const shot = (page: Page, name: string) =>
  page.screenshot({ path: `shots/u23-${name}.png` });
const list = (page: Page) =>
  page.getByRole("list", { name: "Recipes", exact: true });
const recipe = (page: Page, name: string) =>
  list(page).getByRole("link", { name, exact: true });
const search = (page: Page) => page.getByRole("searchbox");
const away = (page: Page, name: string) => button(page, "Take away " + name);
const picker = (page: Page) =>
  page.getByRole("dialog", { name: "Recipes that use…" });
const address = (page: Page) => {
  const { pathname, search } = new URL(page.url());
  return pathname + search;
};
const uses = (title: string, ...foods: Array<[string, string]>) => ({
  title,
  ingredients: foods.map((food) =>
    line(food[1].slice(5), "100 g " + food[0], "100", food),
  ),
  steps: [],
});

/** Four recipes: with butter and rice, with only butter, with only an onion, and without a food. */
async function kitchen(page: Page) {
  await register(page, { chef: true });
  await seed(page, uses("Pilaf", BUTTER, RICE));
  await seed(page, { ...uses("Shortbread", BUTTER), total_minutes: 20 });
  await seed(page, uses("Onion soup", ONION));
  await seed(page, uses("Toast"));
  await openLibrary(page);
  await expect(button(page, "All 4")).toBeVisible();
}

async function pick(page: Page, name: string, act = click) {
  await act(button(page, "Uses…"));
  await picker(page).getByLabel("Search foods").fill(name.toLowerCase());
  await act(picker(page).getByRole("button", { name: "Find foods" }));
  await act(picker(page).getByRole("button", { name, exact: true }));
  await expect(picker(page)).toHaveCount(0);
}

test("foods, search and chips together", async ({ page }) => {
  await kitchen(page);
  const asked: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    // The words that are typed are asked too. See u24.spec.ts.
    if (pathname.startsWith("/api/recipe") && pathname !== "/api/recipe-words")
      asked.push(pathname);
    expect(request.method()).toBe("GET");
  });
  await pick(page, "Butter");
  await expect(button(page, "All 2")).toBeVisible();
  await expect(button(page, "30 min or less 1")).toBeVisible();
  await pick(page, "Rice");
  await expect(button(page, "All 1")).toBeVisible();
  await expect(recipe(page, "Pilaf")).toBeVisible();
  await expect(recipe(page, "Shortbread")).toHaveCount(0);
  await search(page).fill("short");
  await expect(
    page.getByText("No recipe with Butter and Rice matches."),
  ).toBeVisible();
  await button(page, "Clear these foods").click();
  await expect(recipe(page, "Shortbread")).toBeVisible();
  await expect(search(page)).toHaveValue("short");
  await search(page).fill("");
  // The starter foods say that a yellow onion satisfies an onion.
  await pick(page, "Onion (fresh)");
  await expect(recipe(page, "Onion soup")).toBeVisible();
  await expect(button(page, "All 1")).toBeVisible();
  await away(page, "Onion (fresh)").click();
  await expect(button(page, "All 4")).toBeVisible();
  // Only what each new choice of foods needed.
  expect(asked).toEqual(Array(3).fill("/api/recipe-foods"));
});

test("from a food page", async ({ page }) => {
  await kitchen(page);
  await search(page).fill("toast");
  await button(page, /^30 min or less/).click();
  await page.goto("/foods/food%3Abutter");
  const link = page.getByRole("link", { name: "Find recipes with Butter" });
  await link.click();
  await expect(button(page, "All 2")).toBeVisible();
  expect(address(page)).toBe("/recipes?food=food%3Abutter");
  await expect(search(page)).toHaveValue("");
  await expect(button(page, /^All/)).toHaveAttribute("aria-pressed", "true");

  // Back to the food page, whatever was picked since.
  await pick(page, "Rice");
  await expect(button(page, "All 1")).toBeVisible();
  await expect.poll(() => address(page)).toBe("/recipes");
  await recipe(page, "Pilaf").click();
  await recipeLoaded(page);
  await page.goBack();
  await expect(button(page, "All 1")).toBeVisible();
  await expect(away(page, "Rice")).toBeVisible();
  await page.goBack();
  await expect(link).toBeVisible();
  // It starts anew with this food alone.
  await link.click();
  await expect(button(page, "All 2")).toBeVisible();
  await expect(away(page, "Rice")).toHaveCount(0);
});

test("the address and a reload", async ({ page }) => {
  await kitchen(page);
  await page.goto("/recipes?food=food:butter");
  await expect(button(page, "All 2")).toBeVisible();
  await seed(page, uses("Brioche", BUTTER));
  await page.reload();
  await expect(button(page, "All 3")).toBeVisible();
  await expect(recipe(page, "Brioche")).toBeVisible();
  await away(page, "Butter").click();
  await expect(button(page, "All 5")).toBeVisible();
  expect(address(page)).toBe("/recipes");
  await pick(page, "Rice");
  await expect(button(page, "All 1")).toBeVisible();
  await page.reload();
  await expect(button(page, "All 5")).toBeVisible();
  await expect(away(page, "Rice")).toHaveCount(0);
  await page.goto("/recipes?food=nobody-knows-it");
  await expect(
    page.getByText("This food was not found, so no food is picked."),
  ).toBeVisible();
  await expect(button(page, "All 5")).toBeVisible();
  expect(address(page)).toBe("/recipes");
  // Nothing of the foods stays in this browser.
  expect(await storedText(page)).not.toContain("food:");
});

test("a merged food and archived recipes", async ({ page }) => {
  await kitchen(page);
  const soup = await seed(page, uses("Old soup", BUTTER));
  await call(page, "POST", `/recipes/${soup.id}/archive`, {
    base_revision: soup.revision_id,
  });
  await openLibrary(page);
  await expect(button(page, "All 4")).toBeVisible();
  await page.locator("summary").filter({ hasText: /More$/ }).click();
  await page.getByLabel("Show archived recipes").check();
  const archived = page.getByRole("region", { name: "Archived recipes" });
  await expect(archived.getByRole("link")).toHaveText("Old soup (archived)");
  await pick(page, "Rice");
  await expect(archived.getByText("No archived recipe matches.")).toBeVisible();
  await expect(button(page, "All 1")).toBeVisible();
  await away(page, "Rice").click();
  await pick(page, "Butter");
  await expect(button(page, "All 2")).toBeVisible();
  await expect(archived.getByRole("link")).toHaveText("Old soup (archived)");
});

test("each state", async ({ page }) => {
  await kitchen(page);
  let open = () => undefined as void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  await page.route("**/api/recipe-foods?*", async (route) => {
    await opened;
    await route.abort();
  });
  await page.setViewportSize(SCREENS.phone);
  await pick(page, "Butter");
  await expect(
    page.getByText("Looking for recipes with Butter…"),
  ).toBeVisible();
  await expect(list(page).locator("li[id]")).toHaveCount(0);
  await expectReadable(page);
  await shot(page, "looking-390");
  open();
  const again = button(page, "Try again");
  await expect(again).toBeVisible();
  await expect(
    page.getByText("Recipes with Butter could not load.").last(),
  ).toBeVisible();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expectReadable(page);
    await shot(page, "failed-390-" + colorScheme);
  }
  await expectTouchable(page);
  await page.unroute("**/api/recipe-foods?*");
  await again.click();
  await expect(button(page, "All 2")).toBeVisible();
  await expect(button(page, "Uses…")).toBeFocused();
  await pick(page, "Onion (fresh)");
  await expect(
    page.getByText("No recipe uses Butter and Onion (fresh) together."),
  ).toBeVisible();
  await expectReadable(page);
  await shot(page, "nothing-390");
});

test("offline, foods can still be taken away", async ({ page, context }) => {
  await kitchen(page);
  await pick(page, "Butter");
  await expect(button(page, "All 2")).toBeVisible();
  await context.setOffline(true);
  await away(page, "Butter").click();
  await expect(button(page, "All 4")).toBeVisible();
  await context.setOffline(false);
});

test.describe("every size, light and dark", () => {
  // One test for each width, as all of them take a minute on the runner.
  for (const [device, { width, height }] of Object.entries(DEVICES))
    test(device, async ({ page }) => {
      await kitchen(page);
      await pick(page, "Butter");
      await pick(page, "Rice");
      await expect(button(page, "All 1")).toBeVisible();
      for (const size of width === 390 ? [100, 200] : [100])
        for (const colorScheme of ["light", "dark"] as const) {
          await page.setViewportSize({ width, height });
          await page.emulateMedia({ colorScheme });
          await page.evaluate(
            (size) => (document.documentElement.style.fontSize = size + "%"),
            size,
          );
          const name = [width, size > 100 && "large", colorScheme]
            .filter(Boolean)
            .join("-");
          await expectNoSideways(page);
          await expectReadable(page);
          await expectTouchable(page);
          await shot(page, "after-" + name);
          await button(page, "Uses…").click();
          await picker(page).getByLabel("Search foods").fill("onion");
          await button(page, "Find foods").click();
          await expect(
            picker(page).getByRole("button", {
              name: "Onion (fresh)",
              exact: true,
            }),
          ).toBeVisible();
          await expectNoSideways(page);
          await expectReadable(page);
          await expectTouchable(page);
          await shot(page, "picker-" + name);
          await page.keyboard.press("Escape");
          await expect(picker(page)).toHaveCount(0);
        }
    });
});

test("ten foods and long names fit a phone", async ({ page }) => {
  await kitchen(page);
  await page.setViewportSize(SCREENS.phone);
  const name =
    "Slowly dried black mustard seeds from the shop around the corner";
  const { id } = await call<{ id: string }>(page, "POST", "/catalog/foods", {
    name,
    form: "",
    category_id: "category:pantry",
  });
  await page.goto("/recipes?food=" + id);
  await expect(away(page, name)).toBeVisible();
  for (const food of [
    ...["Butter", "Rice", "Onion (fresh)", "Garlic (fresh)", "Wheat flour"],
    ...["Sugar", "Milk", "Honey", "Lemon"],
  ])
    await pick(page, food);
  await expect(
    page.getByText("That is 10 foods. No more can be added."),
  ).toBeVisible();
  await expect(button(page, "Uses…")).toBeDisabled();
  await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
  await expectNoSideways(page);
  await expectReadable(page);
  await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  await expectTouchable(page);
  await shot(page, "ten-390");
  await away(page, "Rice").click();
  await expect(button(page, "Uses…")).toBeEnabled();
});

test("by keyboard", async ({ page }) => {
  await kitchen(page);
  const pickByKey = async (name: string) => {
    await press(page, button(page, "Uses…"));
    const box = picker(page).getByLabel("Search foods");
    await tabTo(page, box);
    await page.keyboard.type(name);
    await page.keyboard.press("Enter");
    const found = picker(page).getByRole("button", { name, exact: true });
    await expect(found).toBeVisible();
    await tabTo(page, found);
    await pressEnter(found);
    await expect(button(page, "Uses…")).toBeFocused();
    await expectFocusShown(button(page, "Uses…"));
  };
  await pickByKey("Butter");
  await pickByKey("Rice");
  await expect(button(page, "All 1")).toBeVisible();
  await press(page, away(page, "Rice"));
  await expect(button(page, "Uses…")).toBeFocused();
  await expect(button(page, "All 2")).toBeVisible();
  await search(page).fill("x");
  await press(page, button(page, "Clear this food"));
  await expect(button(page, "Uses…")).toBeFocused();
  await expectFocusShown(button(page, "Uses…"));
  await page.goto("/foods/food%3Abutter");
  await press(
    page,
    page.getByRole("link", { name: "Find recipes with Butter" }),
  );
  await expect(button(page, "All 2")).toBeVisible();
});

for (const width of [390, 402])
  test.describe(`by touch at ${width} px`, () => {
    test.use({
      viewport: { width, height: width === 402 ? 874 : 844 },
      hasTouch: true,
      isMobile: true,
    });
    test("picks two, opens a recipe, comes back and clears", async ({
      page,
    }) => {
      // A card under the pointer lifts, which is not what is measured.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await kitchen(page);
      for (let i = 0; i < 24; i++)
        await seed(
          page,
          uses("Rice bowl " + String(i).padStart(2, "0"), BUTTER, RICE),
        );
      await openLibrary(page, tap);
      await pick(page, "Butter", tap);
      await expect(button(page, "All 26")).toBeVisible();
      await pick(page, "Rice", tap);
      await expect(button(page, "All 25")).toBeVisible();
      const middle = recipe(page, "Rice bowl 14");
      await scrollTo(page, middle);
      await middle.evaluate((link) => link.scrollIntoView({ block: "center" }));
      const top = async () => Math.round((await middle.boundingBox())!.y);
      let before = NaN;
      await expect(async () => {
        const last = before;
        before = await top();
        expect(before).toBe(last);
      }).toPass();
      await middle.tap();
      await recipeLoaded(page);
      await page.goBack();
      await expect(middle).toBeVisible();
      await expect
        .poll(async () => Math.abs((await top()) - before))
        .toBeLessThan(3);
      await expect(button(page, "All 25")).toBeAttached();
      await away(page, "Butter").tap();
      await expect(button(page, "All 25")).toBeVisible();
      await search(page).fill("toast");
      await button(page, "Clear this food").tap();
      await expect(recipe(page, "Toast")).toBeVisible();
      await settings(page).tap();
      await expect(button(page, "Sign out")).toBeVisible();
      await page.evaluate(() => {
        history.pushState(null, "", "/foods/food%3Abutter");
        dispatchEvent(new PopStateEvent("popstate"));
      });
      await page.getByRole("link", { name: "Find recipes with Butter" }).tap();
      await expect(button(page, "All 26")).toBeVisible();
      await expect(search(page)).toHaveValue("");
      await expect(away(page, "Butter")).toBeVisible();
    });
  });
