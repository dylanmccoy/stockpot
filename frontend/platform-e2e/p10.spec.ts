import { expect } from "@playwright/test";
import { pressEnter } from "./keyboard";
import { openLibrary, test, register } from "./fixtures";
import { saveImport } from "./imports";
import { expectRevision, fromMenu } from "./loaded";

test("review ingredient fields, preserve wording and reopen on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await register(page);
  await page.getByRole("button", { name: "New recipe" }).click();
  await page.getByLabel("Title").fill("Butter toast");
  await page.getByRole("button", { name: "Add ingredient" }).click();
  await page.getByLabel("Ingredient 1").fill("100 g butter, divided");
  await pressEnter(
    page.getByRole("button", { name: "Details of 100 g butter, divided" }),
  );
  await expect(page.getByLabel("Food", { exact: true })).toHaveValue("butter");
  await expect(page.getByLabel("Divided between steps")).toBeChecked();
  await page.getByLabel("Food", { exact: true }).fill("Unsalted butter");
  await page.getByRole("button", { name: "Save recipe" }).click();
  // The editor shows the same wording, so wait for the saved recipe before the reload.
  await expectRevision(page, 1);
  await expect(
    page.getByRole("button", { name: "100 g butter, divided" }),
  ).toBeVisible();
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: "Butter toast" }).click();
  await fromMenu(page, "Edit recipe");
  await page
    .getByRole("button", { name: "Details of 100 g butter, divided" })
    .click();
  await expect(page.getByLabel("Food", { exact: true })).toHaveValue(
    "Unsalted butter",
  );
  await expect(page.getByLabel("Ingredient 1")).toHaveValue(
    "100 g butter, divided",
  );
});

test("review imported ingredients before approval and retain corrected fields", async ({
  page,
}) => {
  await register(page);
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page.getByLabel("Source format").selectOption("text/html");
  await page
    .getByLabel("Paste source")
    .fill(
      "<h1>Garlic soup</h1><h2>Ingredients</h2><ul><li>2 cloves garlic</li></ul><h2>Directions</h2><ol><li>Simmer</li></ol>",
    );
  await page.getByRole("button", { name: "Capture for review" }).click();
  await page.getByRole("button", { name: "Edit 2 cloves garlic" }).click();
  await page.getByRole("button", { name: "Review interpretation" }).click();
  await page.getByLabel("Food", { exact: true }).fill("Fresh garlic");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByRole("alert")).toContainText("Apply or cancel");
  await page.getByRole("button", { name: "Apply interpretation" }).click();
  await saveImport(page);
  await openLibrary(page);
  await page.getByRole("button", { name: "Garlic soup" }).click();
  await fromMenu(page, "Edit recipe");
  await page
    .getByRole("button", { name: "Details of 2 cloves garlic" })
    .click();
  await expect(page.getByLabel("Food", { exact: true })).toHaveValue(
    "Fresh garlic",
  );
});
