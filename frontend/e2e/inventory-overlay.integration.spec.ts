import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("inventory overlay reads scaled shared demand without changing stock or history", async ({ page, request }) => {
  const auth = await request.post("/api/auth/register", { data: {
    username: "overlay_" + Math.random().toString(36).slice(2, 10),
    password: "correct-horse-battery", code: E2E_REGISTRATION_CODE,
  } });
  expect(auth.status()).toBe(201);
  const { token } = await auth.json();
  const headers = { authorization: "Bearer " + token };
  const created = await request.post("/api/recipes", { headers, data: {
    title: "Shared flour",
    ingredients: [
      { item: "flour", quantity: 100, unit: "g" },
      { item: "flour", quantity: 50, unit: "g" },
      { item: "milk", quantity: 100, unit: "ml" },
      { item: "salt", quantity: null, unit: null },
    ],
    steps: [{ text: "Mix", action: { label: "Mix", ingredient_positions: [0, 1, 2, 3] } }],
  } });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  for (const data of [
    { item: "flour", quantity: 200, unit: "g" },
    { item: "milk", quantity: 1, unit: "can" },
  ]) expect((await request.post("/api/inventory", { headers, data })).status()).toBe(201);
  const stock = async () => (await request.get("/api/inventory", { headers })).json();
  const history = async () => (await request.get("/api/cook-logs", { headers })).json();
  const before = await stock();
  const logs = await history();
  await page.addInitScript((value) => localStorage.setItem("recipe.token", value), token);
  await page.goto("/recipes/" + id);
  await page.getByRole("button", { name: "Engineering" }).click();
  await expect(page.getByText(/Combined need/)).toHaveCount(0);
  await page.getByRole("button", { name: "2", exact: true }).click();
  await page.getByLabel("Show inventory availability").check();
  const table = page.getByRole("table", { name: /engineering table/i });
  await expect(table.getByText(/Short.*Combined need 300 g.*200 g/)).toHaveCount(2);
  await expect(table.getByText(/Uncertain.*incompatible unit/)).toBeVisible();
  await expect(table.getByText("Unmeasured (to taste)")).toBeVisible();
  await page.getByRole("checkbox", { name: "Monochrome" }).check();
  await expect(table.getByText(/Short.*Combined need 300 g/)).toHaveCount(2);
  await page.getByRole("button", { name: "Vertical", exact: true }).click();
  await expect(page.getByRole("region", { name: "Vertical stages" }).getByText(/Combined need 300 g/)).toHaveCount(2);
  await page.getByLabel("Show inventory availability").uncheck();
  await expect(page.getByText(/Combined need/)).toHaveCount(0);
  expect(await stock()).toEqual(before);
  expect(await history()).toEqual(logs);
});
