import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("scaled quantities reach the table, availability and shopping", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const tag = Math.random().toString(36).slice(2, 10);
  const auth = await request.post("/api/auth/register", {
    data: {
      username: "scale_" + tag,
      password: "correct-horse-battery",
      code: E2E_REGISTRATION_CODE,
    },
  });
  expect(auth.status()).toBe(201);
  const { token } = await auth.json();
  const headers = { authorization: "Bearer " + token };
  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  const response = await request.post("/api/recipes", {
    headers,
    data: {
      title: "Carbonara " + tag,
      servings: 2,
      ingredients: [
        { item: "pasta water", quantity: 250, unit: "ml" },
        {
          item: "salt " + tag,
          quantity: 2,
          unit: "g",
          scaling: { mode: "fixed" },
        },
        { item: "pepper" },
      ],
      steps: [
        {
          text: "Reserve pasta water.",
          action: {
            label: "Reserve",
            ingredient_positions: [0],
            output_name: "Reserved water",
            output_quantity: 150,
            output_unit: "ml",
            scaling: {
              batch_capacity: 1,
              active: { mode: "batch", capacity: 1 },
              changes: [{ from_multiplier: 2, temperature: "75 C" }],
            },
            active_minutes: 5,
            temperature: "80 C",
            allocations: [
              {
                source: "ingredient",
                source_position: 0,
                mode: "amount",
                amount: 150,
                unit: "ml",
              },
            ],
          },
        },
        {
          text: "Emulsify.",
          action: {
            label: "Emulsify",
            input_step_positions: [0],
            allocations: [
              {
                source: "result",
                source_position: 0,
                mode: "amount",
                amount: 150,
                unit: "ml",
              },
            ],
          },
        },
      ],
    },
  });
  expect(response.status()).toBe(201);
  const recipe = await response.json();
  await request.post("/api/inventory", {
    headers,
    data: { item: "salt " + tag, quantity: 1, unit: "cup" },
  });
  await page.goto("/recipes/" + recipe.id);
  const multiplier = page.getByRole("group", { name: "Multiplier" });
  await multiplier.getByRole("button", { name: "2", exact: true }).click();
  await expect(
    page
      .getByRole("region", { name: "Ingredients" })
      .getByText("500 ml", { exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Ingredients" })
      .getByText("2 g", { exact: true }),
  ).toBeVisible();
  await page.getByLabel("Show action details").check();
  await expect(page.getByText(/2 batches/)).toBeVisible();
  await expect(page.getByText(/75 C/)).toBeVisible();
  await expect(page.getByText(/200 ml remaining/)).toBeVisible();
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  await page.getByRole("button", { name: "Trace pasta water" }).click();
  await expect(page.getByText("In selected trace").first()).toBeVisible();
  await expect(page.getByText(/300 ml/).first()).toBeVisible();
  await page.getByRole("button", { name: "Traditional", exact: true }).click();
  await expect(
    page.getByText("Check what you have", { exact: false }),
  ).toBeVisible();
  const groceryRequest = page.waitForResponse(
    (r) => r.url().endsWith("/api/grocery") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Create grocery list" }).click();
  const grocery = await groceryRequest;
  expect(grocery.status()).toBe(201);
  const items = (await grocery.json()).items;
  expect(
    items.find((row: { item: string }) => row.item === "pasta water").quantity,
  ).toBe(500);
  await page.goBack();
  await page
    .getByRole("group", { name: "Multiplier" })
    .getByRole("button", { name: "1", exact: true })
    .click();
  await expect(
    page
      .getByRole("region", { name: "Ingredients" })
      .getByText("250 ml", { exact: true }),
  ).toBeVisible();
});
