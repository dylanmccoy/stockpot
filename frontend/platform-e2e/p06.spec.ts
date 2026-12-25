import { expect, type Page } from "@playwright/test";
import {
  openRarer,
  SCREENS,
  register,
  test,
  openLibrary,
  openMore,
} from "./fixtures";
import { pressEnter } from "./keyboard";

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
  await page.getByLabel("Compare from").selectOption({ label: "Revision 1" });
  await page.getByRole("button", { name: "Compare revisions" }).click();
  await expect(page.getByLabel("Comparison")).toContainText("quantity");
  await page
    .getByLabel("Revision to use")
    .selectOption({ label: "Revision 1" });
  await page.getByRole("button", { name: "Restore selected revision" }).click();
  await expect(page.getByText("Revision 3")).toBeVisible();
  await page.getByRole("button", { name: "History and lifecycle" }).click();
  await page.getByLabel("Variant title").fill("Soup variant");
  await page.getByRole("button", { name: "Create variant" }).click();
  await expect(
    page.getByRole("heading", { name: "Soup variant" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "History and lifecycle" }).click();
  await page.getByRole("button", { name: "Archive recipe" }).click();
  await page.getByRole("button", { name: "Confirm archive" }).click();
  await page.getByRole("button", { name: "Library", exact: true }).click();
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
  await page.getByRole("button", { name: "Unarchive recipe" }).click();
  expect((await restored).ok()).toBeTruthy();
  // The page goes back to the recipe by itself, which would stop a reload that starts at once.
  await expect(page).not.toHaveURL(/history$/);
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
  await pressEnter(page.getByRole("button", { name: "Archive recipe" }));
  await page.getByRole("button", { name: "Confirm archive" }).click();
  await page.getByRole("button", { name: "History and lifecycle" }).click();
  await page.getByRole("button", { name: "Preview permanent removal" }).click();
  await expect(
    page.getByRole("button", { name: "Remove permanently" }),
  ).toBeDisabled();
  await page.getByLabel("Confirm permanent removal").check();
  await page.getByRole("button", { name: "Remove permanently" }).click();
  await expect(
    page.getByRole("heading", { name: "Recipes", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Temporary soup" }),
  ).toHaveCount(0);
});
