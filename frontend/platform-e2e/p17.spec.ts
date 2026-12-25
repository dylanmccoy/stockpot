import { expect, test } from "@playwright/test";
import { pressEnter } from "./keyboard";
import { button } from "./dinners";
import { devMode, openLibrary } from "./fixtures";
import { details, openShopping, said, tick } from "./shopping";

test("joint stock choices and editable grocery packages survive reload", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p17_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await devMode(page);
  await expect(page.getByRole("button", { name: "New recipe" })).toBeVisible();
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  const mode = {
    scope: "food",
    target: "food:olive-oil",
    mode: "quantity",
  };
  const preview = await request.post("/api/stock/settings/preview", {
    headers,
    data: mode,
  });
  expect(preview.ok()).toBeTruthy();
  const setting = await request.post("/api/stock/settings", {
    headers,
    data: {
      ...mode,
      operation_id: "oil-mode",
      preview_digest: (await preview.json()).preview_digest,
    },
  });
  expect(setting.ok()).toBeTruthy();
  for (const food of ["food:butter", "food:olive-oil"]) {
    const count = await request.post("/api/stock/change", {
      headers,
      data: {
        operation_id: food,
        food_id: food,
        action: "recalibrate",
        version: 0,
        unit: "g",
        amount: "100",
        reason: "Fixture count",
      },
    });
    expect(count.ok()).toBeTruthy();
  }
  const size = await request.post("/api/groceries/purchase-defaults", {
    headers,
    data: {
      operation_id: "flour-size",
      food_id: "food:flour",
      unit: "g",
      size: "500",
      version: 0,
    },
  });
  expect(size.ok()).toBeTruthy();
  const response = await request.post("/api/recipes", {
    headers,
    data: {
      operation_id: "recipe",
      document: {
        title: "Stock check",
        ingredients: [
          {
            text: "100 g butter",
            interpretation: {
              requirements: [
                {
                  choices: [
                    {
                      food: "Butter",
                      food_id: "food:butter",
                      amount: { value: "100", unit: "g" },
                    },
                  ],
                },
              ],
            },
          },
          {
            text: "100 g butter or oil",
            interpretation: {
              requirements: [
                {
                  choices: [
                    {
                      food: "Butter",
                      food_id: "food:butter",
                      amount: { value: "100", unit: "g" },
                    },
                    {
                      food: "Olive oil",
                      food_id: "food:olive-oil",
                      amount: { value: "100", unit: "g" },
                    },
                  ],
                },
              ],
            },
          },
          {
            text: "800 g wheat flour",
            interpretation: {
              requirements: [
                {
                  choices: [
                    {
                      food: "Wheat flour",
                      food_id: "food:flour",
                      amount: { value: "800", unit: "g" },
                    },
                  ],
                },
              ],
            },
          },
        ],
        steps: [{ text: "Mix butter or oil with flour." }],
      },
    },
  });
  expect(response.status()).toBe(201);
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Stock check" }));
  await pressEnter(page.getByRole("button", { name: "Open cooking plan" }));
  const readiness = page.getByLabel("Stock readiness");
  await expect(readiness.getByText(/Olive oil · sufficient/)).toBeVisible();
  await expect(readiness.getByText(/Wheat flour · short/)).toBeVisible();
  await pressEnter(page.getByRole("button", { name: "Save cooking plan" }));
  await expect(page.getByText("Cooking plan saved.")).toBeVisible();
  await pressEnter(button(page, "Add to shopping list"));
  await expect(said(page, "Added 1 thing for Stock check")).toBeVisible();
  await openShopping(page, pressEnter);
  await pressEnter(details(page, "800 g wheat flour"));
  // The saved size fills in what covers the need, and it can still be changed.
  await pressEnter(button(page, "2 × 500 g"));
  const packages = page.getByLabel("Packages", { exact: true }).last();
  await expect(packages).toHaveValue("2");
  await expect(page.getByLabel("Size of one")).toHaveValue("500");
  await page.getByLabel("Size of one").fill("1000");
  await packages.fill("1");
  await page.getByLabel("I usually buy this size").check();
  await pressEnter(button(page, "Save"));
  await tick(page, "1 × 1000 g wheat flour").check();
  await page.reload();
  await expect(tick(page, "1 × 1000 g wheat flour")).toBeChecked();
  await pressEnter(details(page, "1 × 1000 g wheat flour"));
  await expect(button(page, "1 × 1000 g")).toBeVisible();
  const stock = await request.get("/api/stock/history/food:flour", { headers });
  expect(await stock.json()).toEqual({ changes: [] });
});
