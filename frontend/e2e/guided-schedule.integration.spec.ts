import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("guided schedule survives reload and returning to self-paced cooking", async ({
  page,
  request,
}) => {
  const credentials = {
    username: "schedule_" + Math.random().toString(36).slice(2, 10),
    password: "correct-horse-battery",
  };
  expect(
    (
      await request.post("/api/auth/register", {
        data: { ...credentials, code: E2E_REGISTRATION_CODE },
      })
    ).status(),
  ).toBe(201);
  const login = await request.post("/api/auth/login", { data: credentials });
  const { token } = await login.json();
  const created = await request.post("/api/recipes", {
    headers: { authorization: "Bearer " + token },
    data: {
      title: "Scheduled soup",
      ingredients: ["water"],
      steps: [
        {
          text: "Heat water",
          action: {
            label: "Heat",
            active_minutes: 5,
            passive_minutes: 10,
            equipment: ["Mixer"],
          },
        },
        {
          text: "Serve soup",
          action: { label: "Serve", active_minutes: 1, passive_minutes: 0 },
        },
      ],
    },
  });
  expect(created.status()).toBe(201);
  const recipe = await created.json();
  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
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
  const local = new Date(target.getTime() - target.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
  await page.getByLabel("Ready by date and time").fill(local);
  await page.getByRole("button", { name: "Calculate schedule" }).click();
  await expect(
    page.getByText("Ready-by target", { exact: false }),
  ).toBeVisible();
  const schedule = page.getByRole("region", { name: "Guided schedule" });
  await schedule.getByRole("button", { name: /Start task:/ }).click();
  await expect(
    schedule.getByRole("button", { name: /Finish task:/ }),
  ).toBeVisible();
  await schedule.getByRole("button", { name: "Refresh estimates" }).click();
  await page.reload();
  await expect(schedule.getByText("5 min active")).toBeVisible();
  await page.getByLabel("Show engineering view").check();
  await expect(
    page.getByRole("table", { name: /engineering table/i }),
  ).toBeVisible();
  await expect(
    schedule.getByRole("button", { name: /Finish task:/ }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Pause timer" })).toBeVisible();
  await page.getByLabel("Show engineering view").uncheck();
  await expect(page.getByLabel("Heat water", { exact: true })).toBeChecked();
  await schedule.getByRole("button", { name: /Finish task:/ }).click();
  // The checked step already completed Heat, so name the task just finished.
  await expect(
    schedule.getByRole("button", { name: "Completed: Scheduled soup · Serve" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Return to self-paced cooking" })
    .click();
  await expect(page.getByText("Ready-by target", { exact: false })).toHaveCount(
    0,
  );
  await expect(page.getByLabel("Heat water", { exact: true })).toBeChecked();
  await expect(page.getByText("Soup timer", { exact: false })).toBeVisible();
});

test("linked preparation appears before its parent in the saved schedule", async ({
  page,
  request,
}) => {
  const credentials = {
    username: "linked_" + Math.random().toString(36).slice(2, 10),
    password: "correct-horse-battery",
  };
  expect(
    (
      await request.post("/api/auth/register", {
        data: { ...credentials, code: E2E_REGISTRATION_CODE },
      })
    ).status(),
  ).toBe(201);
  const { token } = await (
    await request.post("/api/auth/login", { data: credentials })
  ).json();
  const headers = { authorization: "Bearer " + token };
  const sauceResponse = await request.post("/api/recipes", {
    headers,
    data: {
      title: "Linked sauce",
      yield_quantity: 1,
      yield_unit: "unit",
      steps: [
        {
          text: "Simmer sauce",
          action: { label: "Simmer", active_minutes: 5, passive_minutes: 10 },
        },
      ],
    },
  });
  expect(sauceResponse.status()).toBe(201);
  const sauce = await sauceResponse.json();
  const dinnerResponse = await request.post("/api/recipes", {
    headers,
    data: {
      title: "Linked dinner",
      steps: [
        {
          text: "Preheat oven",
          action: { label: "Preheat", active_minutes: 1, passive_minutes: 5 },
        },
        {
          text: "Serve dinner",
          action: { label: "Serve", active_minutes: 3, passive_minutes: 0 },
        },
      ],
      components: [
        {
          recipe_id: sauce.id,
          recipe_created_at: sauce.created_at,
          amount: 1,
          unit: "unit",
          batch: "Sauce",
        },
      ],
    },
  });
  expect(dinnerResponse.status()).toBe(201);
  const dinner = await dinnerResponse.json();
  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  await page.goto("/recipes/" + dinner.id);
  await page.getByRole("link", { name: "Start self-paced cooking" }).click();
  await page.getByRole("button", { name: "Start cooking" }).click();
  await expect(
    page.getByText("Linked preparation · Sauce for Linked dinner"),
  ).toBeVisible();
  await page
    .getByRole("group", { name: "Use Sauce in Linked dinner at" })
    .getByRole("checkbox", { name: "Preheat oven" })
    .uncheck();
  await page.getByRole("button", { name: "Calculate schedule" }).click();
  const schedule = page.getByRole("region", { name: "Guided schedule" });
  await expect(
    schedule.getByText("Linked sauce · Sauce · Simmer"),
  ).toBeVisible();
  await expect(schedule.getByText("Linked dinner · Serve")).toBeVisible();
  await page.reload();
  await expect(
    schedule.getByText("Linked sauce · Sauce · Simmer"),
  ).toBeVisible();
  await expect(
    page
      .getByRole("group", { name: "Use Sauce in Linked dinner at" })
      .getByRole("checkbox", { name: "Preheat oven" }),
  ).not.toBeChecked();
  const id = new URL(page.url()).pathname.split("/").at(-1);
  const session = await (
    await request.get("/api/cooking-sessions/" + id, { headers })
  ).json();
  const tasks = session.schedule.tasks;
  const sauceTask = tasks.find(
    (task: { dish: string }) => task.dish === "Linked sauce · Sauce",
  );
  const dinnerTask = tasks.find(
    (task: { dish: string; label: string }) =>
      task.dish === "Linked dinner" && task.label === "Serve",
  );
  const preheat = tasks.find(
    (task: { label: string }) => task.label === "Preheat",
  );
  expect(Date.parse(dinnerTask.start)).toBeGreaterThanOrEqual(
    Date.parse(sauceTask.end),
  );
  expect(Date.parse(preheat.start)).toBeLessThan(Date.parse(sauceTask.end));
  expect(
    Object.keys(session.progress.schedule_request.component_consumers),
  ).toHaveLength(1);
});

test("guided scheduling respects prepared stock without consuming it", async ({
  page,
  request,
}) => {
  const credentials = {
    username: "stock_" + Math.random().toString(36).slice(2, 10),
    password: "correct-horse-battery",
  };
  expect(
    (
      await request.post("/api/auth/register", {
        data: { ...credentials, code: E2E_REGISTRATION_CODE },
      })
    ).status(),
  ).toBe(201);
  const { token } = await (
    await request.post("/api/auth/login", { data: credentials })
  ).json();
  const headers = { authorization: "Bearer " + token };
  const sauceResponse = await request.post("/api/recipes", {
    headers,
    data: {
      title: "Stored sauce",
      yield_quantity: 200,
      yield_unit: "g",
      steps: [
        {
          text: "Simmer",
          action: { label: "Simmer", active_minutes: 5, passive_minutes: 10 },
        },
      ],
    },
  });
  expect(sauceResponse.status()).toBe(201);
  const sauce = await sauceResponse.json();
  expect(
    (
      await request.post("/api/prepared-stock/yield", {
        headers,
        data: {
          request_key: "browser-yield",
          recipe_id: sauce.id,
          recipe_created_at: sauce.created_at,
          actual: 150,
          used_now: 0,
          retained: 150,
          unit: "g",
        },
      })
    ).status(),
  ).toBe(201);
  const dinnerResponse = await request.post("/api/recipes", {
    headers,
    data: {
      title: "Pasta with sauce",
      steps: [
        {
          text: "Serve pasta",
          action: { label: "Serve", active_minutes: 3, passive_minutes: 0 },
        },
      ],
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
  expect(dinnerResponse.status()).toBe(201);
  const dinner = await dinnerResponse.json();
  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  await page.goto("/recipes/" + dinner.id);
  await page.getByRole("link", { name: "Start self-paced cooking" }).click();
  await page.getByRole("button", { name: "Start cooking" }).click();
  await expect(
    page.getByRole("heading", { name: "Prepared components" }),
  ).toBeVisible();
  await expect(page.getByText("Use 150 g", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Calculate schedule" }).click();
  await expect(
    page
      .getByRole("region", { name: "Guided schedule" })
      .getByText("Stored sauce · Sauce · Simmer"),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Record stock use" }),
  ).toBeVisible();
  const stock = await (
    await request.get("/api/prepared-stock", { headers })
  ).json();
  expect(
    stock.find((row: { recipe_id: number }) => row.recipe_id === sauce.id)
      ?.quantity,
  ).toBe(150);
});
