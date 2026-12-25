import { expect } from "@playwright/test";
import { apiUrl } from "./api-url";
import { test, openLibrary } from "./fixtures";

test("signed-in recipe survives reload and preserves duplicate line identities", async ({
  signedInPage: page,
}) => {
  await page.getByRole("button", { name: "New recipe" }).click();
  await page.getByLabel("Title").fill("Soup");
  await page.getByRole("button", { name: "Paste ingredients" }).click();
  await page.getByLabel("One item per line").fill("Salt\nSalt");
  await page.getByRole("button", { name: "Insert lines" }).click();
  await page.getByRole("button", { name: "Paste steps" }).click();
  await page.getByLabel("One item per line").fill("Simmer\nServe");
  await page.getByRole("button", { name: "Insert lines" }).click();
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByText("Revision 1")).toBeVisible();
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: "Soup" }).click();
  await page.getByRole("button", { name: "Edit recipe" }).click();
  await page.getByLabel("Ingredient 2").fill("Pepper");
  await page.getByRole("button", { name: "Details of Pepper" }).click();
  await page.getByRole("button", { name: "Move up: Pepper" }).click();
  await expect(page.getByLabel("Ingredient 1")).toHaveValue("Pepper");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByText("Revision 2")).toBeVisible();
  await expect(
    page.getByRole("list").first().getByRole("listitem").first(),
  ).toContainText("Pepper");
  await page.getByRole("button", { name: "Edit recipe" }).click();
  await page.getByLabel("Title").fill("My soup");
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  const { recipes } = await (
    await page.request.get(apiUrl + "/api/recipes", { headers })
  ).json();
  const recipe = await (
    await page.request.get(apiUrl + "/api/recipes/" + recipes[0].id, {
      headers,
    })
  ).json();
  const update = await page.request.put(apiUrl + "/api/recipes/" + recipe.id, {
    headers,
    data: {
      operation_id: "other-editor",
      base_revision: recipe.revision_id,
      document: { ...recipe.document, title: "Their soup" },
    },
  });
  expect(update.ok()).toBeTruthy();
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByLabel("Title")).toHaveValue("My soup");
  await expect(page.getByText("Their soup")).toBeVisible();
  await page
    .getByRole("button", { name: "Keep my draft against this revision" })
    .click();
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByText("Revision 4")).toBeVisible();
});
