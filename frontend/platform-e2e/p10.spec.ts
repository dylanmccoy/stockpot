import { expect, test } from "@playwright/test";
import { pressEnter } from "./keyboard";
import { devMode, openLibrary } from "./fixtures";

test("review ingredient fields, preserve wording and reopen on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p10_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await devMode(page);
  await page.getByRole("button", { name: "New recipe" }).click();
  await page.getByLabel("Title").fill("Butter toast");
  await page.getByRole("button", { name: "Add ingredient" }).click();
  await page.getByLabel("Ingredient 1").fill("100 g butter, divided");
  await pressEnter(page.getByRole("button", { name: "Review interpretation" }));
  await expect(page.getByLabel("Food", { exact: true })).toHaveValue("butter");
  await expect(page.getByLabel("Divided total")).toBeChecked();
  await page.getByLabel("Food", { exact: true }).fill("Unsalted butter");
  await page.getByRole("button", { name: "Apply interpretation" }).click();
  await page.getByRole("button", { name: "Save recipe" }).click();
  // The editor shows the same wording, so wait for the saved recipe before the reload.
  await expect(page.getByText("Revision 1")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "100 g butter, divided" }),
  ).toBeVisible();
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: "Butter toast" }).click();
  await page.getByRole("button", { name: "Edit recipe" }).click();
  await page.getByRole("button", { name: "Review interpretation" }).click();
  await expect(page.getByLabel("Food", { exact: true })).toHaveValue(
    "Unsalted butter",
  );
  await page.getByRole("button", { name: "Cancel review" }).click();
  await expect(page.getByLabel("Ingredient 1")).toHaveValue(
    "100 g butter, divided",
  );
});

test("review imported ingredients before approval and retain corrected fields", async ({
  page,
}) => {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p10import_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await devMode(page);
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page.getByLabel("Source format").selectOption("text/html");
  await page
    .getByLabel("Paste source")
    .fill(
      "<h1>Garlic soup</h1><h2>Ingredients</h2><ul><li>2 cloves garlic</li></ul><h2>Directions</h2><ol><li>Simmer</li></ol>",
    );
  await page.getByRole("button", { name: "Capture for review" }).click();
  await page.getByRole("button", { name: "Review interpretation" }).click();
  await page.getByLabel("Food", { exact: true }).fill("Fresh garlic");
  await page.getByRole("button", { name: "Approve and save recipe" }).click();
  await expect(page.getByRole("alert")).toContainText("Apply or cancel");
  await page.getByRole("button", { name: "Apply interpretation" }).click();
  await page.getByRole("button", { name: "Approve and save recipe" }).click();
  await expect(page.getByText("Status · approved")).toBeVisible();
  await page.getByRole("button", { name: "Back to library" }).click();
  await page.getByRole("button", { name: "Garlic soup" }).click();
  await page.getByRole("button", { name: "Edit recipe" }).click();
  await page.getByRole("button", { name: "Review interpretation" }).click();
  await expect(page.getByLabel("Food", { exact: true })).toHaveValue(
    "Fresh garlic",
  );
});

test("open reviews survive attempts to remove or move another new line", async ({
  page,
}) => {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p10rows_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await devMode(page);
  await page.getByRole("button", { name: "New recipe" }).click();
  await page.getByLabel("Title").fill("Soup");
  await page.getByRole("button", { name: "Add ingredient" }).click();
  await page.getByLabel("Ingredient 1").fill("1 cup water");
  await page.getByRole("button", { name: "Add ingredient" }).click();
  await page.getByLabel("Ingredient 2").fill("2 cloves garlic");
  await page
    .getByRole("button", { name: "Review interpretation" })
    .nth(1)
    .click();
  await page.getByLabel("Food", { exact: true }).fill("Fresh garlic");
  await page
    .getByRole("button", { name: "Remove", exact: true })
    .first()
    .click();
  await expect(page.getByRole("alert")).toContainText("Apply or cancel");
  await page.getByRole("button", { name: "Move up" }).last().click();
  await expect(page.getByLabel("Food", { exact: true })).toHaveValue(
    "Fresh garlic",
  );
  await page.getByRole("button", { name: "Apply interpretation" }).click();
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByText("Revision 1")).toBeVisible();
});
