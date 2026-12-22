import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("review a frozen meal and record stock once", async ({
  page,
  request,
}) => {
  const tag = Math.random().toString(36).slice(2, 10);
  const flour = "flour " + tag;
  const registration = await request.post("/api/auth/register", {
    data: {
      username: "complete_" + tag,
      password: "correct-horse-battery",
      code: E2E_REGISTRATION_CODE,
    },
  });
  expect(registration.status()).toBe(201);
  const token = (await registration.json()).token as string;
  const headers = { authorization: "Bearer " + token };
  const created = await request.post("/api/recipes", {
    headers,
    data: {
      title: "Bread " + tag,
      ingredients: ["100 g " + flour],
    },
  });
  const recipe = await created.json();
  expect(created.status()).toBe(201);
  const inventory = await request.post("/api/inventory", {
    headers,
    data: { item: flour, quantity: 80, unit: "g" },
  });
  expect(inventory.status()).toBe(201);
  const sessionResponse = await request.post("/api/cooking-sessions", {
    headers,
    data: {
      title: "Dinner " + tag,
      dishes: [{ recipe_id: recipe.id, recipe_created_at: recipe.created_at }],
    },
  });
  expect(sessionResponse.status()).toBe(201);
  const session = await sessionResponse.json();
  await request.put(`/api/recipes/${recipe.id}`, {
    headers,
    data: { title: "Edited", ingredients: ["900 g " + flour] },
  });
  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  await page.goto(`/cooking/${session.id}`);
  await page.getByRole("button", { name: "Mark as cooked" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("need 100");
  await expect(dialog).toContainText("available 80");
  await dialog.getByRole("button", { name: "Confirm recording" }).click();
  await expect(page.getByText("Session completed")).toBeVisible();
  await page.goto("/history");
  const record = page.locator("details").filter({ hasText: "Dinner " + tag });
  await record.locator("summary").click();
  await expect(record.getByText(/requested 100.*deducted 80/)).toBeVisible();
  const stock = await (await request.get("/api/inventory", { headers })).json();
  expect(
    stock.find((row: { item: string }) => row.item === flour).quantity_base,
  ).toBe(0);
});
