import { expect, type Locator, type Page } from "@playwright/test";
import { tabToken } from "./fixtures";

/**
 * Wait until a recipe page that was just opened stops moving.
 *
 * The page keeps its controls back until the replies it asked for on arrival are in, for at
 * most two seconds (F02-D1). This also waits for a saved view, cooking plan or linked recipe
 * that takes longer. The page says nothing about a slower saved diagram layout, personal units,
 * source refresh or image source, so a journey that has one of those waits for it itself.
 */
export async function recipeLoaded(page: Page) {
  await expect(
    page.getByRole("button", { name: "More actions" }),
  ).toBeVisible();
  await expect(page.getByText("Looking at what you have…")).toHaveCount(0);
  await expect(page.getByText("Loading your saved view…")).toHaveCount(0);
  await expect(
    page.getByText("Loading your cooking plan for print…"),
  ).toHaveCount(0);
  await expect(page.getByText("Working out the linked recipes…")).toHaveCount(
    0,
  );
  await expect(
    page.locator('[aria-label="Outputs and linked recipes"][aria-busy="true"]'),
  ).toHaveCount(0);
}

/** Chooses something in the “…” menu of a recipe. */
export async function fromMenu(
  page: Page,
  name: string,
  press = (control: Locator) => control.click(),
) {
  await press(page.getByRole("button", { name: "More actions" }));
  await press(page.getByRole("menuitem", { name, exact: true }));
}

/** Opens everything about one ingredient line of a recipe, such as its food and other units. */
export async function openLine(
  page: Page,
  text: string,
  press = (control: Locator) => control.click(),
) {
  await press(
    page
      .getByRole("region", { name: "Ingredients" })
      .getByRole("button", { name: text }),
  );
  const sheet = page.getByRole("dialog", { name: text });
  await expect(sheet).toBeVisible();
  return sheet;
}

/** The title of something that is one level deeper. A press on it shows what it holds. */
export const deeper = (part: Page | Locator, title: string | RegExp) =>
  part.locator("summary").filter({ hasText: title });

/** Opens the units of the whole recipe from the menu of its page. */
export async function openUnits(
  page: Page,
  press = (control: Locator) => control.click(),
) {
  await recipeLoaded(page);
  await fromMenu(page, "Units and measurements", press);
}

/** Wait until kitchen view is open with its saved settings. */
export async function settingsLoaded(page: Page) {
  await expect(
    page.getByRole("button", { name: "Exit kitchen view" }),
  ).toBeVisible();
  await expect(page.getByText("Loading your settings…")).toHaveCount(0);
}

/** A recipe page is open, not its editor, and the server has this number of its last revision. */
export async function expectRevision(page: Page, number: number) {
  await expect(page).toHaveURL(/\/recipes\/[0-9a-f-]{36}$/);
  // A sheet over the page hides its roles.
  await expect(page.getByLabel("More actions", { exact: true })).toBeVisible();
  const headers = { Authorization: "Bearer " + (await tabToken(page)) };
  const address = "/api" + new URL(page.url()).pathname;
  await expect
    .poll(async () => {
      const reply = await page.request.get(address, { headers });
      return ((await reply.json()) as { number: number }).number;
    })
    .toBe(number);
}

/** The page of a recipe is open, and its menu lets the cook edit it. */
export async function expectCanEdit(page: Page) {
  await recipeLoaded(page);
  const menu = page.getByRole("button", { name: "More actions" });
  await menu.click();
  await expect(
    page.getByRole("menuitem", { name: "Edit recipe" }),
  ).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
}

/** Opens “Change what I use” from the “…” menu of a recipe, with its choices loaded. */
export async function openChoices(
  page: Page,
  press = (control: Locator) => control.click(),
) {
  await recipeLoaded(page);
  await fromMenu(page, "Change what I use", press);
  const section = page.getByRole("group", { name: "Change what I use" });
  await expect(
    section.getByRole("region", { name: "Ingredients to use" }),
  ).toBeVisible();
  return section;
}

/** Saves the choices for Cook, and waits until that is confirmed. */
export async function saveChoices(
  section: Locator,
  press = (control: Locator) => control.click(),
) {
  await press(section.getByRole("button", { name: "Save", exact: true }));
  await expect(
    section.getByText("Saved as your cooking plan for this recipe"),
  ).toBeVisible();
}
