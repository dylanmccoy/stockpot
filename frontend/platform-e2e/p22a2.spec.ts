import { expect, type Locator, type Page } from "@playwright/test";
import { press } from "./dinners";
import { test, openLibrary } from "./fixtures";
import { openLine, recipeLoaded } from "./loaded";
import { expectNoSideways } from "./looks";

/** Saves a recipe holding the given ingredient line for the signed-in cook, and opens it. */
async function openRecipe(page: Page, line: string) {
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  const created = await page.request.post("/api/recipes", {
    headers,
    data: {
      operation_id: "recipe",
      document: {
        title: "P22A2 soup",
        ingredients: [{ text: line }],
        steps: [{ text: "Simmer." }],
      },
    },
  });
  expect(created.status()).toBe(201);
  const recipe = await created.json();
  await reopen(page, line);
  return { headers, recipe };
}

/** Opens the recipe and then everything about its line. */
async function reopen(page: Page, line: string) {
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: "P22A2 soup" }).click();
  await recipeLoaded(page);
  await openLine(page, line);
}

/** The POSTs the browser sends to the comparison routes. */
function comparisonWrites(page: Page) {
  const sent: string[] = [];
  page.on("request", (call) => {
    if (call.method() === "POST" && call.url().includes("food-proposals"))
      sent.push(call.url());
  });
  return sent;
}

const LINE = "1 cooking onion";
const RANKED = /^The local AI ranked these foods/;
const rank = (sheet: Locator, line = LINE) =>
  sheet.getByRole("button", { name: "Rank with local AI: " + line });
const food = (sheet: Page | Locator, name: string, line = LINE) =>
  sheet.getByRole("button", {
    name: new RegExp(`^Choose ${name}( \\(fresh\\))? for ${line}$`),
  });
/** The food that the line has, once the server confirmed it. */
const saved = (sheet: Locator, name: string) =>
  sheet.getByRole("link", { name, exact: true });

test("rank and choose", async ({ signedInPage: page }) => {
  const sent = comparisonWrites(page);
  await openRecipe(page, LINE);
  const sheet = page.getByRole("dialog", { name: LINE });
  await expect(rank(sheet)).toBeVisible();
  expect(sent).toEqual([]);

  const close = sheet.getByRole("button", { name: "Close" });
  await close.click();
  await page.getByRole("button", { name: "Kitchen view" }).click();
  await openLine(page, LINE);
  await expect(sheet.getByText("No food is chosen yet.")).toBeVisible();
  await expect(rank(sheet)).toHaveCount(0);
  await expect(food(sheet, "Yellow onion")).toHaveCount(0);
  await close.click();
  await page.getByRole("button", { name: "Exit kitchen view" }).click();
  await openLine(page, LINE);

  await rank(sheet).click();
  await expect(sheet.getByText(RANKED)).toBeVisible({ timeout: 15_000 });
  await reopen(page, LINE);
  await expect(sheet.getByText(RANKED)).toBeVisible();
  for (const [name, place] of [
    ["Yellow onion", "Ranked 1st"],
    ["White onion", "Ranked 2nd"],
    ["Red onion", "Ranked 3rd"],
    ["Onion", "Ranked 4th"],
  ])
    await expect(
      sheet
        .getByRole("listitem")
        .filter({ has: food(page, name) })
        .getByText(place),
    ).toBeVisible();
  await food(sheet, "Yellow onion").click();
  // Nobody can read how much “1 cooking” is, so this one still asks.
  await expect(saved(sheet, "Yellow onion")).toHaveCount(0);
  await sheet.getByRole("button", { name: "Save Yellow onion" }).click();
  await expect(saved(sheet, "Yellow onion")).toBeVisible();
  await expect(page.getByText("Revision 2")).toBeVisible();
  await reopen(page, LINE);
  await expect(saved(sheet, "Yellow onion")).toBeVisible();
  await expect(food(sheet, "Yellow onion")).toHaveCount(0);
});

test("late ranking", async ({ signedInPage: page }) => {
  const line = "1 onion, HOLD";
  const { headers, recipe } = await openRecipe(page, line);
  const sheet = page.getByRole("dialog", { name: line });
  await rank(sheet, line).click();
  await expect(sheet.getByText("The local AI is looking at it.")).toBeVisible({
    timeout: 15_000,
  });
  await food(sheet, "Red onion", line).click();
  await expect(saved(sheet, "Red onion")).toBeVisible();
  await reopen(page, line);
  await expect(saved(sheet, "Red onion")).toBeVisible();
  const list = await page.request.get(
    `/api/recipes/${recipe.id}/food-proposals`,
    { headers },
  );
  const [listed] = (await list.json()).proposals;
  const closed = await page.request.get("/api/food-proposals/" + listed.id, {
    headers,
  });
  const proposal = await closed.json();
  expect(proposal).toMatchObject({
    state: "approved",
    decision: { food_id: "food:red-onion", origin: "manual" },
  });
  expect(proposal.ranking.result).toBeNull();
});

test("two devices", async ({ signedInPage: page }) => {
  const { headers, recipe } = await openRecipe(page, LINE);
  const sheet = page.getByRole("dialog", { name: LINE });
  await food(sheet, "Yellow onion").click();
  const edited = await page.request.put("/api/recipes/" + recipe.id, {
    headers,
    data: {
      operation_id: "device-b",
      base_revision: recipe.revision_id,
      document: {
        ...recipe.document,
        title: "P22A2 soup",
        steps: [...recipe.document.steps, { text: "Serve." }],
      },
    },
  });
  expect(edited.status()).toBe(200);
  const save = sheet.getByRole("button", { name: "Save Yellow onion" });
  await save.click();
  await expect(sheet.getByRole("alert")).toContainText(
    "Someone else changed this recipe, so nothing was saved.",
  );
  await expect(page.getByText("Revision 2")).toBeVisible();
  // The food is still chosen. Their version has the same amount that nobody can read.
  await save.click();
  await expect(sheet.getByRole("alert")).toHaveCount(0);
  await save.click();
  await expect(saved(sheet, "Yellow onion")).toBeVisible();
  await expect(page.getByText("Revision 3")).toBeVisible();
});

test("by keyboard", async ({ signedInPage: page }) => {
  await openRecipe(page, LINE);
  const sheet = page.getByRole("dialog", { name: LINE });
  await press(page, rank(sheet));
  await expect(sheet.getByText(RANKED)).toBeVisible({ timeout: 15_000 });
  await press(page, food(sheet, "Red onion"));
  await press(page, sheet.getByRole("button", { name: "Save Red onion" }));
  await expect(saved(sheet, "Red onion")).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("by touch at 390 px", async ({ signedInPage: page }) => {
    await openRecipe(page, LINE);
    const sheet = page.getByRole("dialog", { name: LINE });
    await rank(sheet).tap();
    await expect(sheet.getByText(RANKED)).toBeVisible({ timeout: 15_000 });
    await expectNoSideways(page);
    await food(sheet, "Yellow onion").tap();
    const save = sheet.getByRole("button", { name: "Save Yellow onion" });
    await expect(save).toBeVisible();
    await expectNoSideways(page);
    await save.tap();
    await expect(saved(sheet, "Yellow onion")).toBeVisible();
    await expectNoSideways(page);
  });
});
