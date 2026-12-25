import { expect, test } from "@playwright/test";
import { devMode, openLibrary } from "./fixtures";

test("an import correction committed before a lost response resumes safely", async ({
  page,
}) => {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p29i_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await devMode(page);
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page.getByLabel("Source format").selectOption("text/html");
  await page
    .getByLabel("Paste source")
    .fill(
      "<h1>Recovery soup</h1><h2>Ingredients</h2><ul><li>Salt</li></ul><h2>Directions</h2><ol><li>Simmer</li></ol>",
    );
  await page.getByRole("button", { name: "Capture for review" }).click();
  await page.getByLabel("Ingredient 1").fill("Sea salt");
  const operations: string[] = [];
  await page.route(
    "**/api/imports/*",
    async (route) => {
      if (route.request().method() !== "PUT") {
        await route.continue();
        return;
      }
      operations.push(route.request().postDataJSON().operation_id);
      const committed = await route.fetch();
      expect(committed.ok()).toBeTruthy();
      await route.abort("failed");
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "Save review corrections" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  page.on("request", (r) => {
    if (r.url().includes("/api/imports/") && r.method() === "PUT")
      operations.push(r.postDataJSON().operation_id);
  });
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page.getByRole("button", { name: "Load saved imports" }).click();
  await page.getByRole("button", { name: /Import .*review/ }).click();
  await expect(page.getByLabel("Ingredient 1")).toHaveValue("Sea salt");
  await expect(page.getByText("Newer review available")).toHaveCount(0);
  expect(new Set(operations).size).toBe(1);
  expect(operations.length).toBeGreaterThanOrEqual(2);
  await page.getByRole("button", { name: "Approve and save recipe" }).click();
  await expect(page.getByText("Status · approved")).toBeVisible();
});

test("a rejected import correction can be repaired after reload", async ({
  page,
}) => {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p29v_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await devMode(page);
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page.getByLabel("Source format").selectOption("text/html");
  await page
    .getByLabel("Paste source")
    .fill(
      "<h1>Soup</h1><h2>Ingredients</h2><ul><li>Salt</li></ul><h2>Directions</h2><ol><li>Simmer</li></ol>",
    );
  await page.getByRole("button", { name: "Capture for review" }).click();
  await page.getByLabel("Reviewed title").fill("");
  await page.getByRole("button", { name: "Save review corrections" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page.getByRole("button", { name: "Load saved imports" }).click();
  await page.getByRole("button", { name: /Import .*review/ }).click();
  await expect(page.getByLabel("Reviewed title")).toHaveValue("");
  await page.getByLabel("Reviewed title").fill("Repaired soup");
  await page.getByRole("button", { name: "Approve and save recipe" }).click();
  await expect(page.getByText("Status · approved")).toBeVisible();
});
