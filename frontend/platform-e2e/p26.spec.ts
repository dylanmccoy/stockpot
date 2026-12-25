import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { apiUrl } from "./api-url";
import { pressEnter } from "./keyboard";
import { devMode, openLibrary } from "./fixtures";
import { deeper, openUnits } from "./loaded";

test("personal units and household estimate policy survive a phone reload", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // Disabled until personal units load.
  const updateMeasurements = page.getByRole("button", {
    name: "Update measurements",
  });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p26_" + randomUUID());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await devMode(page);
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
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Flour preferences" }));
  await openUnits(page, pressEnter);
  await page.getByLabel("Display units").selectOption("personal");
  await pressEnter(updateMeasurements);
  await page.getByLabel(/Unit for Wheat flour/).selectOption("kg");
  await pressEnter(
    page.getByRole("button", { name: "Remember unit for food" }),
  );
  await expect(page.getByText("Personal food unit saved.")).toBeVisible();
  await pressEnter(deeper(page, "Household estimate policy"));
  await page.getByLabel("Trust estimated deductions").check();
  await pressEnter(page.getByRole("button", { name: "Save estimate policy" }));
  await expect(page.getByText("Estimate policy saved.")).toBeVisible();
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Flour preferences" }));
  await openUnits(page, pressEnter);
  await page.getByLabel("Display units").selectOption("personal");
  await pressEnter(updateMeasurements);
  await expect(page.getByText("0.2 kg", { exact: true })).toBeVisible();
  await pressEnter(deeper(page, "Household estimate policy"));
  await expect(page.getByLabel("Trust estimated deductions")).toBeChecked();
});
