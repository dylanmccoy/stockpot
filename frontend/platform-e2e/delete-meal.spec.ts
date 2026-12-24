import { expect } from "@playwright/test";
import { button, call, press, steakDinner } from "./dinners";
import { test, place } from "./fixtures";

type Saved = {
  id: string;
  version: number;
  multiplier: string;
  dishes: object[];
};

test("a saved meal is deleted by keyboard once cooking ends, and its grocery list stays", async ({
  signedInPage: page,
}) => {
  const { meal } = await steakDinner(page);
  // Saving it answers with the whole plan.
  const { id: meal_id, ...saved } = meal as Saved;
  const plan = {
    meal_id,
    version: saved.version,
    multiplier: saved.multiplier,
    dishes: saved.dishes,
  };
  const { preview_digest } = await call<{ preview_digest: string }>(
    page,
    "POST",
    "/meals/preview",
    plan,
  );
  const session = await call<{ id: string; version: number }>(
    page,
    "POST",
    "/cook-sessions",
    { ...plan, preview_digest },
  );

  await page.reload();
  await press(page, place(page, "Meals"));
  await press(page, button(page, "Steak dinner (3 dishes)"));
  await press(page, button(page, "Show totals"));
  await press(page, button(page, "Create grocery list"));
  await expect(page.getByText("Grocery list ready.")).toBeVisible();

  // Cancelling leaves the meal and returns to the button.
  const ask = button(page, "Delete meal");
  const group = page.getByRole("group", { name: "Delete “Steak dinner”?" });
  await press(page, ask);
  await expect(group).toBeFocused();
  await expect(group).toContainText(
    "Its recipes, grocery lists and cook records stay.",
  );
  await press(page, button(page, "Keep meal"));
  await expect(ask).toBeFocused();

  // Someone is still cooking it.
  await page.keyboard.press("Enter");
  await press(page, button(page, "Confirm delete meal"));
  await expect(group.getByRole("alert")).toContainText(
    "Finish or abandon cooking before you delete this meal: “Steak dinner” started by fixture_",
  );
  await expect(group).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await group.screenshot({ path: "shots/delete-meal-refused.png" });
  await call(page, "POST", `/cook-sessions/${session.id}/abandon`, {
    version: session.version,
  });

  await press(page, button(page, "Confirm delete meal"));
  await expect(page.getByText("“Steak dinner” was deleted.")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Meals", exact: true }),
  ).toBeFocused();
  await expect(page.getByText("No saved meals.")).toBeVisible();

  // The list opens after a reload and can still be shopped.
  await page.reload();
  await press(page, place(page, "Meals"));
  await expect(page.getByText("No saved meals.")).toBeVisible();
  await press(page, button(page, "Open grocery list for Steak dinner"));
  const list = page.getByRole("region", { name: "Grocery list" });
  await expect(list.getByText("Shortfall 30 g")).toBeVisible();
  await list.getByLabel("Mark for purchase · Butter").check();
  await press(page, button(page, "Save grocery list"));
  await expect(list.getByText("Grocery list saved.")).toBeVisible();
  await press(page, button(page, "Receive checked purchases"));
  await expect(list.getByText(/^Purchases received/)).toBeVisible();
});
