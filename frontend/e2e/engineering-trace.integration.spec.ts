import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test.use({ hasTouch: true, viewport: { width: 640, height: 800 } });

test("trace independent reserves across a long scaled table and restore focus", async ({
  page,
  request,
}) => {
  const tag = Math.random().toString(36).slice(2, 10);
  const auth = await request.post("/api/auth/register", {
    data: {
      username: `trace_${tag}`,
      password: "correct-horse-battery",
      code: E2E_REGISTRATION_CODE,
    },
  });
  expect(auth.status()).toBe(201);
  const { token } = await auth.json();
  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  const response = await request.post("/api/recipes", {
    headers: { authorization: `Bearer ${token}` },
    data: {
      title: "Carbonara with independent stock",
      servings: 2,
      ingredients: [
        { item: "Pasta water", quantity: 150, unit: "ml" },
        { item: "Stock", quantity: 100, unit: "ml" },
      ],
      steps: [
        {
          text: "Reserve pasta water.",
          action: {
            label: "Reserve water",
            ingredient_positions: [0],
            output_name: "Reserved water",
            output_quantity: 150,
            output_unit: "ml",
          },
        },
        {
          text: "Reserve stock.",
          action: {
            label: "Reserve stock",
            ingredient_positions: [1],
            output_name: "Reserved stock",
            output_quantity: 100,
            output_unit: "ml",
          },
        },
        {
          text: "Emulsify the sauce.",
          action: {
            label: "Emulsify",
            input_step_positions: [0],
            allocations: [
              { source: "result", source_position: 0, mode: "remainder" },
            ],
            output_name: "Sauce",
          },
        },
        {
          text: "Finish the sauce.",
          action: {
            label: "Finish sauce",
            input_step_positions: [2],
            output_name: "Finished sauce",
          },
        },
        {
          text: "Make gravy.",
          action: {
            label: "Make gravy",
            input_step_positions: [1],
            allocations: [
              { source: "result", source_position: 1, mode: "remainder" },
            ],
          },
        },
        ...Array.from({ length: 8 }, (_, i) => ({
          text: `Wait for stage ${i + 1}.`,
          action: {
            label: `Wait ${i + 1}`,
            output_name: `Stage result ${i + 1}`,
            input_step_positions: [i === 0 ? 3 : i + 4],
          },
        })),
      ],
    },
  });
  expect(response.status()).toBe(201);
  const recipe = await response.json();
  await page.goto(`/recipes/${recipe.id}`);
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  await page.getByRole("button", { name: "Table", exact: true }).click();
  const table = page.getByRole("table", { name: /engineering table/i });
  const source = table.getByRole("button", {
    name: "Reserved water [A]",
    exact: true,
  });
  const use = table.getByRole("button", {
    name: "Trace use of Reserved water [A]",
  });
  const other = table.getByRole("button", {
    name: "Reserved stock [B]",
    exact: true,
  });
  await expect(source).toBeVisible();
  await expect(use).toBeVisible();
  await expect(other).toBeVisible();
  await expect(
    table.getByText("Reserved water", { exact: false }).first(),
  ).toBeVisible();
  await source.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("region", { name: "Action details" });
  await expect(panel.getByRole("heading")).toBeFocused();
  await expect(source).toHaveAttribute("aria-pressed", "true");
  await expect(use).toHaveAttribute("aria-pressed", "true");
  await expect(other).toHaveAttribute("aria-pressed", "false");
  const farAction = table.getByRole("button", { name: "Details for Wait 8" });
  await expect(farAction).not.toBeInViewport();
  await panel.getByRole("button", { name: "Wait 8", exact: true }).click();
  await expect(farAction).toBeFocused();
  await expect(farAction).toBeInViewport();
  await panel.getByRole("button", { name: "Emulsify", exact: true }).click();
  await expect(
    table.getByText("Emulsify the sauce.", { exact: true }),
  ).toBeVisible();
  await panel.getByRole("button", { name: "Clear selection" }).click();
  await expect(source).toBeFocused();
  await page
    .getByRole("group", { name: "Multiplier" })
    .getByRole("button", { name: "2", exact: true })
    .click();
  await expect(table.getByText(/300 ml/).first()).toBeVisible();
  await use.tap();
  await expect(source).toHaveAttribute("aria-pressed", "true");
  await expect(use).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Traditional", exact: true }).click();
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  await expect(source).toHaveAttribute("aria-pressed", "true");
  await panel.getByRole("button", { name: "Clear selection" }).click();
  await expect(source).toBeFocused();
  await use.tap();
  await table.getByRole("button", { name: "Details for Make gravy" }).tap();
  await expect(source).toHaveAttribute("aria-pressed", "false");
  await expect(panel.getByText("Make gravy.")).toBeVisible();
  const saved = await (
    await request.get(`/api/recipes/${recipe.id}`, {
      headers: { authorization: `Bearer ${token}` },
    })
  ).json();
  expect(saved.steps).toEqual(recipe.steps);
});
