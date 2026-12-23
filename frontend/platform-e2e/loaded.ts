import { expect, type Page } from "@playwright/test";

/**
 * Wait until a recipe page that was just opened stops moving.
 *
 * The saved view, the cooking plan and the linked recipes arrive after the page and move
 * whatever is below them. A tap is a finger down, a finger up and then a click. A move in
 * between sends the click to another control (F02-G3), so load the page before tapping.
 *
 * The page says nothing while it loads the saved diagram layout, personal units, a waiting
 * source refresh or the image source. A journey that has one of those waits for it itself.
 */
export async function recipeLoaded(page: Page) {
  await expect(
    page.getByRole("button", { name: "History and lifecycle" }),
  ).toBeVisible();
  await expect(page.getByText("Loading your saved view…")).toHaveCount(0);
  await expect(
    page.getByText("Loading your cooking plan for print…"),
  ).toHaveCount(0);
  await expect(page.getByText("Working out the linked recipes…")).toHaveCount(
    0,
  );
  // A link gets its list of flags with the reply, even when the list is empty.
  await expect(
    page
      .getByRole("region", { name: "Outputs and linked recipes" })
      .locator(":scope > div")
      .filter({ hasNot: page.locator("ul") }),
  ).toHaveCount(0);
}

/** Wait until kitchen view is open with its saved settings. Until then a message sits above the page. */
export async function settingsLoaded(page: Page) {
  await expect(
    page.getByRole("button", { name: "Exit kitchen view" }),
  ).toBeVisible();
  await expect(page.getByText("Loading your settings…")).toHaveCount(0);
}
