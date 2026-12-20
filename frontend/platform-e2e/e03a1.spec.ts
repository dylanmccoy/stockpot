import { expect, test, type Page } from "@playwright/test";

async function register(page: Page) {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("e03a1_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).press("Enter");
  await expect(page.getByRole("button", { name: "New recipe" })).toBeEnabled();
}

async function addAction(page: Page, index: number, step: string, label: string) {
  await page.getByRole("button", { name: "Add action" }).press("Enter");
  await page.getByLabel("Prose step").nth(index).selectOption({ label: step });
  await page.getByLabel("label", { exact: true }).nth(index).fill(label);
  await page.getByLabel("Add input").nth(index).selectOption("0");
}

test("a cook reviews, resumes and approves a conversion on a phone by keyboard", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await register(page);
  await page.getByRole("button", { name: "New recipe" }).press("Enter");
  await page.getByLabel("Title").fill("Butter sauce");
  await page.getByRole("button", { name: "Add ingredient" }).press("Enter");
  await page.getByLabel("Ingredient 1", { exact: true }).fill("100 g butter");
  for (const [n, text] of ["Melt 60 g butter.", "Stir in the rest."].entries()) {
    await page.getByRole("button", { name: "Add step" }).press("Enter");
    await page.getByLabel("Step " + (n + 1), { exact: true }).fill(text);
  }
  await page.getByRole("button", { name: "Save recipe" }).press("Enter");
  await expect(page.getByText("Revision 1")).toBeVisible();

  await page.getByRole("button", { name: "Convert to engineering" }).press("Enter");
  await page.getByRole("button", { name: "Start conversion draft" }).press("Enter");
  await expect(page.getByRole("region", { name: "Source" })).toContainText("Melt 60 g butter.");
  await page.getByRole("button", { name: "Add total" }).press("Enter");
  await page.getByRole("combobox", { name: "Ingredient", exact: true }).selectOption({ label: "100 g butter" });
  await page.getByLabel("quantity", { exact: true }).fill("100");
  await addAction(page, 0, "Melt 60 g butter.", "Melt");
  await page.getByLabel("Quantity", { exact: true }).nth(0).fill("60");
  await addAction(page, 1, "Stir in the rest.", "Stir");
  await page.getByLabel("Remainder").nth(1).check();
  await page.getByRole("button", { name: "Save draft" }).press("Enter");
  await expect(page.getByText("Draft saved.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Before approval" })).toContainText("Tick Complete graph");

  await page.getByLabel("label", { exact: true }).nth(1).fill("Stir gently");
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).press("Enter");
  await page.getByRole("button", { name: "Butter sauce" }).press("Enter");
  await expect(page.getByLabel("Engineering actions")).toHaveCount(0);
  await page.getByRole("button", { name: "Convert to engineering" }).press("Enter");
  await expect(page.getByLabel("label", { exact: true }).nth(1)).toHaveValue("Stir gently");
  await page.getByLabel("Complete graph").press("Space");
  await page.getByRole("button", { name: "Save draft" }).press("Enter");
  await expect(page.getByRole("region", { name: "Resolved amounts" })).toContainText("remainder 40 g");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("conversion-phone.png"), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: testInfo.outputPath("conversion-desktop.png"), fullPage: true });

  await page.getByRole("button", { name: "Approve and save recipe" }).press("Enter");
  await expect(page.getByText("Revision 2")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).press("Enter");
  await page.getByRole("button", { name: "Butter sauce" }).press("Enter");
  await expect(page.getByLabel("Engineering actions")).toContainText("100 g butter (remainder)");

  // Removing a line in the recipe editor names the actions and allocations it would break.
  await page.getByRole("button", { name: "Edit recipe" }).press("Enter");
  const warned = page.waitForEvent("dialog").then(async dialog => { await dialog.dismiss(); return dialog.message(); });
  await page.getByRole("button", { name: "Remove", exact: true }).first().press("Enter");
  expect(await warned).toContain("Affected actions: Melt, Stir gently; allocations: Melt · 100 g butter, Stir gently · 100 g butter.");
});
