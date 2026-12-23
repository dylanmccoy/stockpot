import { expect, type Page } from "@playwright/test";

/**
 * Wait until a recipe page that was just opened stops moving.
 *
 * The page keeps its controls back until the replies it asked for on arrival are in, for at
 * most two seconds (F02-D1). This also waits for a reply that takes longer, since a journey
 * should read what the page ends up saying.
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

/** Wait until kitchen view is open with its saved settings. Until then only the way out is there. */
export async function settingsLoaded(page: Page) {
  await expect(
    page.getByRole("button", { name: "Exit kitchen view" }),
  ).toBeVisible();
  await expect(page.getByText("Loading your settings…")).toHaveCount(0);
}
