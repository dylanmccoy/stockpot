import { expect, test } from "@playwright/test";
import { pressEnter } from "./keyboard";
import { devMode, openLibrary } from "./fixtures";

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
  await pressEnter(
    page.getByRole("button", { name: "Create or open grocery list" }),
  );
  const draft = page.getByLabel("Grocery list");
  await expect(draft.getByText(/Shortfall 800 g/)).toBeVisible();
  await expect(draft.getByLabel("Package size (g)")).toHaveValue("500");
  await expect(draft.getByLabel("Package count")).toHaveValue("2");
  await draft.getByLabel("Package size (g)").fill("1000");
  await draft.getByLabel("Package count").fill("1");
  await draft.getByLabel("Mark for purchase").check();
  await draft.getByLabel("Remember package size for this food").check();
  await pressEnter(draft.getByRole("button", { name: "Save grocery list" }));
  await expect(draft.getByText("Grocery list saved.")).toBeVisible();
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Stock check" }));
  await pressEnter(page.getByRole("button", { name: "Open cooking plan" }));
  await pressEnter(page.getByRole("button", { name: "Browse grocery lists" }));
  await pressEnter(page.getByRole("button", { name: /Open list/ }));
  await expect(page.getByLabel("Package size (g)")).toHaveValue("1000");
  await expect(page.getByLabel("Mark for purchase")).toBeChecked();
  const stock = await request.get("/api/stock/history/food:flour", { headers });
  expect(await stock.json()).toEqual({ changes: [] });
});
