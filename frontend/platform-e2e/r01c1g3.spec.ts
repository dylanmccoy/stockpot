import { expect, type Page } from "@playwright/test";
import { button, call } from "./dinners";
import { DEVICES, place, register, test } from "./fixtures";
import { recipeLoaded } from "./loaded";
import { inStock, inStockNow, openShopping, said, tick } from "./shopping";

// R01C1-G3 and R01C1-G4. What is done to a food at home, and its size, make no other food of it.

test.use({ viewport: DEVICES.phone, hasTouch: true, isMobile: true });

const recipe = (page: Page, title: string, ...lines: string[]) =>
  call<{ id: string }>(page, "POST", "/recipes", {
    document: {
      title,
      ingredients: lines.map((text) => ({ text })),
      steps: [{ text: "Cook." }],
    },
  });
const readiness = async (page: Page) =>
  Object.fromEntries(
    (
      await call<{ recipes: Array<{ title: string; status: string }> }>(
        page,
        "GET",
        "/recipe-summaries",
      )
    ).recipes.map(({ title, status }) => [title, status]),
  );

/** Puts what these lack on the shopping list, away from the screen under test. */
const list = (page: Page, ...recipes: Array<{ id: string }>) =>
  call(page, "POST", "/shopping-list/recipes", {
    recipes: recipes.map(({ id }) => ({ recipe_id: id, scale: "1" })),
  });

/** Cooks it from its page and takes from stock what Finish proposes. */
async function cook(page: Page, id: string) {
  await page.goto("/recipes/" + id);
  await recipeLoaded(page);
  await page.getByRole("button", { name: "Cook", exact: true }).tap();
  const finish = button(page, "Finish");
  // For a second after “Cook” turned into “Finish”, a press counts as a second one of “Cook”.
  await expect(async () => {
    if (await finish.count()) await finish.tap();
    await expect(button(page, "Done")).toBeEnabled({ timeout: 1000 });
  }).toPass();
  await expect(page.getByRole("main")).not.toContainText("measuring");
  await button(page, "Done").tap();
}
const undo = (page: Page) =>
  page.getByRole("dialog").getByRole("button", { name: "Undo" }).first().tap();

test("an onion that was bought for one recipe is an onion for all", async ({
  page,
}) => {
  await register(page, { chef: true });
  const chopped = await recipe(page, "Chopped", "1 onion, chopped");
  const plain = await recipe(page, "Plain", "1 onion");
  const sliced = await recipe(page, "Sliced", "1 medium onion, sliced");
  await list(page, plain, sliced);
  await page.goto("/recipes/" + chopped.id);
  await recipeLoaded(page);
  await button(page, "Add to Shopping").tap();
  await expect(said(page, /^Added/)).toBeVisible();
  await openShopping(page, (link) => link.tap());
  await expect(page.getByRole("main")).not.toContainText("measuring");
  await tick(page, "3 onions").tap();
  await inStock(page).tap();
  await expect(said(page, "Bought 1 thing")).toBeVisible();

  await place(page, "Stock").tap();
  await expect(page.getByRole("main")).toContainText("Onion");
  await expect(page.getByRole("main")).not.toContainText("measuring");
  expect(await readiness(page)).toEqual({
    Chopped: "ready",
    Plain: "ready",
    Sliced: "ready",
  });
  await cook(page, chopped.id);
  await expect.poll(() => inStockNow(page, "food:onion")).toBe("2");
  await undo(page);
  await expect.poll(() => inStockNow(page, "food:onion")).toBe("3");
});

test("eggs of any size come out of one dozen", async ({ page }) => {
  await register(page, { chef: true });
  const two = await recipe(page, "Two", "2 large eggs");
  const three = await recipe(page, "Three", "3 large eggs, beaten");
  const one = await recipe(page, "One", "1 egg");
  await list(page, two, three, one);
  await openShopping(page, (link) => link.tap());
  await expect(tick(page, "6 eggs")).toBeVisible();

  await call(page, "POST", "/stock/change", {
    ...{ food_id: "food:egg", action: "recalibrate", version: 0 },
    ...{ amount: "12", unit: "unit", reason: "Physical count" },
  });
  expect(await readiness(page)).toEqual({
    One: "ready",
    Two: "ready",
    Three: "ready",
  });
  await cook(page, two.id);
  await expect.poll(() => inStockNow(page, "food:egg")).toBe("10");
  await undo(page);
  await expect.poll(() => inStockNow(page, "food:egg")).toBe("12");
});
