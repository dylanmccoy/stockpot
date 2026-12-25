import { expect, type Locator, type Page } from "@playwright/test";
import { test, openLibrary } from "./fixtures";
import { pressEnter } from "./keyboard";
import { openLine, recipeLoaded } from "./loaded";

const LEMON = "🍋 2 cups flour, sifted twice";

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
        title: "P22B bake",
        ingredients: [{ text: line }],
        steps: [{ text: "Mix." }],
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
  await page.getByRole("button", { name: "P22B bake" }).click();
  await recipeLoaded(page);
  await openLine(page, line);
}

const panelFor = (page: Page, line: string) =>
  page.getByRole("region", { name: "Measurement of " + line });
const toggle = (page: Page, line: string) =>
  page.getByRole("button", { name: "Review measurement: " + line });

/** Opens the panel, asks for a review and waits for its answer. */
async function review(page: Page, line: string) {
  await toggle(page, line).click();
  const panel = panelFor(page, line);
  await panel
    .getByRole("button", { name: "Review with local AI: " + line })
    .click();
  await expect(panel.getByText("Review complete.")).toBeVisible({
    timeout: 15_000,
  });
  return panel;
}

async function tickAll(panel: Locator) {
  for (const name of ["Amount “2”", "Unit “cups”", "Food “flour”"])
    await panel.getByRole("checkbox", { name }).check();
}

test("review and approve parts", async ({ signedInPage: page }) => {
  await openRecipe(page, LEMON);
  await toggle(page, LEMON).click();
  const panel = panelFor(page, LEMON);
  await expect(
    panel.getByText("Sends this line to the local AI queue"),
  ).toBeVisible();
  await panel
    .getByRole("button", { name: "Review with local AI: " + LEMON })
    .click();
  await expect(panel.getByText("Review complete.")).toBeVisible({
    timeout: 15_000,
  });
  await reopen(page, LEMON);
  await toggle(page, LEMON).click();
  await expect(panel.locator("mark")).toHaveText([
    "🍋",
    "2",
    "cups",
    "flour",
    "sifted twice",
  ]);
  await expect(
    panel.getByRole("listitem").filter({ hasText: "Other “🍋”" }),
  ).toContainText("This wording is not known.");
  await tickAll(panel);
  const confirm = panel.getByRole("group", {
    name: "Confirm the measurement for " + LEMON,
  });
  await expect(confirm).toContainText("Line: “" + LEMON + "”");
  await expect(confirm).toContainText("Parts: “2”, “cups”, “flour”");
  await confirm
    .getByRole("button", { name: "Approve selected parts of " + LEMON })
    .click();
  await expect(page.getByText("Revision 2")).toBeVisible();
  await reopen(page, LEMON);
  await expect(page.getByText("Revision 2")).toBeVisible();
  await expect(
    page.getByText(/^A part of this line is not counted: /),
  ).toBeVisible();
  await expect(page.getByRole("dialog", { name: LEMON })).toBeVisible();
});

test("retry one part", async ({ signedInPage: page }) => {
  const line = "2 cups flour, sifted twice";
  await openRecipe(page, line);
  const panel = await review(page, line);
  await expect(
    panel.getByRole("listitem").filter({ hasText: "Amount “2”" }),
  ).toContainText("The line says 2, not 3.");
  await expect(
    panel.getByRole("checkbox", { name: "Unit “cups”" }),
  ).toBeVisible();
  await panel
    .getByRole("button", { name: "Retry this part: Amount “2”" })
    .click();
  await expect(panel.getByRole("checkbox", { name: "Amount “2”" })).toBeVisible(
    { timeout: 15_000 },
  );
  await expect(
    panel.getByRole("checkbox", { name: "Unit “cups”" }),
  ).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Rejected" })).toHaveCount(0);
});

test("edit by hand", async ({ signedInPage: page }) => {
  const line = "2 glugs milk";
  await openRecipe(page, line);
  const panel = await review(page, line);
  await expect(
    panel.getByRole("listitem").filter({ hasText: "Unit “glugs”" }),
  ).toContainText("This wording is not known.");
  await expect(
    panel.getByText("Kept on this computer as an unverified example."),
  ).toBeVisible();
  await panel
    .getByRole("button", { name: "Edit in the ingredient editor: " + line })
    .click();
  await page
    .getByRole("textbox", { name: "Ingredient 1", exact: true })
    .fill("2 cups milk");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByText("Revision 2")).toBeVisible();
  await expect(page.getByText("2 cups milk").first()).toBeVisible();
});

test("two devices", async ({ signedInPage: page }) => {
  const { headers, recipe } = await openRecipe(page, LEMON);
  const panel = await review(page, LEMON);
  await tickAll(panel);
  const edited = await page.request.put("/api/recipes/" + recipe.id, {
    headers,
    data: {
      operation_id: "device-b",
      base_revision: recipe.revision_id,
      document: {
        ...recipe.document,
        steps: [...recipe.document.steps, { text: "Bake." }],
      },
    },
  });
  expect(edited.status()).toBe(200);
  await panel
    .getByRole("button", { name: "Approve selected parts of " + LEMON })
    .click();
  await expect(panel.getByRole("alert")).toContainText("This recipe changed.");
  await expect(
    panel.getByRole("checkbox", { name: "Food “flour”" }),
  ).toBeChecked();
  await panel
    .getByRole("button", { name: "Load the latest recipe for " + LEMON })
    .click();
  await expect(page.getByText("Revision 2")).toBeVisible();
  await toggle(page, LEMON).click();
  await expect(
    panel.getByText("The recipe changed since this review."),
  ).toBeVisible();
});

test("by keyboard", async ({ signedInPage: page }) => {
  await openRecipe(page, LEMON);
  const open = toggle(page, LEMON);
  await pressEnter(open);
  const panel = panelFor(page, LEMON);
  const ask = panel.getByRole("button", {
    name: "Review with local AI: " + LEMON,
  });
  await expect(ask).toBeEnabled();
  await expect(open).toBeFocused();
  /** Tab forward to a control, as a keyboard user would. */
  const tabTo = async (target: Locator) => {
    for (let presses = 0; presses < 60; presses++) {
      await page.keyboard.press("Tab");
      if (
        await target.evaluate((element) => element === document.activeElement)
      )
        break;
    }
    await expect(target).toBeFocused();
    const outline = await page.evaluate(
      () => getComputedStyle(document.activeElement!).outlineStyle,
    );
    expect(outline).not.toBe("none");
  };
  await tabTo(ask);
  await pressEnter(ask);
  await expect(panel.getByText("Review complete.")).toBeVisible({
    timeout: 15_000,
  });
  await open.focus();
  for (const name of ["Amount “2”", "Unit “cups”", "Food “flour”"]) {
    const box = panel.getByRole("checkbox", { name });
    await tabTo(box);
    await page.keyboard.press("Space");
    await expect(box).toBeChecked();
  }
  const approve = panel.getByRole("button", {
    name: "Approve selected parts of " + LEMON,
  });
  await tabTo(approve);
  await pressEnter(approve);
  await expect(page.getByText("Revision 2")).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("by touch at 390 px", async ({ signedInPage: page }) => {
    await openRecipe(page, LEMON);
    const fits = () =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      );
    await toggle(page, LEMON).tap();
    const panel = panelFor(page, LEMON);
    await panel
      .getByRole("button", { name: "Review with local AI: " + LEMON })
      .tap();
    await expect(panel.getByText("Review complete.")).toBeVisible({
      timeout: 15_000,
    });
    expect(await fits()).toBeTruthy();
    for (const name of ["Amount “2”", "Unit “cups”", "Food “flour”"])
      await panel.getByRole("checkbox", { name }).tap();
    expect(await fits()).toBeTruthy();
    await page.screenshot({
      path: "shots/p22b-390-review.png",
      fullPage: true,
    });
    await panel
      .getByRole("button", { name: "Approve selected parts of " + LEMON })
      .tap();
    await expect(page.getByText("Revision 2")).toBeVisible();
    expect(await fits()).toBeTruthy();
  });
});
