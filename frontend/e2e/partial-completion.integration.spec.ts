import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("record a finished preparation, reload and finish without charging twice", async ({
  page,
  request,
}) => {
  const tag = Math.random().toString(36).slice(2, 10);
  const registration = await request.post("/api/auth/register", {
    data: {
      username: "partial_" + tag,
      password: "correct-horse-battery",
      code: E2E_REGISTRATION_CODE,
    },
  });
  expect(registration.status()).toBe(201);
  const token = (await registration.json()).token as string;
  const headers = { authorization: "Bearer " + token };
  const flour = "flour " + tag;
  const doughResponse = await request.post("/api/recipes", {
    headers,
    data: {
      title: "Dough " + tag,
      yield_quantity: 1000,
      yield_unit: "g",
      ingredients: [{ item: flour, quantity: 600, unit: "g" }],
    },
  });
  expect(doughResponse.status()).toBe(201);
  const dough = await doughResponse.json();
  const pizzaResponse = await request.post("/api/recipes", {
    headers,
    data: {
      title: "Pizza " + tag,
      components: [
        {
          recipe_id: dough.id,
          recipe_created_at: dough.created_at,
          amount: 400,
          unit: "g",
          batch: "Base",
        },
      ],
    },
  });
  expect(pizzaResponse.status()).toBe(201);
  const pizza = await pizzaResponse.json();
  await request.post("/api/inventory", {
    headers,
    data: { item: flour, quantity: 1000, unit: "g" },
  });
  const sessionResponse = await request.post("/api/cooking-sessions", {
    headers,
    data: {
      title: "Partial dinner " + tag,
      dishes: [{ recipe_id: pizza.id, recipe_created_at: pizza.created_at }],
    },
  });
  expect(sessionResponse.status()).toBe(201);
  const session = await sessionResponse.json();
  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  await page.goto(`/cooking/${session.id}`);
  await page.getByRole("button", { name: "Pause session" }).click();
  await page
    .getByRole("button", { name: "Record finished components" })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("checkbox", { name: /Pizza.*Base/ }).check();
  await dialog.getByLabel(`flour ${tag} (g)`).fill("1200");
  await expect(dialog.getByText(/Short/).last()).toBeVisible();
  await dialog.getByLabel(`flour ${tag} (g)`).fill("240");
  await dialog.getByLabel("Actual yield (g)").last().fill("1000");
  await dialog.getByLabel("Used for this meal (g)").last().fill("400");
  await dialog.getByLabel("Retain for stock (g)").last().fill("600");
  await dialog
    .getByRole("button", { name: "Confirm partial recording" })
    .click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(page.getByText("Component recorded")).toHaveCount(1);
  await page.getByRole("button", { name: "Resume session" }).click();
  await page.getByRole("button", { name: "Mark as cooked" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Confirm recording" })
    .click();
  await expect(page.getByText("Session completed")).toBeVisible();
  const inventory = await (
    await request.get("/api/inventory", { headers })
  ).json();
  expect(
    inventory.find((row: { item: string }) => row.item === flour).quantity_base,
  ).toBe(760);
  const prepared = await (
    await request.get("/api/prepared-stock", { headers })
  ).json();
  expect(
    prepared.find((row: { recipe_id: number }) => row.recipe_id === dough.id)
      .quantity_base,
  ).toBe(600);
  await page.goto("/history");
  await expect(
    page.getByText(`Partial dinner ${tag} · Partial recording`),
  ).toBeVisible();
});
