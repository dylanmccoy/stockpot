import { expect, test } from "@playwright/test";

test("review independent cards and conflicting evidence on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("cards_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page.getByLabel("Source format").selectOption("text/html");
  await page.getByLabel("Paste source").fill(
    '<script type="application/ld+json">{"@type":"Recipe","name":"Bread","recipeIngredient":["Flour"],"recipeInstructions":["Bake at 375 degrees"]}</script>' +
    '<h1>Bread</h1><h2>Ingredients</h2><ul><li>Flour</li></ul><h2>Directions</h2><p>Bake at 350 degrees</p>' +
    '<h1>Soup</h1><h2>Ingredients</h2><ul><li>Water</li></ul><h2>Directions</h2><p>Simmer</p>'
  );
  await page.getByRole("button", { name: "Capture for review" }).click();
  await expect(page.getByRole("region", { name: "Conflicting source evidence" })).toContainText("375");
  await page.getByRole("button", { name: "Approve and save recipe" }).click();
  await expect(page.getByRole("alert")).toContainText("conflicting");
  await page.getByLabel("I reviewed the conflicting source evidence").check();
  await page.getByRole("button", { name: "Approve and save recipe" }).click();
  await expect(page.getByText("Status · approved")).toBeVisible();
  await page.getByRole("button", { name: "Soup", exact: true }).click();
  await expect(page.getByLabel("Reviewed title")).toHaveValue("Soup");
  await page.getByRole("button", { name: "Approve and save recipe" }).click();
  await expect(page.getByText("Status · approved")).toBeVisible();
  await page.getByRole("button", { name: "Back to library" }).click();
  await page.getByRole("button", { name: "Soup", exact: true }).click();
  await expect(page.getByText("Simmer")).toBeVisible();
});
