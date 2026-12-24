import { expect, type Page } from "@playwright/test";
import { button, call, fits, focusShows, press } from "./cooking";
import { register, SCREENS, test } from "./fixtures";
import { recipeLoaded } from "./loaded";

const shots = "shots/b02-";
const servings = (page: Page) => page.getByLabel("Servings", { exact: true });
const minutes = (page: Page) =>
  page.getByLabel("Total time (minutes)", { exact: true });

/** Saves a soup and opens it from the library. */
async function soup(page: Page, numbers: object = {}) {
  const saved = await call(page, "POST", "/recipes", {
    document: {
      title: "Soup",
      ingredients: [{ text: "1 onion" }],
      steps: [{ text: "Simmer" }],
      ...numbers,
    },
  });
  await openSoup(page);
  return saved;
}
async function openSoup(page: Page) {
  await page.reload();
  await button(page, "Load library").click();
  await page.getByRole("button", { name: "Soup", exact: true }).click();
  await recipeLoaded(page);
}
const stored = async (page: Page, id: string) => {
  const { document } = await call<{
    document: { servings: number | null; total_minutes: number | null };
  }>(page, "GET", "/recipes/" + id);
  return [document.servings, document.total_minutes];
};

test("fills and saves both numbers by keyboard, and history names the change", async ({
  signedInPage: page,
}) => {
  const { id } = await soup(page);
  await press(page, button(page, "Edit recipe"));
  await expect(servings(page)).toHaveValue("");
  await page.getByLabel("Title").focus();
  await page.keyboard.press("Tab");
  await expect(servings(page)).toBeFocused();
  expect(await focusShows(page)).toBe(true);
  await page.keyboard.type("4");
  await page.keyboard.press("Tab");
  await expect(minutes(page)).toBeFocused();
  expect(await focusShows(page)).toBe(true);
  await page.keyboard.type("90");
  await page.screenshot({ path: shots + "desktop.png" });
  await press(page, button(page, "Save recipe"));
  await recipeLoaded(page);
  expect(await stored(page, id)).toEqual([4, 90]);

  await openSoup(page);
  await button(page, "Edit recipe").click();
  await expect(servings(page)).toHaveValue("4");
  await expect(minutes(page)).toHaveValue("90");
  await button(page, "Cancel").click();
  await recipeLoaded(page);
  await button(page, "History and lifecycle").click();
  await page.getByText(/^Revision 2 by/).click();
  await expect(
    page.getByText("added Servings 4", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("added Total time 90 min", { exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: shots + "history.png" });
});

test("a conflict shows the other cook's numbers and keeps the typed one", async ({
  signedInPage: page,
}) => {
  const saved = await soup(page, { servings: 4, total_minutes: 30 });
  await button(page, "Edit recipe").click();
  await servings(page).fill("6");
  await call(page, "PUT", "/recipes/" + saved.id, {
    base_revision: saved.revision_id,
    document: { ...saved.document, servings: 8, total_minutes: 60 },
  });
  await button(page, "Save recipe").click();
  await expect(
    page.getByRole("region", { name: "Latest saved revision" }),
  ).toContainText("Servings: 8 · Total time: 60 min");
  await expect(servings(page)).toHaveValue("6");
  await page.screenshot({ path: shots + "conflict.png", fullPage: true });
  await button(page, "Keep my draft against this revision").click();
  await expect(minutes(page)).toHaveValue("60");
  await button(page, "Save recipe").click();
  await recipeLoaded(page);
  expect(await stored(page, saved.id)).toEqual([6, 60]);
});

test.describe("on a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });

  test("fills and saves both by touch at 390 px", async ({ page }) => {
    await register(page);
    const { id } = await soup(page);
    await button(page, "Edit recipe").tap();
    await servings(page).tap();
    // A value that cannot be saved is refused where it was typed.
    await page.keyboard.type("0");
    await button(page, "Save recipe").tap();
    await expect(servings(page)).toBeFocused();
    expect(
      await servings(page).evaluate((input: HTMLInputElement) =>
        input.checkValidity(),
      ),
    ).toBe(false);
    expect(await stored(page, id)).toEqual([null, null]);
    await servings(page).fill("4");
    await minutes(page).tap();
    await page.keyboard.type("90");
    await fits(page);
    await page.screenshot({ path: shots + "phone.png" });
    await button(page, "Save recipe").tap();
    await recipeLoaded(page);
    expect(await stored(page, id)).toEqual([4, 90]);
    await openSoup(page);
    await button(page, "Edit recipe").tap();
    await expect(servings(page)).toHaveValue("4");
    await expect(minutes(page)).toHaveValue("90");
  });
});
