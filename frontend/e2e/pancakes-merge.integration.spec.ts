import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("pancakes keep dry and wet paths merged and scale portions", async ({
  page,
  request,
}) => {
  const tag = Math.random().toString(36).slice(2, 10);
  const credentials = {
    username: `pancake_${tag}`,
    password: "correct-horse-battery",
  };
  const registered = await request.post("/api/auth/register", {
    data: { ...credentials, code: E2E_REGISTRATION_CODE },
  });
  expect(registered.status()).toBe(201);
  const { token } = await (
    await request.post("/api/auth/login", { data: credentials })
  ).json();
  const headers = { authorization: `Bearer ${token}` };
  const created = await request.post("/api/recipes", {
    headers,
    data: {
      title: `Pancakes ${tag}`,
      ingredients: [
        { item: "flour", quantity: 200, unit: "g" },
        { item: "sugar", quantity: 50, unit: "g" },
        { item: "milk", quantity: 300, unit: "ml" },
        { item: "egg", quantity: 2, unit: "count" },
      ],
      steps: [
        {
          text: "Whisk the dry ingredients.",
          action: {
            label: "Whisk dry",
            ingredient_positions: [0, 1],
            output_name: "Dry mix",
          },
        },
        {
          text: "Whisk the wet ingredients.",
          action: {
            label: "Whisk wet",
            ingredient_positions: [2, 3],
            output_name: "Wet mix",
          },
        },
        {
          text: "Combine the mixes and rest.",
          action: {
            label: "Combine",
            input_step_positions: [0, 1],
            active_minutes: 5,
            passive_minutes: 10,
          },
        },
      ],
    },
  });
  expect(created.status()).toBe(201);
  const recipe = await created.json();

  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  await page.goto(`/recipes/${recipe.id}`);
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  const table = page.getByRole("table", { name: /engineering table/i });
  await expect(table).toBeVisible();
  await expect(
    table.getByText("Combine", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    table.getByRole("button", { name: "Trace flour" }),
  ).toBeVisible();
  await page
    .getByRole("group", { name: "Multiplier" })
    .getByRole("button", { name: "2", exact: true })
    .click();
  await expect(table.getByText("400 g", { exact: true })).toBeVisible();
  await expect(table.getByText("600 ml", { exact: true })).toBeVisible();
  await expect(table.getByText("100 g", { exact: true })).toBeVisible();
});
