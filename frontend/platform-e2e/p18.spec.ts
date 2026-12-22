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
    page.getByRole("button", { name: "Create or open grocery draft" }),
  );
  const draft = page.getByLabel("Grocery draft");
  await expect(draft.getByText("Shortfall 800 g")).toBeVisible();
  await draft.getByLabel("Mark for purchase").check();
  await pressEnter(draft.getByRole("button", { name: "Save grocery draft" }));
  await expect(draft.getByText("Grocery draft saved.")).toBeVisible();
  const packages = draft.getByLabel(/Packages received/);
  await expect(packages).toHaveValue("2");
  await packages.fill("1");
  await pressEnter(
    draft.getByRole("button", { name: "Receive checked purchases" }),
  );
  await expect(
    draft.getByText("Receipt saved. Outstanding items stay on the draft."),
  ).toBeVisible();
  await expect(draft.getByText(/Still outstanding/)).toBeVisible();
  const history = await (
    await request.get("/api/stock/history/food:flour", { headers })
  ).json();
  expect(history[0].after_value).toBe("500");
  await page.reload();
  await pressEnter(page.getByRole("button", { name: "Load library" }));
  await pressEnter(page.getByRole("button", { name: "Receipt check" }));
  await pressEnter(page.getByRole("button", { name: "Open cooking plan" }));
  await pressEnter(page.getByRole("button", { name: "Browse grocery drafts" }));
  await pressEnter(page.getByRole("button", { name: /Open draft/ }));
  const draft2 = page.getByLabel("Grocery draft");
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
    page.getByRole("button", { name: "Create or open grocery draft" }),
  );
  const draft = page.getByLabel("Grocery draft");
  await expect(draft.getByText("Shortfall 473 ml")).toBeVisible();
  await draft.getByLabel("Mark for purchase").check();
  await pressEnter(draft.getByRole("button", { name: "Save grocery draft" }));
  await expect(draft.getByText("Grocery draft saved.")).toBeVisible();
  await expect(draft.getByLabel(/Amount received ml/)).toHaveValue("473");
  await expect(page.locator("body")).not.toContainText("/1000000");
  await draft.screenshot({ path: info.outputPath("draft.png") });
  await pressEnter(
    draft.getByRole("button", { name: "Receive checked purchases" }),
  );
  await expect(draft.getByText("Received in full")).toBeVisible();
  const history = await (
    await request.get("/api/stock/history/food:flour", { headers })
  ).json();
  expect(history[0].after_value).toBe("473176473/1000000");
});
