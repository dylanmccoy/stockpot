import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("guided schedule survives reload and returning to self-paced cooking", async ({ page, request }) => {
  const credentials = { username: "schedule_" + Math.random().toString(36).slice(2, 10), password: "correct-horse-battery" };
  expect((await request.post("/api/auth/register", {
    data: { ...credentials, code: E2E_REGISTRATION_CODE },
  })).status()).toBe(201);
  const login = await request.post("/api/auth/login", { data: credentials });
  const { token } = await login.json();
  const created = await request.post("/api/recipes", {
    headers: { authorization: "Bearer " + token },
    data: { title: "Scheduled soup", ingredients: ["water"], steps: [
      { text: "Heat water", action: { label: "Heat", active_minutes: 5, passive_minutes: 10 } },
    ] },
  });
  expect(created.status()).toBe(201);
  const recipe = await created.json();
  await page.addInitScript((value) => localStorage.setItem("recipe.token", value), token);
  await page.goto("/recipes/" + recipe.id);
  await page.getByRole("link", { name: "Start self-paced cooking" }).click();
  await page.getByRole("button", { name: "Start cooking" }).click();
  await page.getByLabel("Track optional checks").check();
  await page.getByLabel("Heat water", { exact: true }).check();
  await page.getByLabel("Timer name").fill("Soup timer");
  await page.getByLabel("Minutes").fill("5");
  await page.getByRole("button", { name: "Start timer" }).click();
  await page.getByLabel("Schedule from").selectOption("ready_by");
  const target = new Date(Date.now() + 2 * 60 * 60 * 1000);
  const local = new Date(target.getTime() - target.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  await page.getByLabel("Ready by date and time").fill(local);
  await page.getByRole("button", { name: "Calculate schedule" }).click();
  await expect(page.getByText("Ready-by target", { exact: false })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("region", { name: "Guided schedule" }).getByText("5 min active")).toBeVisible();
  await page.getByRole("button", { name: "Return to self-paced cooking" }).click();
  await expect(page.getByText("Ready-by target", { exact: false })).toHaveCount(0);
  await expect(page.getByLabel("Heat water", { exact: true })).toBeChecked();
  await expect(page.getByText("Soup timer", { exact: false })).toBeVisible();
});
