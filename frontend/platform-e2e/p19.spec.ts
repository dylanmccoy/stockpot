import { expect, test } from "@playwright/test";
import { pressEnter } from "./keyboard";

test("cook review records once and reopens feedback on a phone", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p19_" + Date.now());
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
      operation_id: "count",
      food_id: "food:flour",
      action: "recalibrate",
      expected_version: 0,
      amount: "1000",
      unit: "g",
      reason: "Count",
    },
  });
  expect(count.ok()).toBeTruthy();
  const response = await request.post("/api/recipes", {
    headers,
    data: {
      operation_id: "recipe",
      document: {
        title: "Cook fixture",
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
        steps: [{ text: "Mix." }],
      },
    },
  });
  expect(response.status()).toBe(201);
  await page.reload();
  await pressEnter(page.getByRole("button", { name: "Load library" }));
  await pressEnter(page.getByRole("button", { name: "Cook fixture" }));
  await pressEnter(page.getByRole("button", { name: "Open cooking plan" }));
  await pressEnter(page.getByRole("button", { name: "Mark as cooked" }));
  await expect(page.getByLabel("Actual requested amount (g)")).toHaveValue(
    "800",
  );
  await page.getByLabel("Rating").selectOption("4");
  await page.getByLabel("Feedback").fill("Less flour next time");
  await page
    .getByLabel("Suggested ingredient wording (optional)")
    .fill("750 g wheat flour");
  await pressEnter(page.getByRole("button", { name: "Save cook record" }));
  await expect(page.getByText(/Actual 800 g/)).toBeVisible();
  await expect(page.getByText(/1000 → 200 g/)).toBeVisible();
  const history = await request.get("/api/stock/history/food:flour", {
    headers,
  });
  expect((await history.json()).changes[0].after_value).toBe("200");
  await page.reload();
  await pressEnter(page.getByRole("button", { name: "Load library" }));
  await pressEnter(page.getByRole("button", { name: "Cook fixture" }));
  await pressEnter(page.getByRole("button", { name: "Open cooking plan" }));
  await expect(
    page.getByLabel("Cook history").getByText("Less flour next time"),
  ).toBeVisible();
  await pressEnter(
    page.getByRole("button", { name: "Propose from this cook record" }),
  );
  await expect(
    page.getByRole("heading", { name: "Edit recipe" }),
  ).toBeVisible();
  await expect(page.getByLabel("Ingredient 1")).toHaveValue(
    "750 g wheat flour",
  );
  await pressEnter(page.getByRole("button", { name: "Cancel", exact: true }));
  await expect(page.getByText("800 g wheat flour")).toBeVisible();
  await expect(page.getByText("Revision 1")).toBeVisible();
});
