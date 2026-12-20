import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

async function newRecipe(page: Page, title: string, step: string) {
  await page.getByRole("button", { name: "New recipe" }).press("Enter");
  await page.getByLabel("Title").fill(title);
  await page.getByRole("button", { name: "Add step" }).press("Enter");
  await page.getByLabel("Step 1", { exact: true }).fill(step);
}

async function save(page: Page, title: string) {
  await page.getByRole("button", { name: "Save recipe" }).press("Enter");
  await expect(page.getByRole("heading", { name: title, level: 2 })).toBeVisible();
}

async function reopen(page: Page, title: string) {
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).press("Enter");
  await page.getByRole("button", { name: title, exact: true }).press("Enter");
  await expect(page.getByRole("heading", { name: title, level: 2 })).toBeVisible();
}

test("a linked child output is reviewed again after the child changes", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("e04a1_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).press("Enter");
  await expect(page.getByRole("button", { name: "New recipe" })).toBeEnabled();

  await newRecipe(page, "Tomato sauce", "Simmer briefly.");
  await page.getByRole("button", { name: "Add output" }).press("Enter");
  await page.getByLabel("Output label").fill("Red sauce");
  await page.getByLabel("Yield amount").fill("400");
  await page.getByLabel("Yield unit").fill("g");
  await save(page, "Tomato sauce");

  // The open recipe replaces the library controls until the page reloads.
  await page.reload();
  await newRecipe(page, "Lasagna", "Layer the pasta.");
  await page.getByRole("button", { name: "Link a saved recipe" }).press("Enter");
  // The pickers work from the keyboard: an arrow key moves past the placeholder.
  for (const picker of ["Recipe to link", "Output to use"]) {
    await expect(page.getByLabel(picker)).toContainText(picker === "Recipe to link" ? "Tomato sauce" : "Red sauce");
    await page.getByLabel(picker).focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByLabel(picker)).not.toHaveValue("");
  }
  await page.getByRole("button", { name: "Add link" }).press("Enter");
  await page.getByLabel("Required amount").fill("100");
  await save(page, "Lasagna");
  const links = page.getByRole("region", { name: "Outputs and linked recipes" });
  await expect(links).toContainText("100 g of Tomato sauce · Red sauce");

  await links.getByRole("button", { name: "Open Tomato sauce" }).press("Enter");
  // A key press does not wait for the child to load and the controls to re-enable.
  await expect(page.getByRole("heading", { name: "Tomato sauce", level: 2 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit recipe" })).toBeEnabled();
  await page.getByRole("button", { name: "Edit recipe" }).press("Enter");
  await expect(page.getByText("Linked by Lasagna.")).toBeVisible();
  await page.getByRole("textbox", { name: "Step 1", exact: true }).fill("Simmer for an hour.");
  await page.getByLabel("Yield amount").fill("800");
  await save(page, "Tomato sauce");

  await reopen(page, "Lasagna");
  await expect(page.getByText("Revision 1", { exact: true })).toBeVisible();
  await expect(links).toContainText("Changed since last review");
  const before = page.getByRole("region", { name: "Last reviewed revision" });
  const after = page.getByRole("region", { name: "Current revision" });
  await expect(before).toContainText("Simmer briefly.");
  await expect(before).toContainText("400 g");
  await expect(after).toContainText("Simmer for an hour.");
  await expect(after).toContainText("800 g");
  // Both revisions are readable on a phone without sideways scrolling.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.getByRole("button", { name: "Edit recipe" }).press("Enter");
  await page.getByRole("button", { name: "Use current revision" }).press("Enter");
  await save(page, "Lasagna");
  await reopen(page, "Lasagna");
  await expect(page.getByText("Revision 2", { exact: true })).toBeVisible();
  await expect(links).not.toContainText("Changed since last review");
});
