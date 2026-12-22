import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test.use({ hasTouch: true });

test("kitchen reference displays both formats without recording cooking", async ({
  page,
  request,
}) => {
  const registered = await request.post("/api/auth/register", {
    data: {
      username: `kitchen_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      password: "correct-horse-battery",
      code: E2E_REGISTRATION_CODE,
    },
  });
  expect(registered.status()).toBe(201);
  const token = ((await registered.json()) as { token: string }).token;
  const headers = { authorization: `Bearer ${token}` };
  const flour = "flour " + Math.random().toString(36).slice(2, 10);
  expect(
    (
      await request.post("/api/inventory", {
        headers,
        data: {
          item: flour,
          quantity: 500,
          unit: "g",
        },
      })
    ).status(),
  ).toBe(201);
  const created = await request.post("/api/recipes", {
    headers,
    data: {
      title: "Kitchen pancakes",
      ingredients: [{ item: flour, quantity: 100, unit: "g" }],
      steps: [
        {
          text: "Whisk the flour thoroughly.",
          action: { label: "Whisk", ingredient_positions: [0] },
        },
      ],
      notes: "Serve warm.",
    },
  });
  expect(created.status()).toBe(201);
  const recipe = (await created.json()) as { id: number };
  const history = async () =>
    (
      await request.get(`/api/recipes/${recipe.id}/cook-logs`, { headers })
    ).json();
  const inventory = async () => {
    const rows = await (
      await request.get("/api/inventory", { headers })
    ).json();
    return rows.filter((row: { item: string }) => row.item === flour);
  };
  const beforeHistory = await history();
  const beforeInventory = await inventory();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/login");
  await page.evaluate(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  await page.goto(`/recipes/${recipe.id}`);
  await page.getByRole("button", { name: "Kitchen reference" }).tap();
  const kitchen = page.getByRole("dialog", { name: "Kitchen pancakes" });
  await expect
    .poll(() => page.evaluate(() => Boolean(document.fullscreenElement)))
    .toBe(true);
  await expect(kitchen.getByText("Whisk the flour thoroughly.")).toBeVisible();
  await expect(kitchen.getByText(/100 g.*flour/i)).toBeVisible();
  await kitchen.getByLabel("Appearance").selectOption("dark");
  await kitchen.getByLabel("Text size").selectOption("extra");
  const overflow = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth,
  }));
  expect(overflow.page).toBeLessThanOrEqual(overflow.viewport);
  await kitchen.getByLabel("Density").selectOption("compact");
  await kitchen.getByLabel("Monochrome").check();
  await kitchen.getByRole("button", { name: "Exit kitchen reference" }).focus();
  await page.keyboard.press("Escape");
  await expect(kitchen).toBeHidden();
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.getByRole("button", { name: "Engineering" }).click();
  await page.getByRole("button", { name: "Kitchen reference" }).tap();
  await expect(
    kitchen.getByRole("table", { name: /engineering table/i }),
  ).toBeVisible();
  await kitchen.getByLabel("Show inventory availability").check();
  await expect(kitchen.getByText(/compatible on hand/i)).toBeVisible();
  await expect(kitchen.getByText("Whisk the flour thoroughly.")).toBeVisible();
  await kitchen.getByLabel("Monochrome").check();
  const colours = await kitchen
    .getByRole("table", { name: /engineering table/i })
    .evaluate((table) => {
      const channels = (value: string) =>
        value
          .match(/\d+(\.\d+)?/g)
          ?.slice(0, 3)
          .map(Number) ?? [];
      const found: string[] = [];
      for (const element of [table, ...table.querySelectorAll("*")]) {
        const style = getComputedStyle(element);
        for (const value of [style.color, style.backgroundColor]) {
          if (value === "rgba(0, 0, 0, 0)" || value === "transparent") continue;
          const [r, g, b] = channels(value);
          // Near-neutral ink (e.g. #1a1a1f) is grey to the eye; only chroma counts.
          if (Math.max(r, g, b) - Math.min(r, g, b) > 8) found.push(value);
        }
      }
      return found;
    });
  expect(colours).toEqual([]);
  await kitchen.getByRole("button", { name: "Exit kitchen reference" }).focus();
  await page.keyboard.press("Tab");
  await expect(kitchen.getByLabel("Density")).toBeFocused();
  await kitchen.getByRole("button", { name: "Exit kitchen reference" }).tap();
  await expect(kitchen).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("button", { name: "Kitchen reference" }).click();
  await expect(
    kitchen.getByRole("table", { name: /engineering table/i }),
  ).toBeVisible();
  await expect(kitchen.getByLabel("Show inventory availability")).toBeChecked();
  await expect(kitchen.getByText(/compatible on hand/i)).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => Boolean(document.fullscreenElement)))
    .toBe(true);
  await page.evaluate(() => document.exitFullscreen());
  await expect(kitchen).toBeHidden();
  expect(await history()).toEqual(beforeHistory);
  expect(await inventory()).toEqual(beforeInventory);
});
