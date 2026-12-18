import { expect, test } from "@playwright/test";

test("capture, correct, resume and approve inert pasted HTML", async ({
  page,
}) => {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p02_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page.getByLabel("Source format").selectOption("text/html");
  await page
    .getByLabel("Paste source")
    .fill(
      "<script>window.evil=true</script><h1>Soup</h1><h2>Ingredients</h2><ul><li>Salt</li><li>Salt</li></ul><h2>Directions</h2><ol><li>Simmer</li></ol>",
    );
  await page.getByRole("button", { name: "Capture for review" }).click();
  await page.getByLabel("Ingredient 1").fill("Sea salt");
  await page.getByRole("button", { name: "Save review corrections" }).click();
  await expect(page.getByLabel("Ingredient 1")).toHaveValue("Sea salt");
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).click();
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page.getByRole("button", { name: "Load saved imports" }).click();
  await page.getByRole("button", { name: /Import .*review/ }).click();
  await expect(page.getByLabel("Ingredient 1")).toHaveValue("Sea salt");
  await page.getByText("Original source text").click();
  expect(await page.evaluate(() => "evil" in window)).toBe(false);
  await page.getByRole("button", { name: "Approve and save recipe" }).click();
  await expect(page.getByText("Status · approved")).toBeVisible();
  await page.getByRole("button", { name: "Back to library" }).click();
  await page.getByRole("button", { name: "Soup" }).click();
  await expect(page.getByText("Sea salt")).toBeVisible();
});
