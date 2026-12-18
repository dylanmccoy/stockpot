import { expect, test } from "@playwright/test";

test("signed-in recipe survives reload and preserves duplicate line identities", async ({
  page,
}) => {
  const username = "p01_" + Date.now();
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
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
  await page.getByRole("button", { name: "Load library" }).click();
  await page.getByRole("button", { name: "Soup" }).click();
  await page.getByRole("button", { name: "Edit recipe" }).click();
  await page.getByLabel("Ingredient 2").fill("Pepper");
  await page.getByRole("button", { name: "Move up" }).nth(1).click();
  await expect(page.getByLabel("Ingredient 1")).toHaveValue("Pepper");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByText("Revision 2")).toBeVisible();
  await expect(
    page.getByRole("list").first().getByRole("listitem").first(),
  ).toHaveText("Pepper");
  await page.getByRole("button", { name: "Edit recipe" }).click();
  await page.getByLabel("Title").fill("My soup");
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  const recipes = await (
    await page.request.get("/api/recipes", { headers })
  ).json();
  const recipe = recipes[0];
  const update = await page.request.put("/api/recipes/" + recipe.id, {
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
