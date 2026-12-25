import { expect, test } from "@playwright/test";
import { pressEnter } from "./keyboard";
import { devMode, openLibrary } from "./fixtures";
import { correctLine, saveImport } from "./imports";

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
  await expect(page.getByRole("heading", { name: "Soup" })).toBeVisible();
  await correctLine(page, /^Edit Salt/, "Sea salt");
  await saveImport(page, pressEnter);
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
    page
      .getByRole("region", { name: "Previously imported source" })
      .getByRole("link", { name: "Soup" }),
  );
  await expect(page.getByText(/^This was saved before/)).toBeVisible();
  await openLibrary(page);
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page
    .getByLabel("Public recipe URL")
    .fill("https://recipes.example/soup");
  await pressEnter(page.getByRole("button", { name: "Fetch URL for review" }));
  await pressEnter(page.getByRole("button", { name: "Recheck source" }));
  await pressEnter(page.getByRole("button", { name: /^Show the earlier one/ }));
  const earlier = page.getByRole("dialog", { name: "The earlier import" });
  await expect(earlier).toContainText("Sea salt");
  await page.keyboard.press("Escape");
  await expect(earlier).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Soup" })).toBeVisible();
  await pressEnter(page.getByRole("button", { name: "Reject" }));
  await expect(page.getByText("Soup was not saved")).toBeVisible();
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page
    .getByLabel("Public recipe URL")
    .fill("https://recipes.example/soup");
  await pressEnter(page.getByRole("button", { name: "Fetch URL for review" }));
  await pressEnter(
    page.getByRole("button", { name: "Import intentional copy" }),
  );
  await saveImport(page, pressEnter);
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
