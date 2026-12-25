import { expect, test } from "@playwright/test";
import { pressEnter } from "./keyboard";
import { devMode, openLibrary, openMore } from "./fixtures";

test("resolve a food explicitly and keep unresolved ingredients savable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p12_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await devMode(page);
  await page.getByRole("button", { name: "New recipe" }).click();
  await page.getByLabel("Title").fill("Onion soup");
  await page.getByRole("button", { name: "Add ingredient" }).click();
  await page.getByLabel("Ingredient 1").fill("1 onion");
  await page.getByRole("button", { name: "Review interpretation" }).click();
  await page.getByText("Resolve with catalog").click();
  await pressEnter(page.getByRole("button", { name: "Find foods" }));
  await page.getByRole("button", { name: "Select Yellow onion" }).click();
  await expect(page.getByLabel("Food", { exact: true })).toHaveValue(
    "Yellow onion",
  );
  await page.getByRole("button", { name: "Apply interpretation" }).click();
  await page.getByRole("button", { name: "Add ingredient" }).click();
  await page.getByLabel("Ingredient 2").fill("mystery herb");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByText("Revision 1")).toBeVisible();
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: "Onion soup" }).click();
  await page.getByRole("button", { name: "Library" }).click();
  await openMore(page);
  await page.getByRole("button", { name: "Food catalog" }).click();
  await expect(
    page.getByRole("button", { name: "mystery herb" }),
  ).toBeVisible();
  await page.getByLabel("Food name").fill("yellow onion");
  await page.getByRole("button", { name: "Find food" }).click();
  await page
    .getByRole("link", { name: /Yellow onion/ })
    .first()
    .click();
  await expect(page.getByRole("link", { name: "Onion soup" })).toBeVisible();
});
