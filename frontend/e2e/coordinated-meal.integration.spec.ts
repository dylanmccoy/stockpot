import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("coordinate a saved dinner around a serving time and resume its frozen schedule", async ({
  page,
  request,
}) => {
  const credentials = {
    username: "coord_" + Math.random().toString(36).slice(2, 10),
    password: "correct-horse-battery",
  };
  const registration = await request.post("/api/auth/register", {
    data: { ...credentials, code: E2E_REGISTRATION_CODE },
  });
  expect(registration.status()).toBe(201);
  const { token } = await (
    await request.post("/api/auth/login", { data: credentials })
  ).json();
  const headers = { authorization: "Bearer " + token };
  const recipes = [];
  for (const [title, active_minutes, passive_minutes] of [
    ["Steak", 3, 12],
    ["Potatoes", 5, 30],
    ["Asparagus", 2, 12],
    ["Sauce", 3, 12],
  ] as const) {
    const response = await request.post("/api/recipes", {
      headers,
      data: {
        title,
        servings: 4,
        steps: [
          {
            text: "Cook " + title,
            action: { label: title, active_minutes, passive_minutes },
          },
        ],
      },
    });
    expect(response.status()).toBe(201);
    recipes.push(await response.json());
  }
  const mealName = "Coordinated dinner " + credentials.username;
  const response = await request.post("/api/meals", {
    headers,
    data: {
      name: mealName,
      dishes: recipes.map((recipe) => ({
        recipe_id: recipe.id,
        recipe_created_at: recipe.created_at,
        portions: 4,
        included: true,
      })),
    },
  });
  expect(response.status()).toBe(201);
  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  await page.goto("/meals");
  await page.getByRole("button", { name: mealName, exact: true }).click();
  await page.getByRole("button", { name: "Plan guided meal" }).click();
  await page.getByLabel("Schedule meal from").selectOption("ready_by");
  const target = new Date(Date.now() + 3 * 60 * 60 * 1000);
  const local = new Date(target.getTime() - target.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
  await page.getByLabel("Meal ready by date and time").fill(local);
  await page.getByRole("button", { name: "Start guided meal" }).click();
  const schedule = page.getByRole("region", { name: "Guided schedule" });
  await expect(
    schedule.getByText("Ready-by target", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Common serving time" }),
  ).toContainText("Final plating and serving");
  for (const recipe of recipes)
    await expect(
      schedule.getByText(recipe.title, { exact: false }).first(),
    ).toBeVisible();
  const id = new URL(page.url()).pathname.split("/").at(-1);
  const first = await (
    await request.get("/api/cooking-sessions/" + id, { headers })
  ).json();
  await page.reload();
  await expect(
    schedule.getByText("Ready-by target", { exact: false }),
  ).toBeVisible();
  await page.getByLabel("Schedule from").selectOption("ready_by");
  const later = new Date(target.getTime() + 45 * 60000);
  const laterLocal = new Date(
    later.getTime() - later.getTimezoneOffset() * 60000,
  )
    .toISOString()
    .slice(0, 16);
  await page.getByLabel("Ready by date and time").fill(laterLocal);
  await page.getByRole("button", { name: "Calculate schedule" }).click();
  await expect
    .poll(async () => {
      const current = await (
        await request.get("/api/cooking-sessions/" + id, { headers })
      ).json();
      return (
        Date.parse(current.schedule.start) - Date.parse(first.schedule.start)
      );
    })
    .toBe(45 * 60000);
  await page
    .getByRole("button", { name: /Start task:/ })
    .first()
    .click();
  await page.reload();
  await expect(
    schedule.getByRole("button", { name: /Finish task:/ }).first(),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Return to self-paced cooking" })
    .click();
  await expect(
    schedule.getByText("Ready-by target", { exact: false }),
  ).toHaveCount(0);
});
