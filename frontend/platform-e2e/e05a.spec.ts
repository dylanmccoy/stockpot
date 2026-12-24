import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, type Browser, type Page } from "@playwright/test";
import { test, place, openLibrary } from "./fixtures";
import { pressEnter } from "./keyboard";

const phone = { viewport: { width: 390, height: 844 }, hasTouch: true };

/** Calls the API as the signed-in user, for the parts of a journey that are not under test. */
async function call(page: Page, method: string, path: string, body: object) {
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const response = await page.request.fetch("/api" + path, {
    method,
    data: { operation_id: randomUUID(), ...body },
    headers: { Authorization: "Bearer " + token },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as {
    id: string;
    revision_id: string;
    document: object;
  };
}

async function enter(page: Page, username: string, register: boolean) {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill("password123");
  if (register) await page.getByLabel("Registration code").fill("p01-fixture");
  await page
    .getByRole("button", { name: register ? "Register" : "Sign in" })
    .click();
  await page.getByRole("button", { name: "New recipe" }).waitFor();
}

const sauce = {
  title: "Sauce",
  ingredients: [
    {
      text: "30 g butter or oil",
      interpretation: {
        requirements: [
          {
            choices: [
              { food: "butter", amount: { value: "30", unit: "g" } },
              { food: "oil", amount: { value: "30", unit: "g" } },
            ],
          },
        ],
      },
    },
  ],
};

async function household(browser: Browser, page: Page) {
  const username = "meals_" + randomUUID().replaceAll("-", "").slice(0, 20);
  await enter(page, username, true);
  const recipes: Record<string, Awaited<ReturnType<typeof call>>> = {};
  for (const document of [
    { title: "Steak" },
    { title: "Mash" },
    { title: "Asparagus" },
    sauce,
  ])
    recipes[document.title] = await call(page, "POST", "/recipes", {
      document,
    });
  const context = await browser.newContext(phone);
  const other = await context.newPage();
  await enter(other, username, false);
  return { recipes, other, context };
}

const openMeals = async (page: Page) => place(page, "Meals").click();
const headings = (page: Page) =>
  page
    .getByRole("region", { name: "Meals" })
    .getByRole("heading", { level: 4 });
const shot = async (page: Page, name: string) => {
  mkdirSync("shots/e05a", { recursive: true });
  await page.screenshot({ path: `shots/e05a/${name}.png`, fullPage: true });
};
const noSideScroll = async (page: Page) =>
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);

test("a named dinner is built by keyboard, reopened by touch and varied without changing it", async ({
  page,
  browser,
}) => {
  const { recipes, other, context } = await household(browser, page);
  await openMeals(page);
  await pressEnter(page.getByRole("button", { name: "New meal" }));
  await page.getByLabel("Meal name").fill("Steak dinner");
  await page.getByLabel("Meal multiplier").fill("2");
  const picker = page.getByLabel("Add a dish");
  for (const title of ["Steak", "Asparagus"])
    await picker.selectOption(recipes[title].id);
  // The third dish is added from the keyboard alone.
  await picker.focus();
  await expect(picker).toBeFocused();
  await picker.press("m");
  await expect(headings(page)).toHaveText(["Steak", "Asparagus", "Mash"]);
  await picker.selectOption(recipes.Sauce.id);
  // Mash moves above asparagus by keyboard.
  const up = page.getByRole("button", { name: "Move up dish 3: Mash" });
  await up.focus();
  await expect(up).toBeFocused();
  expect(
    await up.evaluate((node) => getComputedStyle(node).outlineStyle),
  ).not.toBe("none");
  await pressEnter(up);
  await expect(headings(page)).toHaveText([
    "Steak",
    "Mash",
    "Asparagus",
    "Sauce",
  ]);
  await page.getByLabel("Factor for dish 2: Mash").fill("1.5");
  await expect(page.getByText("Effective factor 3×")).toBeVisible();
  await page
    .getByLabel("Choice for 30 g butter or oil in dish 4: Sauce")
    .selectOption({ label: "oil" });
  await expect(page.getByText("Ready to use.")).toBeVisible();
  await pressEnter(page.getByRole("button", { name: "Save meal" }));
  await expect(page.getByText("Meal saved.")).toBeVisible();
  await page.reload();
  await openMeals(page);
  await page.getByRole("button", { name: "Steak dinner (4 dishes)" }).click();
  await expect(headings(page)).toHaveText([
    "Steak",
    "Mash",
    "Asparagus",
    "Sauce",
  ]);

  // Device B reorders and omits without saving. Nothing saved changes.
  await openMeals(other);
  await other.getByRole("button", { name: "Steak dinner (4 dishes)" }).tap();
  await expect(headings(other)).toHaveText([
    "Steak",
    "Mash",
    "Asparagus",
    "Sauce",
  ]);
  await expect(
    other
      .getByLabel("Choice for 30 g butter or oil in dish 4: Sauce")
      .locator("option:checked"),
  ).toHaveText("oil");
  await noSideScroll(other);
  await shot(other, "saved-dinner-390");
  await other.getByRole("button", { name: "Move up dish 2: Mash" }).tap();
  await other.getByLabel("Include dish 3: Asparagus").tap();
  await expect(other.getByText("Omitted from this meal.")).toBeVisible();
  await expect(
    other.getByText("Not saved to the household · unsaved changes."),
  ).toBeVisible();
  await shot(other, "omitted-unsaved-390");
  await other.reload();
  await openMeals(other);
  await other.getByRole("button", { name: "Steak dinner (4 dishes)" }).tap();
  await expect(headings(other)).toHaveText([
    "Mash",
    "Steak",
    "Asparagus",
    "Sauce",
  ]);

  // Device A saves first, so B's save keeps its draft and shows both.
  await page
    .getByRole("button", { name: "Move down dish 3: Asparagus" })
    .click();
  await page.getByRole("button", { name: "Save meal" }).click();
  await expect(page.getByText("Meal saved.")).toBeVisible();
  await other.getByRole("button", { name: "Save meal" }).tap();
  await expect(
    other.getByRole("region", { name: "Saved version" }),
  ).toBeVisible();
  await expect(headings(other)).toHaveText([
    "Mash",
    "Steak",
    "Asparagus",
    "Sauce",
  ]);
  await noSideScroll(other);
  await shot(other, "conflict-390");
  await other.getByRole("button", { name: "Save as new meal" }).tap();
  await expect(other.getByText("Meal saved.")).toBeVisible();
  await other.getByRole("button", { name: "All meals" }).tap();
  await expect(
    other.getByRole("button", { name: "Steak dinner (4 dishes)" }),
  ).toHaveCount(2);

  // A whole meal by touch.
  await other.getByRole("button", { name: "New meal" }).tap();
  await other.getByLabel("Meal name").tap();
  await other.getByLabel("Meal name").fill("Lunch");
  await other.getByLabel("Add a dish").selectOption(recipes.Mash.id);
  await other.getByRole("button", { name: "Save meal" }).tap();
  await expect(other.getByText("Meal saved.")).toBeVisible();
  await context.close();
});

test("changed and archived dishes are repaired, and an unstorable one-off says so", async ({
  page,
  browser,
}) => {
  const { recipes, context } = await household(browser, page);
  await context.close();
  await page.setViewportSize({ width: 390, height: 844 });
  const dish = (title: string) => ({
    recipe_id: recipes[title].id,
    revision_id: recipes[title].revision_id,
  });
  await call(page, "POST", "/meals", {
    name: "Sunday",
    multiplier: "1",
    dishes: [dish("Mash"), dish("Sauce")],
  });
  await call(page, "PUT", "/recipes/" + recipes.Mash.id, {
    base_revision: recipes.Mash.revision_id,
    document: { ...recipes.Mash.document, title: "Smooth mash" },
  });
  await call(page, "POST", `/recipes/${recipes.Sauce.id}/archive`, {
    base_revision: recipes.Sauce.revision_id,
  });

  await openMeals(page);
  await page.getByRole("button", { name: "Sunday (2 dishes)" }).click();
  await expect(
    page.getByText(/dish 1: Smooth mash needs its changes reviewed/),
  ).toBeVisible();
  await expect(page.getByText("Archived recipe.")).toBeVisible();
  await noSideScroll(page);
  await shot(page, "changed-archived-390");
  await pressEnter(
    page.getByRole("button", { name: "Review changes to dish 1: Smooth mash" }),
  );
  await pressEnter(
    page.getByRole("button", {
      name: "Use current revision for dish 1: Smooth mash",
    }),
  );
  await expect(page.getByText(/needs its changes reviewed/)).toHaveCount(0);
  await page.getByLabel("Include dish 2: Sauce").click();
  await expect(page.getByText("Ready to use.")).toBeVisible();
  await page.getByLabel("Include dish 2: Sauce").click();
  await pressEnter(
    page.getByRole("button", { name: "Unarchive recipe for dish 2: Sauce" }),
  );
  await expect(page.getByText("Ready to use.")).toBeVisible();

  // A tab that cannot store a one-off says so, and nothing is saved.
  await page.getByRole("button", { name: "All meals" }).click();
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new Error("full");
    };
  });
  await page.getByRole("button", { name: "New meal" }).click();
  await page.getByLabel("Add a dish").selectOption(recipes.Steak.id);
  await expect(page.getByText(/This tab cannot keep a copy/)).toBeVisible();
  await noSideScroll(page);
  await shot(page, "unstored-390");
  await page.getByRole("button", { name: "All meals" }).click();
  await expect(page.getByRole("button", { name: /dishes?\)/ })).toHaveCount(1);
});

test("a one-off survives reload and leaves with sign-out", async ({
  page,
  browser,
}) => {
  const { recipes, context } = await household(browser, page);
  await context.close();
  await openMeals(page);
  await page.getByRole("button", { name: "New meal" }).click();
  await page.getByLabel("Add a dish").selectOption(recipes.Steak.id);
  await expect(headings(page)).toHaveText(["Steak"]);
  await page.reload();
  await expect(headings(page)).toHaveText(["Steak"]);
  await openLibrary(page);
  await openMeals(page);
  await expect(headings(page)).toHaveText(["Steak"]);
  await page.getByRole("button", { name: "All meals" }).click();
  await expect(page.getByText("No saved meals.")).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByLabel("Username").waitFor();
  expect(await page.evaluate(() => Object.keys(sessionStorage))).toEqual([]);
});
