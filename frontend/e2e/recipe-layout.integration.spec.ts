import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("responsive stages and table retain scale and trace through resizing", async ({
  page,
  request,
}) => {
  const registered = await request.post("/api/auth/register", {
    data: {
      username: `layout_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      password: "correct-horse-battery",
      code: E2E_REGISTRATION_CODE,
    },
  });
  expect(registered.status()).toBe(201);
  const { token } = (await registered.json()) as { token: string };
  const created = await request.post("/api/recipes", {
    headers: { authorization: `Bearer ${token}` },
    data: {
      title: "Responsive pancakes",
      ingredients: [{ item: "flour", quantity: 100, unit: "g" }],
      steps: [
        {
          text: "Whisk the flour thoroughly.",
          action: {
            label: "Whisk",
            ingredient_positions: [0],
            output_name: "Batter",
          },
        },
        {
          text: "Rest the batter for ten minutes.",
          action: {
            label: "Rest",
            input_step_positions: [0],
            passive_minutes: 10,
            equipment: ["Bowl"],
          },
        },
      ],
    },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: number };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/login");
  await page.evaluate(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  await page.goto(`/recipes/${id}`);
  await page.getByRole("button", { name: "Engineering" }).click();
  const stages = page.getByRole("region", { name: "Vertical stages" });
  const table = page.getByRole("table", { name: /engineering table/i });
  await expect(stages).toBeVisible();
  await page.getByRole("button", { name: "2", exact: true }).click();
  await expect(stages).toContainText("200 g");
  await stages.getByRole("button", { name: "Trace flour" }).focus();
  await page.keyboard.press("Enter");
  await expect(
    stages.getByRole("button", { name: "Trace flour" }),
  ).toHaveAttribute("aria-pressed", "true");
  await stages.getByText("Full instruction").last().click();
  await expect(
    stages.getByText("Rest the batter for ten minutes."),
  ).toBeVisible();
  await page.setViewportSize({ width: 700, height: 900 });
  await expect(stages).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(table).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Trace flour" }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await page.setViewportSize({ width: 320, height: 800 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  await expect(table).toBeVisible();
  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    page: document.documentElement.scrollWidth,
    table:
      document.querySelector('[aria-label="Scrollable engineering table"]')
        ?.scrollWidth ?? 0,
    region:
      document.querySelector('[aria-label="Scrollable engineering table"]')
        ?.clientWidth ?? 0,
  }));
  expect(dimensions.page).toBeLessThanOrEqual(dimensions.viewport);
  expect(dimensions.table).toBeGreaterThan(dimensions.region);
  const rest = table.getByRole("button", { name: "Details for Rest" });
  await rest.scrollIntoViewIfNeeded();
  expect(
    await rest.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      const hit = document.elementFromPoint(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
      );
      return hit !== null && button.contains(hit);
    }),
  ).toBe(true);
  await page.getByRole("button", { name: "Auto", exact: true }).click();
  await expect(stages).toBeVisible();
  await expect(
    stages.getByRole("button", { name: "Trace flour" }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(
    await page.evaluate(() => document.documentElement.clientWidth),
  );
});
