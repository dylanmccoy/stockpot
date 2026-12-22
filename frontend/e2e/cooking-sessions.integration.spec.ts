import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("resume a saved cooking snapshot on another signed-in device", async ({
  page,
  request,
  browser,
  baseURL,
}) => {
  const tag = Math.random().toString(36).slice(2, 10);
  const credentials = {
    username: `cook_${tag}`,
    password: "correct-horse-battery",
  };
  const registered = await request.post("/api/auth/register", {
    data: { ...credentials, code: E2E_REGISTRATION_CODE },
  });
  expect(registered.status()).toBe(201);
  const login = await request.post("/api/auth/login", { data: credentials });
  const { token } = await login.json();
  const headers = { authorization: `Bearer ${token}` };
  const created = await request.post("/api/recipes", {
    headers,
    data: {
      title: `Dough ${tag}`,
      ingredients: ["200 g flour"],
      steps: [
        { text: "Mix", action: { label: "Mix", ingredient_positions: [0] } },
        "Rest",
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
  await page.getByRole("link", { name: "Start self-paced cooking" }).click();
  await page.getByRole("button", { name: "Start cooking" }).click();
  await expect(
    page.getByRole("heading", { name: recipe.title, level: 1 }),
  ).toBeVisible();
  const sessionUrl = page.url();
  await page.getByLabel("Show engineering view").check();
  await expect(page.getByRole("table")).toBeVisible();
  await page.getByLabel("Show engineering view").uncheck();
  await page.getByLabel("Track optional checks").check();
  await page.getByLabel("Mix", { exact: true }).check();
  await page.getByLabel("Timer name").fill("Rest");
  await page.getByLabel("Minutes").fill("2");
  await page.getByRole("button", { name: "Start timer" }).click();
  await expect(page.getByText("Rest", { exact: true }).last()).toBeVisible();
  await page.getByRole("button", { name: "Pause session" }).click();
  await expect(page.getByText("Session paused")).toBeVisible();
  const edited = await request.put(`/api/recipes/${recipe.id}`, {
    headers,
    data: {
      title: "Changed source",
      ingredients: ["300 g flour"],
      steps: ["Bake"],
    },
  });
  expect(edited.status()).toBe(200);
  const secondLogin = await request.post("/api/auth/login", {
    data: credentials,
  });
  const secondToken = (await secondLogin.json()).token as string;
  const device = await browser.newContext({ baseURL });
  try {
    await device.addInitScript(
      (value) => localStorage.setItem("recipe.token", value),
      secondToken,
    );
    const other = await device.newPage();
    await other.goto("/cooking");
    await other.getByRole("link", { name: recipe.title }).click();
    await expect(other.getByText("Session paused")).toBeVisible();
    await expect(other.getByLabel("Mix", { exact: true })).toBeChecked();
    await expect(other.getByText("Changed source")).toHaveCount(0);
    await other.getByRole("button", { name: "Resume session" }).click();
    await expect(other.getByText("Session active")).toBeVisible();
    await page.getByRole("button", { name: "Resume session" }).click();
    await expect(page.getByRole("alert")).toContainText(
      "changed on another device",
    );
    await page.getByRole("button", { name: "Reload session" }).click();
    await expect(page.getByText("Session active")).toBeVisible();
    await other.clock.setFixedTime(new Date(Date.now() + 180_000));
    await expect(other.getByText("Elapsed")).toBeVisible();
    await other.getByRole("button", { name: "Pause timer" }).click();
    await expect(other.getByText("(paused)", { exact: false })).toBeVisible();
    await other.getByRole("button", { name: "Abandon session" }).click();
    await other.getByRole("button", { name: "Confirm abandonment" }).click();
    await expect(other.getByText("Session abandoned")).toBeVisible();
    const logs = await (
      await request.get(`/api/recipes/${recipe.id}/cook-logs`, { headers })
    ).json();
    expect(logs).toEqual([]);
  } finally {
    await device.close();
  }
  await page.goto(sessionUrl);
  await expect(page.getByText("Session abandoned")).toBeVisible();
});
