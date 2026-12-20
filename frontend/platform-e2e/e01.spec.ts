import { expect, test } from "@playwright/test";

test("engineering actions save and reopen with prose and allocations", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("e01_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).press("Enter");
  // A key press, unlike a click, does not wait for registration to re-enable this.
  await expect(page.getByRole("button", { name: "New recipe" })).toBeEnabled();
  await page.getByRole("button", { name: "New recipe" }).press("Enter");
  await page.getByLabel("Title").fill("Pancakes");
  await page.getByRole("button", { name: "Add ingredient" }).press("Enter");
  await page.getByLabel("Ingredient 1", { exact: true }).fill("100 g flour");
  await page.getByRole("button", { name: "Add step" }).press("Enter");
  await page.getByLabel("Step 1", { exact: true }).fill("Mix flour.");
  await page.getByRole("button", { name: "Add engineering actions" }).press("Enter");
  await page.getByRole("button", { name: "Add total" }).press("Enter");
  await page.getByRole("combobox", { name: "Ingredient", exact: true }).selectOption({ label: "100 g flour" });
  await page.getByLabel("quantity", { exact: true }).fill("100");
  await page.getByRole("button", { name: "Add action" }).press("Enter");
  await page.getByLabel("Add input").selectOption("0");
  await page.getByLabel("Remainder").check();
  await page.getByLabel("Inline reference").fill("A");
  await page.getByLabel("Inline reference").press("Tab");
  await page.getByRole("button", { name: "Insert input reference in prose" }).press("Enter");
  await page.getByLabel("Complete graph").press("Space");
  await page.getByRole("button", { name: "Save recipe" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Pancakes" })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).press("Enter");
  await page.getByRole("button", { name: "Pancakes" }).press("Enter");
  await expect(page.getByLabel("Engineering actions")).toContainText("Mix flour. [A]");
  await expect(page.getByLabel("Engineering actions")).toContainText("100 g flour");
});
