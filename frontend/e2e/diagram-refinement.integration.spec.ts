import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("diagram refinements survive reload without changing the recipe", async ({
  page,
  request,
}) => {
  const auth = await request.post("/api/auth/register", {
    data: {
      username: `layout_${Math.random().toString(36).slice(2, 10)}`,
      password: "correct-horse-battery",
      code: E2E_REGISTRATION_CODE,
    },
  });
  expect(auth.status()).toBe(201);
  const { token } = await auth.json();
  const headers = { authorization: `Bearer ${token}` };
  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  const created = await request.post("/api/recipes", {
    headers,
    data: {
      title: "Refinement pancakes",
      servings: 2,
      ingredients: [
        { item: "Flour", quantity: 100, unit: "g" },
        { item: "Eggs", quantity: 2 },
      ],
      steps: [
        {
          text: "Sift the flour.",
          action: {
            label: "Sift flour",
            ingredient_positions: [0],
            output_name: "Sifted flour",
          },
        },
        {
          text: "Beat the eggs.",
          action: { label: "Beat eggs", ingredient_positions: [1] },
        },
        {
          text: "Finish the sifted flour.",
          action: { label: "Finish flour", input_step_positions: [0] },
        },
      ],
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const recipe = await created.json();
  await page.goto(`/recipes/${recipe.id}`);
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await page.getByText("Refine diagram layout").click();
  await page.getByRole("button", { name: "Move Eggs up" }).click();
  const move = page.getByRole("button", { name: "Move Beat eggs later" });
  await expect(move).toBeEnabled();
  await move.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: "Move Beat eggs earlier" }),
  ).toBeFocused();
  await page.getByLabel("Width for Sift flour").selectOption("compact");
  const table = page.getByRole("table", { name: /engineering table/i });
  const compactWidth = await table
    .locator('th[data-width="compact"]')
    .evaluate((el) => el.getBoundingClientRect().width);
  await page.getByLabel("Width for Sift flour").selectOption("wide");
  const wideWidth = await table
    .locator('th[data-width="wide"]')
    .evaluate((el) => el.getBoundingClientRect().width);
  expect(wideWidth).toBeGreaterThan(compactWidth);
  await page.reload();
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await expect(table.locator('th[data-width="wide"]')).toBeVisible();
  await expect(table.getByRole("rowheader").first()).toContainText("Eggs");
  const columnLeft = async (name: string) =>
    table
      .getByRole("button", { name: `Details for ${name}` })
      .evaluate((button) => button.closest("td")!.getBoundingClientRect().left);
  expect(await columnLeft("Beat eggs")).toBeGreaterThan(
    await columnLeft("Finish flour"),
  );
  await page.getByRole("button", { name: "Traditional", exact: true }).click();
  await expect(
    page.getByText("Sift the flour.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Beat the eggs.", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Finish the sifted flour.", { exact: true }),
  ).toBeVisible();
  const unchanged = await request.get(`/api/recipes/${recipe.id}`, { headers });
  const saved = await unchanged.json();
  expect(saved.ingredients).toEqual(recipe.ingredients);
  expect(saved.steps).toEqual(recipe.steps);
  expect(saved.step_actions).toEqual(recipe.step_actions);
  expect(saved.step_ids).toEqual(recipe.step_ids);
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  await page.getByText("Refine diagram layout").click();
  await page.getByRole("button", { name: "Restore automatic layout" }).click();
  await expect(table.locator('th[data-width="wide"]')).toHaveCount(0);
  expect(await columnLeft("Beat eggs")).toBeLessThan(
    await columnLeft("Finish flour"),
  );
});
