import { expect, test } from "@playwright/test";

test("public URL review, duplicate choices and reload without AI", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("url_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).press("Enter");
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page.getByLabel("Public recipe URL").fill("https://recipes.example/blocked");
  await page.getByRole("button", { name: "Fetch URL for review" }).press("Enter");
  await expect(page.getByRole("alert")).toContainText("Paste");
  await page.getByLabel("Public recipe URL").fill("https://recipes.example/soup");
  await page.getByRole("button", { name: "Fetch URL for review" }).press("Enter");
  await expect(page.getByLabel("Reviewed title")).toHaveValue("Soup");
  await page.getByLabel("Ingredient 1").fill("Sea salt");
  await page.getByRole("button", { name: "Approve and save recipe" }).press("Enter");
  await expect(page.getByText("Status · approved")).toBeVisible();
  await page.getByRole("button", { name: "Back to library" }).click();
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).press("Enter");
  await page.getByRole("button", { name: "Soup", exact: true }).press("Enter");
  await expect(page.getByText("Sea salt")).toBeVisible();
  await expect(page.getByText("Simmer")).toBeVisible();
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page.getByLabel("Public recipe URL").fill("https://recipes.example/soup");
  await page.getByRole("button", { name: "Fetch URL for review" }).press("Enter");
  await expect(page.getByRole("region", { name: "Previously imported source" })).toBeVisible();
  await page.getByRole("button", { name: /Open existing import Soup/ }).press("Enter");
  await expect(page.getByText("Status · approved")).toBeVisible();
  await page.getByRole("button", { name: "Saved imports" }).click();
  await page.getByRole("button", { name: "Back to library" }).click();
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page.getByLabel("Public recipe URL").fill("https://recipes.example/soup");
  await page.getByRole("button", { name: "Fetch URL for review" }).press("Enter");
  await page.getByRole("button", { name: "Recheck source" }).press("Enter");
  await expect(page.getByRole("region", { name: "Previous source review" })).toContainText("Sea salt");
  await expect(page.getByLabel("Reviewed title")).toHaveValue("Soup");
  await page.getByRole("button", { name: "Reject import" }).press("Enter");
  await page.getByRole("button", { name: "Back to library" }).click();
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page.getByLabel("Public recipe URL").fill("https://recipes.example/soup");
  await page.getByRole("button", { name: "Fetch URL for review" }).press("Enter");
  await page.getByRole("button", { name: "Import intentional copy" }).press("Enter");
  await page.getByRole("button", { name: "Approve and save recipe" }).press("Enter");
  await expect(page.getByText("Status · approved")).toBeVisible();
  const recipes = await page.evaluate(async () => {
    const response = await fetch("/api/recipes", {
      headers: { Authorization: "Bearer " + sessionStorage.getItem("platform-token") },
    });
    return response.json();
  });
  expect(recipes.map((r: { document: { ingredients: Array<{ text: string }> } }) =>
    r.document.ingredients[0].text).sort()).toEqual(["Salt", "Sea salt"]);
  expect(recipes.every((r: { source_import_id?: string }) => !!r.source_import_id)).toBe(true);
});
