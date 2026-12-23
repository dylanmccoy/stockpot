import { expect, test } from "@playwright/test";
import { pressEnter } from "./keyboard";

test("checked purchases are received once, leave the remainder outstanding and survive reload", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p18_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await expect(page.getByRole("button", { name: "New recipe" })).toBeVisible();
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  const count = await request.post("/api/stock/change", {
    headers,
    data: {
      operation_id: "flour-zero",
      food_id: "food:flour",
      action: "recalibrate",
      expected_version: 0,
      unit: "g",
      amount: "0",
      reason: "Fixture count",
    },
  });
  expect(count.ok()).toBeTruthy();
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
        title: "Receipt check",
        ingredients: [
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
        steps: [{ text: "Mix flour." }],
      },
    },
  });
  expect(response.status()).toBe(201);
  await page.reload();
  await pressEnter(page.getByRole("button", { name: "Load library" }));
  await pressEnter(page.getByRole("button", { name: "Receipt check" }));
  await pressEnter(page.getByRole("button", { name: "Open cooking plan" }));
  await pressEnter(page.getByRole("button", { name: "Save cooking plan" }));
  await expect(page.getByText("Cooking plan saved.")).toBeVisible();
  await pressEnter(
    page.getByRole("button", { name: "Create or open grocery list" }),
  );
  const draft = page.getByLabel("Grocery list");
  await expect(draft.getByText("Shortfall 800 g")).toBeVisible();
  await draft.getByLabel("Mark for purchase").check();
  await pressEnter(draft.getByRole("button", { name: "Save grocery list" }));
  await expect(draft.getByText("Grocery list saved.")).toBeVisible();
  const packages = draft.getByLabel(/Packages received/);
  await expect(packages).toHaveValue("2");
  await packages.fill("1");
  await pressEnter(
    draft.getByRole("button", { name: "Receive checked purchases" }),
  );
  await expect(
    draft.getByText("Purchases received. Outstanding items stay on the list."),
  ).toBeVisible();
  await expect(draft.getByText(/Still outstanding/)).toBeVisible();
  const { changes } = await (
    await request.get("/api/stock/history/food:flour", { headers })
  ).json();
  expect(changes[0].after_value).toBe("500");
  await page.reload();
  await pressEnter(page.getByRole("button", { name: "Load library" }));
  await pressEnter(page.getByRole("button", { name: "Receipt check" }));
  await pressEnter(page.getByRole("button", { name: "Open cooking plan" }));
  await pressEnter(page.getByRole("button", { name: "Browse grocery lists" }));
  await pressEnter(page.getByRole("button", { name: /Open list/ }));
  const draft2 = page.getByLabel("Grocery list");
  await expect(
    draft2.getByText("Still outstanding · 1 package · 500 g"),
  ).toBeVisible();
  await expect(draft2.getByLabel("Mark for purchase")).not.toBeChecked();
});

test("two cups read as 473 ml from plan to receipt and settle exactly", async ({
  page,
  request,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("cups_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await expect(page.getByRole("button", { name: "New recipe" })).toBeVisible();
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  const count = await request.post("/api/stock/change", {
    headers,
    data: {
      operation_id: "flour-zero",
      food_id: "food:flour",
      action: "recalibrate",
      expected_version: 0,
      unit: "ml",
      amount: "0",
      reason: "Fixture count",
    },
  });
  expect(count.ok()).toBeTruthy();
  const choice = {
    food: "Wheat flour",
    food_id: "food:flour",
    amount: { value: "2", unit: "cup" },
  };
  const response = await request.post("/api/recipes", {
    headers,
    data: {
      operation_id: "recipe",
      document: {
        title: "Two cups",
        ingredients: [
          {
            text: "2 cups wheat flour",
            interpretation: { requirements: [{ choices: [choice] }] },
          },
        ],
        steps: [{ text: "Mix flour." }],
      },
    },
  });
  expect(response.status()).toBe(201);
  await page.reload();
  await pressEnter(page.getByRole("button", { name: "Load library" }));
  await pressEnter(page.getByRole("button", { name: "Two cups" }));
  await pressEnter(page.getByRole("button", { name: "Open cooking plan" }));
  await pressEnter(page.getByRole("button", { name: "Save cooking plan" }));
  await expect(page.getByText("Cooking plan saved.")).toBeVisible();
  const readiness = page.getByRole("region", { name: "Stock readiness" });
  await expect(readiness).toContainText("Need 473 ml");
  await expect(readiness).toContainText("Shortfall 473 ml");
  await pressEnter(
    page.getByRole("button", { name: "Create or open grocery list" }),
  );
  const draft = page.getByLabel("Grocery list");
  await expect(draft.getByText("Shortfall 473 ml")).toBeVisible();
  await draft.getByLabel("Mark for purchase").check();
  await pressEnter(draft.getByRole("button", { name: "Save grocery list" }));
  await expect(draft.getByText("Grocery list saved.")).toBeVisible();
  await expect(draft.getByLabel(/Amount received ml/)).toHaveValue("473");
  await expect(page.locator("body")).not.toContainText("/1000000");
  await draft.screenshot({ path: info.outputPath("draft.png") });
  await pressEnter(
    draft.getByRole("button", { name: "Receive checked purchases" }),
  );
  await expect(draft.getByText("Received in full")).toBeVisible();
  const { changes } = await (
    await request.get("/api/stock/history/food:flour", { headers })
  ).json();
  expect(changes[0].after_value).toBe("473176473/1000000");
});

test("a pound reads as 454 g, plans without long fractions and can be removed", async ({
  page,
  request,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("pound_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await expect(page.getByRole("button", { name: "New recipe" })).toBeVisible();
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  const count = await request.post("/api/stock/change", {
    headers,
    data: {
      operation_id: "pound",
      food_id: "food:flour",
      action: "recalibrate",
      expected_version: 0,
      unit: "lb",
      amount: "1",
      reason: "Fixture count",
    },
  });
  expect(count.ok()).toBeTruthy();
  const choice = {
    food: "Wheat flour",
    food_id: "food:flour",
    amount: { value: "236.588", unit: "g" },
  };
  const response = await request.post("/api/recipes", {
    headers,
    data: {
      operation_id: "recipe",
      document: {
        title: "Pound cake",
        ingredients: [
          {
            id: "temp:flour",
            text: "236.588 g wheat flour",
            interpretation: { requirements: [{ choices: [choice] }] },
          },
        ],
        steps: [{ id: "temp:mix", text: "Mix wheat flour." }],
        engineering: {
          complete: true,
          totals: [
            { ingredient_id: "temp:flour", quantity: "236.588", unit: "g" },
          ],
          actions: [
            {
              id: "mix",
              step_id: "temp:mix",
              label: "Mix",
              inputs: [
                {
                  source: "ingredient",
                  source_id: "temp:flour",
                  remainder: true,
                },
              ],
            },
          ],
        },
      },
    },
  });
  expect(response.status()).toBe(201);
  await page.reload();
  await pressEnter(page.getByRole("button", { name: "Load library" }));
  await pressEnter(page.getByRole("button", { name: "Pound cake" }));
  await pressEnter(page.getByRole("button", { name: "Open cooking plan" }));
  const allocations = page.getByLabel("Scaled action allocations");
  await expect(allocations).toContainText(/Mix · 236.588 g wheat flour 237/);
  await page.getByRole("textbox", { name: "Cooking scale" }).fill("1.1");
  await pressEnter(page.getByRole("button", { name: "Preview plan" }));
  await expect(allocations).toContainText(/Mix · 236.588 g wheat flour 260/);
  await expect(
    page.getByText("Plan adjustment · Use Wheat flour · 260 g"),
  ).toBeVisible();
  await expect(page.locator("body")).not.toContainText(/\d{3}\/\d{2}/);
  await allocations.screenshot({ path: info.outputPath("allocations.png") });
  await page.reload();
  await pressEnter(page.getByRole("button", { name: "Food stock" }));
  const stock = page.getByRole("region", { name: "Food stock" });
  await pressEnter(stock.getByRole("button", { name: /^Wheat flour/ }));
  await pressEnter(stock.getByRole("button", { name: /^Edit 454 g/ }));
  await stock.getByLabel("Change type").selectOption("remove");
  await stock.getByLabel("Reason").fill("Used the bag");
  await stock.getByLabel("Quantity", { exact: true }).fill("500");
  await pressEnter(stock.getByRole("button", { name: "Save stock change" }));
  await expect(stock.getByRole("alert")).toContainText(
    "Removal exceeds available stock",
  );
  await stock.getByLabel("Quantity", { exact: true }).fill("454");
  await pressEnter(stock.getByRole("button", { name: "Save stock change" }));
  await expect(stock.getByText("Stock change saved.")).toBeVisible();
  const { changes } = await (
    await request.get("/api/stock/history/food:flour", { headers })
  ).json();
  expect(changes[0].after_value).toBe("0");
});
