import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { devMode, openLibrary, test } from "./fixtures";
import { correctLine, openNewest, openTools, saveImport } from "./imports";

test("an import correction committed before a lost response resumes safely", async ({
  page,
}) => {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p29i_" + randomUUID());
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
  await correctLine(page, /^Edit Salt/, "Sea salt");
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
  await openTools(page);
  await page.getByRole("button", { name: "Save corrections" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  page.on("request", (r) => {
    if (r.url().includes("/api/imports/") && r.method() === "PUT")
      operations.push(r.postDataJSON().operation_id);
  });
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: "Import recipe" }).click();
  await openNewest(page);
  await expect(
    page.getByRole("button", { name: "Edit Sea salt" }),
  ).toBeVisible();
  await expect(page.getByText(/changed somewhere else/)).toHaveCount(0);
  expect(new Set(operations).size).toBe(1);
  expect(operations.length).toBeGreaterThanOrEqual(2);
  await saveImport(page);
});

test("a rejected import correction can be repaired after reload", async ({
  page,
}) => {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p29v_" + randomUUID());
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
  const name = page.getByLabel("Name of the recipe");
  await page.getByRole("button", { name: "Change the name" }).click();
  await name.fill("");
  await openTools(page);
  await page.getByRole("button", { name: "Save corrections" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: "Import recipe" }).click();
  await openNewest(page);
  await page.getByRole("button", { name: "Change the name" }).click();
  await expect(name).toHaveValue("");
  await name.fill("Repaired soup");
  await saveImport(page);
});
