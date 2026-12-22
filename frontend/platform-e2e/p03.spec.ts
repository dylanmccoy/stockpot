import { expect, test } from "@playwright/test";
import { pressEnter } from "./keyboard";

test("review independent cards and conflicting evidence on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("cards_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  // A key press, unlike a click, does not wait for registration to re-enable this.
  await expect(
    page.getByRole("button", { name: "Import recipe" }),
  ).toBeEnabled();
  await pressEnter(page.getByRole("button", { name: "Import recipe" }));
  await page.getByLabel("Source format").selectOption("text/html");
  await page
    .getByLabel("Paste source")
    .fill(
      '<script type="application/ld+json">{"@type":"Recipe","name":"Bread","recipeIngredient":["Flour"],"recipeInstructions":["Bake at 375 degrees"]}</script>' +
        "<h1>Bread</h1><h2>Ingredients</h2><ul><li>Flour</li></ul><h2>Directions</h2><p>Bake at 350 degrees</p>" +
        "<h1>Soup</h1><h2>Ingredients</h2><ul><li>Water</li></ul><h2>Directions</h2><p>Simmer</p>",
    );
  await pressEnter(page.getByRole("button", { name: "Capture for review" }));
  await expect(
    page.getByRole("region", { name: "Conflicting source evidence" }),
  ).toContainText("375");
  await pressEnter(
    page.getByRole("button", { name: "Approve and save recipe" }),
  );
  await expect(page.getByRole("alert")).toContainText("conflicting");
  await page
    .getByLabel("I reviewed the conflicting source evidence")
    .press("Space");
  await pressEnter(
    page.getByRole("button", { name: "Approve and save recipe" }),
  );
  await expect(page.getByText("Status · approved")).toBeVisible();
  await pressEnter(page.getByRole("button", { name: "Soup", exact: true }));
  await expect(page.getByLabel("Reviewed title")).toHaveValue("Soup");
  await pressEnter(
    page.getByRole("button", { name: "Approve and save recipe" }),
  );
  await expect(page.getByText("Status · approved")).toBeVisible();
  await pressEnter(page.getByRole("button", { name: "Back to library" }));
  await pressEnter(page.getByRole("button", { name: "Soup", exact: true }));
  await expect(page.getByText("Simmer")).toBeVisible();
});
