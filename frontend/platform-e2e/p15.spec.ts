import { expect, test } from "@playwright/test";
import { apiUrl } from "./api-url";
import { pressEnter } from "./keyboard";
import { devMode, openLibrary } from "./fixtures";

test("personal cooking choices scale and reopen without changing the recipe", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p15_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await devMode(page);
  await expect(page.getByRole("button", { name: "New recipe" })).toBeVisible();
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  const response = await request.post(apiUrl + "/api/recipes", {
    headers,
    data: {
      operation_id: "p15-create",
      document: {
        title: "Omelette",
        ingredients: [
          {
            text: "1 egg",
            interpretation: {
              requirements: [
                {
                  choices: [
                    { food: "egg", amount: { value: "1", unit: "unit" } },
                  ],
                },
              ],
            },
          },
          {
            text: "oregano",
            interpretation: {
              requirements: [
                {
                  choices: [
                    {
                      food: "fresh oregano",
                      amount: { value: "1", unit: "tsp" },
                    },
                    {
                      food: "dried oregano",
                      amount: { value: "1/2", unit: "tsp" },
                    },
                  ],
                },
              ],
            },
          },
          {
            text: "parsley",
            interpretation: {
              requirements: [
                {
                  optional: true,
                  choices: [{ food: "parsley", amount: { kind: "to_taste" } }],
                },
              ],
            },
          },
        ],
        steps: [{ text: "Add fresh oregano and parsley." }],
      },
    },
  });
  expect(response.status()).toBe(201);
  const original = await response.json();
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Omelette" }));
  await pressEnter(page.getByRole("button", { name: "Open cooking plan" }));
  await expect(page.getByText("Provisional plan")).toBeVisible();
  await page
    .getByLabel("Choice for requirement 2")
    .selectOption({ label: "dried oregano" });
  await page.getByLabel("Include optional parsley").uncheck();
  await page.getByLabel("Cooking scale", { exact: true }).fill("3/2");
  await pressEnter(page.getByRole("button", { name: "Save cooking plan" }));
  await expect(page.getByText("Cooking plan saved.")).toBeVisible();
  await expect(
    page.getByText("Buy 2 whole eggs", { exact: false }),
  ).toBeVisible();
  await expect(
    page
      .getByLabel("Cooking plan")
      .locator("ol")
      .getByText("Add fresh oregano and parsley.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(/Plan adjustment · Use dried oregano/),
  ).toBeVisible();
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Omelette" }));
  await pressEnter(page.getByRole("button", { name: "Open cooking plan" }));
  await expect(page.getByText("Saved plan", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Cooking scale", { exact: true })).toHaveValue(
    "3/2",
  );
  await expect(page.getByLabel("Include optional parsley")).not.toBeChecked();
  const unchanged = await request.get(apiUrl + "/api/recipes/" + original.id, {
    headers,
  });
  expect((await unchanged.json()).revision_id).toBe(original.revision_id);

  // Archived on another device: the plan gives the reason and stays usable.
  const archived = await request.post(
    apiUrl + "/api/recipes/" + original.id + "/archive",
    {
      headers,
      data: {
        operation_id: "p15-archive",
        base_revision: original.revision_id,
      },
    },
  );
  expect(archived.ok()).toBe(true);
  for (const name of ["Preview plan", "Save cooking plan"]) {
    await pressEnter(page.getByRole("button", { name }));
    await expect(page.getByRole("alert")).toContainText("Unarchive");
    await expect(
      page.getByRole("region", { name: "Plan conflict" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Save cooking plan" }),
    ).toBeEnabled();
  }
});
