import { expect, type Locator, type Page } from "@playwright/test";
import { button, call, count, tabTo } from "./dinners";
import { SCREENS, onEachDevice, place, register, test } from "./fixtures";
import { expectFocusShown } from "./keyboard";
import { deeper, openLine, openUnits, recipeLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import {
  details,
  inStock,
  inStockNow,
  openShopping,
  said,
  tick,
} from "./shopping";

// B18. Cups against grams: what a cup typically weighs, and what a cook measured for every recipe.

const FLOUR = "food:all-purpose-flour";
const recipe = (page: Page, title: string, ...lines: string[]) =>
  call<{ id: string }>(page, "POST", "/recipes", {
    document: {
      ...{ title, convention: "us_customary" },
      ingredients: lines.map((text) => ({ text })),
      steps: [{ text: "Bake." }],
    },
  });

async function openRecipe(page: Page, id: string) {
  await page.goto("/recipes/" + id);
  await recipeLoaded(page);
}

/** Opens Finish from the page of a recipe. */
async function finish(page: Page) {
  await button(page, "Cook").first().click();
  const last = button(page, "Finish");
  // For a second after “Cook” turned into “Finish”, a press counts as a second one of “Cook”.
  await expect(async () => {
    if (await last.count()) await last.click();
    await expect(button(page, "Done")).toBeEnabled({ timeout: 1000 });
  }).toPass();
  await deeper(page, /stock/i).first().click();
}

onEachDevice(() => {
  test("two cups of flour take about 250 g, and Undo gives them back", async ({
    page,
  }) => {
    await register(page, { chef: true });
    await count(page, FLOUR, "2000");
    const cake = await recipe(page, "Cake", "2 cups all-purpose flour");
    await openRecipe(page, cake.id);
    await expect(page.getByRole("main")).toContainText("You have everything");
    const sheet = await openLine(page, "2 cups all-purpose flour");
    await sheet.getByLabel("Unit for all-purpose flour").selectOption("g");
    await expect(sheet.getByText("about 250 g")).toBeVisible();
    await deeper(sheet, /More$/).click();
    await expect(sheet).toContainText("Typical weight: 1 cup is about 125 g.");
    await expect(sheet).toContainText("USDA");
    await page.keyboard.press("Escape");

    await finish(page);
    const main = page.getByRole("main");
    await expect(main).toContainText("about 250 g, an estimate");
    await button(page, "Done").click();
    await expect.poll(() => inStockNow(page, FLOUR)).toBe("1750");
    await said(page, /^Saved/)
      .getByRole("button", { name: "Undo" })
      .click();
    await expect.poll(() => inStockNow(page, FLOUR)).toBe("2000");
  });
});

test.describe("the shopping list", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });

  test("asks for about what is missing, and buys it as an estimate", async ({
    page,
  }) => {
    await register(page, { chef: true });
    await count(page, FLOUR, "100");
    const cake = await recipe(page, "Cake", "2 cups all-purpose flour");
    await openRecipe(page, cake.id);
    await button(page, "Add to Shopping").tap();
    await expect(said(page, /^Added/)).toBeVisible();
    const bread = await recipe(page, "Bread", "300 g all-purpose flour");
    await call(page, "POST", "/shopping-list/recipes", {
      recipes: [{ recipe_id: bread.id, scale: "1" }],
    });
    await openShopping(page, (link) => link.tap());
    const title = "about 350 g all-purpose flour";
    await expect(details(page, title)).toBeVisible();
    await tick(page, title).tap();
    await inStock(page).tap();
    await expect(said(page, "Bought 1 thing")).toBeVisible();
    await expect.poll(() => inStockNow(page, FLOUR)).toBe("450");
    await place(page, "Stock").tap();
    await expect(page.getByRole("main")).toContainText("About 450 g");
  });

  test("near the weight it says to check, without an amount", async ({
    page,
  }) => {
    await register(page, { chef: true });
    await count(page, FLOUR, "250");
    const cake = await recipe(page, "Cake", "2 cups all-purpose flour");
    await openRecipe(page, cake.id);
    await expect(page.getByRole("main")).toContainText("Not sure");
    await button(page, "Add to Shopping").tap();
    await openShopping(page, (link) => link.tap());
    await expect(details(page, "all-purpose flour")).toBeVisible();
    await expect(page.getByText("Cake (check if you have it)")).toBeVisible();
  });
});

/** Saves that a cup of flour weighs 130 g only where a plan names “level”. */
const measure = (page: Page) =>
  call(page, "POST", "/measurements/evidence", {
    ...{ food: "All-purpose flour", food_id: FLOUR, context: "level" },
    ...{ convention: "us_customary", source: "Scale", certainty: "exact" },
    ...{ provenance: "measured", from_amount: { value: "1", unit: "cup" } },
    to_amount: { value: "130", unit: "g" },
  });

for (const way of ["keyboard", "touch"] as const)
  test.describe("by " + way, () => {
    test.use({
      viewport: way === "touch" ? SCREENS.phone : SCREENS.desktop,
      hasTouch: way === "touch",
    });
    const press = async (page: Page, control: Locator) => {
      if (way === "touch") return control.tap();
      await tabTo(page, control);
      await expectFocusShown(control);
      await page.keyboard.press("Enter");
    };

    test("a cook saves a measurement, and makes it count in every recipe", async ({
      page,
    }) => {
      await register(page, { chef: true });
      await count(page, FLOUR, "2000");
      const cake = await recipe(page, "Cake", "2 cups all-purpose flour");
      await openRecipe(page, cake.id);
      await openUnits(page);
      await deeper(page, "More settings").click();
      await deeper(page, "Food measurement evidence").click();
      const form = page.getByRole("group", { name: "New evidence" });
      await expect(form.getByLabel("Name in the plan")).toHaveCount(0);
      await form.getByLabel("Food", { exact: true }).fill("All-purpose flour");
      await form.getByLabel("Only in plans that name it").check();
      await form.getByLabel("Name in the plan").fill("level");
      await form.getByLabel("Source", { exact: true }).fill("Scale");
      for (const [side, amount, unit] of [
        ["From amount", "1", "cup"],
        ["To amount", "130", "g"],
      ]) {
        const part = form.getByRole("group", { name: side });
        await part.getByLabel("How much", { exact: true }).fill(amount);
        await part.getByLabel("Unit", { exact: true }).fill(unit);
      }
      await press(page, form.getByRole("button", { name: "Save evidence" }));
      const entry = page.getByText("Only in plans that name “level”");
      await expect(entry).toBeVisible();
      await press(
        page,
        page.getByRole("button", { name: /^Use in every recipe/ }),
      );
      await expect(
        page.getByText(
          "Your weight of All-purpose flour counts in every recipe now.",
        ),
      ).toBeVisible();
      await expect(entry).toHaveCount(0);
      await openRecipe(page, cake.id);
      const sheet = await openLine(page, "2 cups all-purpose flour");
      await sheet.getByLabel("Unit for all-purpose flour").selectOption("g");
      await expect(sheet.getByText("260 g", { exact: true })).toBeVisible();
      await expect(sheet).not.toContainText("about 2");
    });
  });

for (const [name, viewport, percent] of [
  ["390 px", SCREENS.phone, 100],
  ["390 px with 200% text", SCREENS.phone, 200],
  ["768 px", { width: 768, height: 1024 }, 100],
  ["1280 px", SCREENS.desktop, 100],
] as const)
  test(`every size, light and dark · ${name}`, async ({ page }) => {
    test.slow();
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const looks = async () => {
      if (percent === 200)
        await page.addStyleTag({ content: "html { font-size: 200%; }" });
      await expectNoSideways(page);
      await expectTouchable(page);
      await expectReadable(page);
    };
    await register(page, { chef: true });
    await count(page, FLOUR, "100");
    await measure(page);
    const cake = await recipe(page, "Cake", "2 cups all-purpose flour");
    await call(page, "POST", "/shopping-list/recipes", {
      recipes: [{ recipe_id: cake.id, scale: "1" }],
    });
    await openRecipe(page, cake.id);
    await openLine(page, "2 cups all-purpose flour");
    await deeper(page.getByRole("dialog"), /More$/).click();
    await looks();
    await page.keyboard.press("Escape");
    await openShopping(page);
    await looks();
    await openRecipe(page, cake.id);
    await openUnits(page);
    await deeper(page, "More settings").click();
    await deeper(page, "Food measurement evidence").click();
    await page.getByLabel("Only in plans that name it").check();
    await looks();
    await openRecipe(page, cake.id);
    await finish(page);
    await looks();
  });
