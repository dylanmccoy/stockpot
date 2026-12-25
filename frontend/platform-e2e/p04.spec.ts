import { expect, test } from "@playwright/test";
import { pressEnter } from "./keyboard";
import { devMode, openLibrary } from "./fixtures";

test("public URL review, duplicate choices and reload without AI", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("url_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await devMode(page);
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page
    .getByLabel("Public recipe URL")
    .fill("https://recipes.example/blocked");
  await pressEnter(page.getByRole("button", { name: "Fetch URL for review" }));
  await expect(page.getByRole("alert")).toContainText("Paste");
  await page
    .getByLabel("Public recipe URL")
    .fill("https://recipes.example/soup");
  await pressEnter(page.getByRole("button", { name: "Fetch URL for review" }));
  await expect(page.getByLabel("Reviewed title")).toHaveValue("Soup");
  await page.getByLabel("Ingredient 1").fill("Sea salt");
  await pressEnter(
    page.getByRole("button", { name: "Approve and save recipe" }),
  );
  await expect(page.getByText("Status · approved")).toBeVisible();
  await page.getByRole("button", { name: "Back to library" }).click();
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Soup", exact: true }));
  await expect(page.getByRole("button", { name: "Sea salt" })).toBeVisible();
  await expect(page.getByText("Simmer")).toBeVisible();
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page
    .getByLabel("Public recipe URL")
    .fill("https://recipes.example/soup");
  await pressEnter(page.getByRole("button", { name: "Fetch URL for review" }));
  await expect(
    page.getByRole("region", { name: "Previously imported source" }),
  ).toBeVisible();
  await pressEnter(
    page.getByRole("button", { name: /Open existing import Soup/ }),
  );
  await expect(page.getByText("Status · approved")).toBeVisible();
  await page.getByRole("button", { name: "Saved imports" }).click();
  await page.getByRole("button", { name: "Back to library" }).click();
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page
    .getByLabel("Public recipe URL")
    .fill("https://recipes.example/soup");
  await pressEnter(page.getByRole("button", { name: "Fetch URL for review" }));
  await pressEnter(page.getByRole("button", { name: "Recheck source" }));
  await expect(
    page.getByRole("region", { name: "Previous source review" }),
  ).toContainText("Sea salt");
  await expect(page.getByLabel("Reviewed title")).toHaveValue("Soup");
  await pressEnter(page.getByRole("button", { name: "Reject import" }));
  await page.getByRole("button", { name: "Back to library" }).click();
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page
    .getByLabel("Public recipe URL")
    .fill("https://recipes.example/soup");
  await pressEnter(page.getByRole("button", { name: "Fetch URL for review" }));
  await pressEnter(
    page.getByRole("button", { name: "Import intentional copy" }),
  );
  await pressEnter(
    page.getByRole("button", { name: "Approve and save recipe" }),
  );
  await expect(page.getByText("Status · approved")).toBeVisible();
  const recipes = await page.evaluate(async () => {
    const headers = {
      Authorization: "Bearer " + sessionStorage.getItem("platform-token"),
    };
    const read = async (path: string) =>
      (await fetch("/api/recipes" + path, { headers })).json();
    const listed = await read("");
    return Promise.all(
      listed.recipes.map((r: { id: string }) => read("/" + r.id)),
    );
  });
  expect(
    recipes
      .map(
        (r: { document: { ingredients: Array<{ text: string }> } }) =>
          r.document.ingredients[0].text,
      )
      .sort(),
  ).toEqual(["Salt", "Sea salt"]);
  expect(
    recipes.every((r: { source_import_id?: string }) => !!r.source_import_id),
  ).toBe(true);
});
