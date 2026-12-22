import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("record yield, choose a purchase, then record prepared stock use", async ({
  page,
  request,
}) => {
  const tag = Math.random().toString(36).slice(2, 10);
  const registration = await request.post("/api/auth/register", {
    data: {
      username: "prepared_" + tag,
      password: "correct-horse-battery",
      code: E2E_REGISTRATION_CODE,
    },
  });
  expect(registration.status()).toBe(201);
  const token = (await registration.json()).token as string;
  const headers = { authorization: "Bearer " + token };
  const sauceResponse = await request.post("/api/recipes", {
    headers,
    data: {
      title: "Sauce " + tag,
      yield_quantity: 200,
      yield_unit: "g",
      ingredients: [{ item: "Tomato", quantity: 100, unit: "g" }],
    },
  });
  const sauce = await sauceResponse.json();
  const parentResponse = await request.post("/api/recipes", {
    headers,
    data: {
      title: "Pasta " + tag,
      components: [
        {
          recipe_id: sauce.id,
          recipe_created_at: sauce.created_at,
          amount: 200,
          unit: "g",
          batch: "Sauce",
        },
      ],
    },
  });
  const parent = await parentResponse.json();
  const meal = await request.post("/api/meals", {
    headers,
    data: {
      name: "Dinner " + tag,
      dishes: [{ recipe_id: parent.id, recipe_created_at: parent.created_at }],
    },
  });
  expect(meal.status()).toBe(201);
  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  await page.goto("/inventory");
  await page.getByLabel("Source recipe").selectOption(String(sauce.id));
  await page.getByLabel("Actual yield").fill("200");
  await page.getByLabel("Used now").fill("50");
  await expect(page.getByLabel("Retained for inventory")).toHaveValue("150");
  await page.getByRole("button", { name: "Record yield" }).click();
  await expect(page.getByText("Sauce " + tag + " · 150 g")).toBeVisible();
  await page.goto("/meals");
  await page.getByRole("button", { name: "Dinner " + tag }).click();
  await page.getByRole("button", { name: "Check availability" }).click();
  await expect(
    page.getByText("Need 200 g · Use 150 · Make 50 · Buy 0"),
  ).toBeVisible();
  await page.getByLabel("Source for Sauce " + tag).selectOption("buy_balance");
  await expect(
    page.getByText("Need 200 g · Use 150 · Make 0 · Buy 50"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Create grocery list" }).click();
  await expect(
    page.getByRole("link", { name: "Open created grocery list" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Start self-paced cooking" }).click();
  await page.getByRole("button", { name: "Record stock use" }).click();
  await expect(page.getByText(/Use recorded/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/Use recorded/)).toBeVisible();
  const stock = await (
    await request.get("/api/prepared-stock", { headers })
  ).json();
  expect(
    stock.find((row: { recipe_id: number }) => row.recipe_id === sauce.id)
      .quantity,
  ).toBe(0);
});
