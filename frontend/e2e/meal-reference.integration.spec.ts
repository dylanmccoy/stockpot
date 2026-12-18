import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("read a saved steak dinner and a temporary variation without starting cooking", async ({
  page,
  request,
}, testInfo) => {
  const tag = Math.random().toString(36).slice(2, 10);
  const credentials = {
    username: "meal_" + tag,
    password: "correct-horse-battery",
  };
  const registered = await request.post("/api/auth/register", {
    data: { ...credentials, code: E2E_REGISTRATION_CODE },
  });
  expect(registered.status()).toBe(201);
  const token = (await registered.json()).token as string;
  const headers = { authorization: "Bearer " + token };
  const definitions = [
    {
      title: "Pan-seared steak",
      ingredients: [{ item: "steak", quantity: 4, unit: "each" }],
      action: "Sear steak",
    },
    {
      title: "Garlic mashed potatoes",
      ingredients: [
        { item: "potatoes", quantity: 900, unit: "g" },
        { item: "butter", quantity: 80, unit: "g" },
      ],
      action: "Mash potatoes",
    },
    {
      title: "Roasted asparagus",
      ingredients: [{ item: "asparagus", quantity: 400, unit: "g" }],
      action: "Roast asparagus",
    },
    {
      title: "Peppercorn sauce",
      ingredients: [
        {
          item: "butter",
          quantity: 10,
          unit: "g",
          alternatives: [{ item: "olive oil", quantity: 15, unit: "ml" }],
        },
      ],
      action: "Simmer sauce",
    },
  ];
  const recipes = [];
  for (const definition of definitions) {
    const response = await request.post("/api/recipes", {
      headers,
      data: {
        title: definition.title,
        servings: 4,
        ingredients: definition.ingredients,
        steps: [
          {
            text: definition.action,
            action: {
              label: definition.action,
              ingredient_positions: definition.ingredients.map((_, i) => i),
            },
          },
        ],
      },
    });
    expect(response.status()).toBe(201);
    recipes.push(await response.json());
  }
  const saved = await request.post("/api/meals", {
    headers,
    data: {
      name: "Steak dinner " + tag,
      dishes: recipes.map((recipe) => ({
        recipe_id: recipe.id,
        recipe_created_at: recipe.created_at,
        portions: 4,
        included: true,
      })),
    },
  });
  expect(saved.status()).toBe(201);
  const meal = await saved.json();

  const login = await request.post("/api/auth/login", { data: credentials });
  const secondToken = (await login.json()).token as string;
  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    secondToken,
  );
  await page.goto("/meals");
  await page.getByRole("button", { name: "Steak dinner " + tag }).click();
  await page
    .getByRole("button", { name: "View meal engineering table" })
    .click();
  const table = page.getByRole("table", { name: "Meal engineering table" });
  await expect(table).toBeVisible();
  for (const definition of definitions)
    await expect(
      table.getByText(definition.title, { exact: false }).first(),
    ).toBeVisible();
  await page.getByLabel("Serving time for this run").fill("18:30");
  await expect(page.getByText(/Common serving point.*18:30/)).toBeVisible();
  await page.getByLabel("Portions").nth(1).fill("6");
  await page
    .getByRole("checkbox", { name: "Include this run" })
    .nth(2)
    .uncheck();
  await expect(table.getByText("1350 g")).toBeVisible();
  await expect(table.getByText("120 g")).toBeVisible();
  await expect(table.getByText("10 g")).toBeVisible();
  await page
    .getByLabel("Choice for butter")
    .selectOption({ label: "olive oil · 15 ml" });
  await expect(table.getByText("15 ml")).toBeVisible();
  await page.getByLabel("Choice for butter").selectOption("-1");
  await expect(table.getByText("10 g")).toBeVisible();
  await expect(table.getByText(/Roasted asparagus/)).toHaveCount(0);
  await expect(table.getByText(/\[D2-1\]/).first()).toBeVisible();
  await page.getByRole("button", { name: "Group dishes" }).click();
  await page
    .getByText("Garlic mashed potatoes · 6 portions", { exact: true })
    .click();
  await expect(page.getByText("120 g")).toBeVisible();
  await page.getByRole("button", { name: "Full table" }).click();
  await expect(table).toBeVisible();
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(table).toBeVisible();
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(table).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    )
    .toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByRole("heading", { name: "Vertical stages" }),
  ).toHaveCount(3);
  await page.getByRole("button", { name: "Traditional", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Instructions" })).toHaveCount(
    3,
  );
  await expect(
    page
      .getByRole("region", { name: "Meal reference" })
      .getByText(/Roasted asparagus/),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  await page.getByRole("button", { name: "Table", exact: true }).click();
  const scrollRegion = page.getByRole("region", {
    name: "Scrollable Meal engineering table",
  });
  await expect(scrollRegion).toBeVisible();
  await expect(table.getByText("120 g")).toBeVisible();
  expect(
    await scrollRegion.evaluate(
      (element) => getComputedStyle(element).overflowX,
    ),
  ).toBe("auto");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);

  await page.getByRole("button", { name: "Kitchen reference" }).click();
  const kitchen = page.getByRole("dialog", { name: "Steak dinner " + tag });
  await expect(kitchen).toBeVisible();
  await kitchen.getByLabel("Text size").selectOption("extra");
  await kitchen.getByLabel("Appearance").selectOption("dark");
  await kitchen.getByLabel("Monochrome").check();
  await expect(
    kitchen.getByRole("table", { name: "Meal engineering table" }),
  ).toBeVisible();
  await kitchen.getByRole("button", { name: "Vertical" }).click();
  await expect(
    kitchen.getByRole("heading", { name: "Vertical stages" }),
  ).toHaveCount(3);
  await kitchen.getByRole("button", { name: "Group dishes" }).click();
  await kitchen.getByRole("button", { name: "Exit kitchen reference" }).click();
  await page.getByRole("button", { name: "Traditional", exact: true }).click();
  await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
  const sheet = page.locator("[data-print-sheet]");
  await expect(sheet).toContainText("Pan-seared steak");
  await expect(sheet).toContainText("Garlic mashed potatoes");
  await expect(sheet).toContainText("Peppercorn sauce");
  await expect(sheet).not.toContainText("Roasted asparagus");
  await expect(sheet).toContainText("[D2-1]");
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  await page.emulateMedia({ media: "print" });
  await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
  await expect(sheet).toBeVisible();
  await expect(sheet.locator("thead").first()).toHaveCSS(
    "display",
    "table-header-group",
  );
  await expect(sheet).not.toContainText("Roasted asparagus");
  const pdf = await page.pdf({
    path: testInfo.outputPath("steak-dinner.pdf"),
    format: "A4",
    preferCSSPageSize: true,
  });
  expect(
    (pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length,
  ).toBeGreaterThanOrEqual(3);

  const savedAgain = await (
    await request.get(`/api/meals/${meal.id}`, { headers })
  ).json();
  expect(
    savedAgain.dishes.map((dish: { portions: number; included: boolean }) => [
      dish.portions,
      dish.included,
    ]),
  ).toEqual([
    [4, true],
    [4, true],
    [4, true],
    [4, true],
  ]);
  for (const recipe of recipes) {
    const sessions = await (
      await request.get(`/api/cooking-sessions?recipe_id=${recipe.id}`, {
        headers,
      })
    ).json();
    expect(sessions).toEqual([]);
  }
});
