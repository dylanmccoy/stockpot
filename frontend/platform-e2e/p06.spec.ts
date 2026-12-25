import { expect, type Locator, type Page } from "@playwright/test";
import {
  openRarer,
  SCREENS,
  register,
  test,
  openLibrary,
  openMore,
} from "./fixtures";
import { pressEnter } from "./keyboard";

/** Archives the recipe on its history page, which stays open. */
async function archive(
  page: Page,
  press = (control: Locator) => control.click(),
) {
  await press(page.getByRole("button", { name: "Archive" }));
  await press(
    page.getByRole("dialog").getByRole("button", { name: "Archive" }),
  );
  await page.getByRole("button", { name: "Unarchive" }).waitFor();
}

const keepHistory = async ({ signedInPage: page }: { signedInPage: Page }) => {
  await page.getByRole("button", { name: "New recipe" }).click();
  await page.getByLabel("Title").fill("History soup");
  await page.getByLabel("Ingredient 1").count(); // Add a line before editing it.
  await page.getByRole("button", { name: "Add ingredient" }).click();
  await page.getByLabel("Ingredient 1").fill("1 cup salt");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByText("Revision 1")).toBeVisible();
  await page.getByRole("button", { name: "Edit recipe" }).click();
  await page.getByLabel("Ingredient 1").fill("2 cup salt");
  await openRarer(page);
  await page.getByLabel("Revision reason").fill("More servings");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await page.getByRole("button", { name: "History and lifecycle" }).click();
  // It starts with the version before the newest one.
  await page.getByRole("button", { name: "Compare" }).click();
  await expect(
    page.getByRole("region", { name: "What changed" }),
  ).toContainText("“1 cup salt” became “2 cup salt”");
  await page.getByRole("button", { name: "Bring back version 1" }).click();
  await page.getByLabel("Why (optional)").fill("Less salt");
  await page.getByRole("button", { name: "Bring back", exact: true }).click();
  await expect(page.getByText("Version 1 is back")).toBeVisible();
  await expect(page.getByText("Revision 3")).toBeVisible();
  await page.getByRole("button", { name: "History and lifecycle" }).click();
  await page
    .getByRole("button", { name: "Make a variant from version 1" })
    .click();
  await page.getByLabel("Its name").fill("Soup variant");
  await page
    .getByRole("button", { name: "Make a variant", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Soup variant" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "History and lifecycle" }).click();
  await archive(page);
  await openLibrary(page);
  await expect(page.getByRole("button", { name: "Soup variant" })).toHaveCount(
    0,
  );
  await openMore(page);
  await page.getByLabel("Show archived recipes").check();
  await page
    .getByRole("region", { name: "Archived recipes" })
    .getByRole("link", { name: "Soup variant (archived)" })
    .click();
  await page.getByRole("button", { name: "History and lifecycle" }).click();
  const restored = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/unarchive"),
  );
  await page.getByRole("button", { name: "Unarchive" }).click();
  expect((await restored).ok()).toBeTruthy();
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: "Soup variant" }).click();
  await expect(
    page.getByRole("heading", { name: "Soup variant" }),
  ).toBeVisible();
};
for (const [screen, viewport] of Object.entries(SCREENS))
  test.describe(screen, () => {
    test.use({ viewport });
    test("history, independent variants and reversible archive", keepHistory);
  });

test("phone keyboard archive preview and confirmed removal", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await register(page);
  await page.getByRole("button", { name: "New recipe" }).click();
  await page.getByLabel("Title").fill("Temporary soup");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await page.getByRole("button", { name: "History and lifecycle" }).click();
  await archive(page, pressEnter);
  const remove = page.getByRole("button", { name: "Remove for good" });
  await expect(remove).toBeDisabled();
  await page.getByLabel("I know that this cannot be undone").check();
  await remove.click();
  await expect(
    page.getByRole("heading", { name: "Recipes", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Temporary soup" }),
  ).toHaveCount(0);
});
