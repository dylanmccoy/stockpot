import { expect, test } from "@playwright/test";
import { apiUrl } from "./api-url";

test("personal units and household estimate policy survive a phone reload", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // Disabled until personal units load. A key press does not wait for that and would be lost.
  const updateMeasurements = page.getByRole("button", {
    name: "Update measurements",
  });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p26_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).press("Enter");
  await expect(page.getByRole("button", { name: "New recipe" })).toBeVisible();
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  const created = await request.post(apiUrl + "/api/recipes", {
    headers,
    data: {
      operation_id: "p26-recipe",
      document: {
        title: "Flour preferences",
        convention: "metric",
        ingredients: [
          {
            text: "200 g wheat flour",
            interpretation: {
              requirements: [
                {
                  choices: [
                    {
                      food: "Wheat flour",
                      food_id: "food:flour",
                      amount: { value: "200", unit: "g" },
                    },
                  ],
                },
              ],
            },
          },
        ],
        steps: [],
      },
    },
  });
  expect(created.status()).toBe(201);
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).press("Enter");
  await page.getByRole("button", { name: "Flour preferences" }).press("Enter");
  await page.getByLabel("Display units").selectOption("personal");
  await expect(updateMeasurements).toBeEnabled();
  await updateMeasurements.press("Enter");
  await page.getByLabel(/Unit for Wheat flour/).selectOption("kg");
  await page
    .getByRole("button", { name: "Remember unit for food" })
    .press("Enter");
  await expect(page.getByText("Personal food unit saved.")).toBeVisible();
  await page
    .getByRole("button", { name: "Household estimate policy" })
    .press("Enter");
  await page.getByLabel("Trust estimated deductions").check();
  await page
    .getByRole("button", { name: "Save estimate policy" })
    .press("Enter");
  await expect(page.getByText("Estimate policy saved.")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).press("Enter");
  await page.getByRole("button", { name: "Flour preferences" }).press("Enter");
  await page.getByLabel("Display units").selectOption("personal");
  await expect(updateMeasurements).toBeEnabled();
  await updateMeasurements.press("Enter");
  await expect(page.getByText("1/5 kg", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: "Household estimate policy" })
    .press("Enter");
  await expect(page.getByLabel("Trust estimated deductions")).toBeChecked();
});
