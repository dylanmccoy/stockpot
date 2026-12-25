import { expect, test } from "@playwright/test";
import { pressEnter } from "./keyboard";
import { devMode, openLibrary } from "./fixtures";

test("capture, correct, resume and approve inert pasted HTML", async ({
  page,
}) => {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p02_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await devMode(page);
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page.getByLabel("Source format").selectOption("text/html");
  await page
    .getByLabel("Paste source")
    .fill(
      "<script>window.evil=true</script><h1>Soup</h1><h2>Ingredients</h2><ul><li>Salt</li><li>Salt</li></ul><h2>Directions</h2><ol><li>Simmer</li></ol>",
    );
  await page
    .getByLabel("Origin URL (optional)")
    .fill("https://example.com/寿司");
  await page.getByRole("button", { name: "Capture for review" }).click();
  await expect(
    page.getByText("Origin · https://example.com/%E5%AF%BF%E5%8F%B8"),
  ).toBeVisible();
  await page.getByLabel("Ingredient 1").fill("Sea salt");
  await page.getByRole("button", { name: "Save review corrections" }).click();
  await expect(page.getByLabel("Ingredient 1")).toHaveValue("Sea salt");
  await page.reload();
  await openLibrary(page);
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
  await expect(page.getByRole("button", { name: "Sea salt" })).toBeVisible();
});

test("phone keyboard upload rejects invalid input and preserves incomplete review", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("phone_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await devMode(page);
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page.getByLabel("Upload HTML").setInputFiles({
    name: "invalid.html",
    mimeType: "text/html",
    buffer: Buffer.from("not HTML"),
  });
  await page.getByRole("button", { name: "Capture for review" }).click();
  await expect(page.getByRole("alert")).toContainText("markup");
  await page.getByLabel("Upload HTML").setInputFiles({
    name: "soup.html",
    mimeType: "text/html",
    buffer: Buffer.from(
      "<h1>Soup</h1><h2>Ingredients</h2><ul><li>Salt</li></ul>",
    ),
  });
  await page.getByRole("button", { name: "Capture for review" }).click();
  await expect(page.getByText(/Steps are missing/)).toBeVisible();
  const width = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    page: document.documentElement.scrollWidth,
  }));
  expect(width.page).toBeLessThanOrEqual(width.viewport);
  await page.getByRole("button", { name: "Save incomplete recipe" }).click();
  await expect(page.getByText("Status · approved")).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Reviewed interpretation" }),
  ).toBeVisible();
  await expect(
    page.getByText("Incomplete recipe · Steps are missing."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Back to library" }).click();
  await page.getByRole("button", { name: "Soup" }).click();
  await expect(
    page.getByText("Incomplete recipe · Steps are missing."),
  ).toBeVisible();
});
