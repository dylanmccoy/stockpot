import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("format preferences survive reload and stay personal", async ({
  page,
  request,
}) => {
  async function register() {
    const response = await request.post("/api/auth/register", {
      data: {
        username: `format_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
        password: "correct-horse-battery",
        code: E2E_REGISTRATION_CODE,
      },
    });
    expect(response.status()).toBe(201);
    return ((await response.json()) as { token: string }).token;
  }

  const first = await register();
  const second = await register();
  const headers = { authorization: `Bearer ${first}` };
  const created = await request.post("/api/recipes", {
    headers,
    data: {
      title: "Format pancakes",
      ingredients: [{ item: "flour", quantity: 100, unit: "g" }],
      steps: [
        {
          text: "Mix flour",
          action: { label: "Mix", ingredient_positions: [0] },
        },
      ],
    },
  });
  expect(created.status()).toBe(201);
  const recipe = (await created.json()) as { id: number; updated_at: string };
  const setReader = async (token: string) => {
    await page.evaluate(
      (value) => localStorage.setItem("recipe.token", value),
      token,
    );
    await page.reload();
  };
  await page.goto("/login");
  await page.evaluate(
    (value) => localStorage.setItem("recipe.token", value),
    first,
  );
  await page.goto(`/recipes/${recipe.id}`);
  await expect(
    page.getByRole("heading", { name: "Ingredients" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "2", exact: true }).click();
  await page.getByRole("button", { name: "Engineering" }).click();
  await expect(
    page.getByRole("table", { name: /engineering table/i }),
  ).toContainText("200 g");
  await expect
    .poll(async () => {
      const response = await request.get("/api/preferences/formats", {
        headers,
      });
      return (await response.json()).recipe_overrides[String(recipe.id)];
    })
    .toBe("engineering");
  await page.reload();
  await expect(
    page.getByRole("table", { name: /engineering table/i }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Use default for this recipe" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Ingredients" }),
  ).toBeVisible();
  await expect
    .poll(async () => {
      const response = await request.get("/api/preferences/formats", {
        headers,
      });
      return (await response.json()).recipe_overrides[String(recipe.id)];
    })
    .toBeUndefined();
  await setReader(second);
  await expect(
    page.getByRole("heading", { name: "Ingredients" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Engineering" }).click();
  await expect(
    page.getByRole("table", { name: /engineering table/i }),
  ).toBeVisible();
  const unchanged = await request.get(`/api/recipes/${recipe.id}`, { headers });
  expect((await unchanged.json()).updated_at).toBe(recipe.updated_at);

  await page.getByRole("link", { name: "Start self-paced cooking" }).click();
  await page.getByRole("button", { name: "Start cooking" }).click();
  await page.getByLabel("Track optional checks").check();
  await page.getByLabel("Mix flour", { exact: true }).check();
  await page.getByLabel("Timer name").fill("Rest");
  await page.getByLabel("Minutes").fill("2");
  await page.getByRole("button", { name: "Start timer" }).click();
  await page.getByLabel("Show engineering view").check();
  await expect(
    page.getByRole("table", { name: /engineering table/i }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Vertical", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Vertical stages" }),
  ).toBeVisible();
  await expect(page.getByLabel("Mix flour", { exact: true })).toBeChecked();
  await expect(page.getByRole("button", { name: "Pause timer" })).toBeVisible();
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await page.getByLabel("Show engineering view").uncheck();
  await expect(page.getByLabel("Mix flour", { exact: true })).toBeChecked();
  await expect(page.getByRole("button", { name: "Pause timer" })).toBeVisible();
  await expect(page.getByText("Session active")).toBeVisible();
});

test("switching formats keeps the chosen scale", async ({ page, request }) => {
  const username = `scale_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const registered = await request.post("/api/auth/register", {
    data: {
      username,
      password: "correct-horse-battery",
      code: E2E_REGISTRATION_CODE,
    },
  });
  expect(registered.status()).toBe(201);
  const token = ((await registered.json()) as { token: string }).token;
  const created = await request.post("/api/recipes", {
    headers: { authorization: `Bearer ${token}` },
    data: {
      title: "Scale pancakes",
      ingredients: [{ item: "flour", quantity: 100, unit: "g" }],
      steps: [
        {
          text: "Mix flour",
          action: { label: "Mix", ingredient_positions: [0] },
        },
      ],
    },
  });
  expect(created.status()).toBe(201);
  const recipe = (await created.json()) as { id: number };
  await page.goto("/login");
  await page.evaluate(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  await page.goto(`/recipes/${recipe.id}`);

  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  await page.getByRole("button", { name: "2", exact: true }).click();
  await expect(
    page.getByRole("table", { name: /engineering table/i }),
  ).toContainText("200 g");
  await page.getByRole("button", { name: "Traditional", exact: true }).click();
  // The availability table shows the same amount once it loads.
  await expect(
    page
      .getByRole("region", { name: "Ingredients", exact: true })
      .getByText("200 g", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  await expect(
    page.getByRole("table", { name: /engineering table/i }),
  ).toContainText("200 g");
});
