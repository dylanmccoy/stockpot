import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("working substitutions and omitted garnish reach shopping and deductions", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const tag = Math.random().toString(36).slice(2, 10);
  const auth = await request.post("/api/auth/register", {
    data: {
      username: `choices_${tag}`,
      password: "correct-horse-battery",
      code: E2E_REGISTRATION_CODE,
    },
  });
  expect(auth.status()).toBe(201);
  const { token } = await auth.json();
  const headers = { authorization: `Bearer ${token}` };
  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  const butter = `butter ${tag}`;
  const oil = `olive oil ${tag}`;
  const parsley = `parsley ${tag}`;
  const recipeResponse = await request.post("/api/recipes", {
    headers,
    data: {
      title: `Potatoes ${tag}`,
      servings: 2,
      ingredients: [
        {
          item: butter,
          quantity: 20,
          unit: "g",
          alternatives: [{ item: oil, quantity: 15, unit: "ml" }],
        },
        { item: parsley, quantity: 5, unit: "g", optional: true },
      ],
      steps: [
        {
          text: `Mix in the ${butter}.`,
          action: { label: "Mix", ingredient_positions: [0] },
        },
        {
          text: `Garnish with ${parsley}.`,
          action: { label: "Garnish", ingredient_positions: [1] },
        },
      ],
    },
  });
  expect(recipeResponse.status()).toBe(201);
  const recipe = await recipeResponse.json();
  const oilId: string = recipe.ingredients[0].alternatives[0].id;
  for (const [item, quantity, unit] of [
    [butter, 100, "g"],
    [oil, 10, "ml"],
    [parsley, 50, "g"],
  ]) {
    const response = await request.post("/api/inventory", {
      headers,
      data: { item, quantity, unit },
    });
    expect(response.status()).toBe(201);
  }
  await page.goto(`/recipes/${recipe.id}`);
  await page.getByLabel(`Choice for ${butter}`).selectOption(oilId);
  await page.getByLabel(`Choice for ${parsley}`).selectOption("omit");
  await expect(page.getByText(`Mix in the ${oil}.`)).toBeVisible();
  await expect(page.getByText(`Garnish with ${parsley}.`)).toHaveCount(0);
  await page.getByLabel("Show action details").press("Space");
  await expect(page.getByLabel(`Choice for ${butter}`)).toHaveValue(oilId);
  await expect(page.getByLabel(`Choice for ${parsley}`)).toHaveValue("omit");
  const groceryRequest = page.waitForResponse(
    (r) => r.url().endsWith("/api/grocery") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Create grocery list" }).click();
  const grocery = await groceryRequest;
  expect(grocery.status()).toBe(201);
  expect(
    (await grocery.json()).items.map(
      (line: { item: string; quantity: number; unit: string }) => [
        line.item,
        line.quantity,
        line.unit,
      ],
    ),
  ).toEqual([[oil, 5, "ml"]]);
  const refill = await request.post("/api/inventory", {
    headers,
    data: { item: oil, quantity: 90, unit: "ml" },
  });
  expect(refill.status()).toBe(201);
  await page.goBack();
  await expect(page.getByLabel(`Choice for ${butter}`)).toHaveValue(oilId);
  const cookRequest = page.waitForResponse((r) =>
    r.url().endsWith(`/api/recipes/${recipe.id}/cook`),
  );
  await page
    .getByRole("button", { name: "Mark as cooked & update inventory" })
    .click();
  const cooked = await cookRequest;
  expect(cooked.status()).toBe(201);
  expect(
    (await cooked.json()).deductions.map(
      (d: { item: string; deducted: number }) => [d.item, d.deducted],
    ),
  ).toEqual([[oil, 15]]);
  const stock = await (await request.get("/api/inventory", { headers })).json();
  expect(
    stock
      .filter((row: { item: string }) =>
        [butter, oil, parsley].includes(row.item),
      )
      .map((row: { item: string; quantity_base: number }) => [
        row.item,
        row.quantity_base,
      ])
      .sort(),
  ).toEqual(
    [
      [butter, 100],
      [oil, 85],
      [parsley, 50],
    ].sort(),
  );
  await page.goto(`/recipes/${recipe.id}`);
  await expect(page.getByLabel(`Choice for ${butter}`)).toHaveValue("-1");
  await expect(page.getByLabel(`Choice for ${parsley}`)).toHaveValue("-1");
  await expect(page.getByText(`Garnish with ${parsley}.`)).toBeVisible();
  const saved = await (
    await request.get(`/api/recipes/${recipe.id}`, { headers })
  ).json();
  expect(saved.ingredients).toEqual(recipe.ingredients);
  expect(saved.steps).toEqual(recipe.steps);

  const mealName = `Potato dinner ${tag}`;
  const mealResponse = await request.post("/api/meals", {
    headers,
    data: {
      name: mealName,
      dishes: [
        {
          recipe_id: recipe.id,
          recipe_created_at: recipe.created_at,
          included: true,
        },
      ],
    },
  });
  expect(mealResponse.status()).toBe(201);
  await page.goto("/meals");
  await page.getByRole("button", { name: mealName }).click();
  await page.getByLabel(`Choice for ${butter}`).selectOption(oilId);
  await page
    .getByRole("link", { name: "Open traditional recipe at this scale" })
    .click();
  await expect(page.getByLabel(`Choice for ${butter}`)).toHaveValue(oilId);
  await page.getByLabel(`Choice for ${butter}`).selectOption("-1");
  await page.goBack();
  await expect(page.getByLabel(`Choice for ${butter}`)).toHaveValue("-1");
});
