import { expect, type Locator, type Page } from "@playwright/test";
import { onEachDevice, test, openLibrary, tap } from "./fixtures";
import { pressEnter } from "./keyboard";
import { recipeLoaded } from "./loaded";

const remainder = async (
  page: Page,
  press: (control: Locator) => Promise<void>,
  check: (control: Locator) => Promise<void>,
) => {
  await press(page.getByRole("button", { name: "New recipe" }));
  await page.getByLabel("Title").fill("Pancakes");
  await press(page.getByRole("button", { name: "Add ingredient" }));
  await page.getByLabel("Ingredient 1", { exact: true }).fill("100 g flour");
  for (const [i, text] of [
    "Mix most of the flour.",
    "Dust the pan.",
  ].entries()) {
    await press(page.getByRole("button", { name: "Add step" }));
    await page.getByLabel(`Step ${i + 1}`, { exact: true }).fill(text);
  }
  await press(page.getByRole("button", { name: "Add engineering actions" }));
  await press(page.getByRole("button", { name: "Add total" }));
  await page
    .getByRole("combobox", { name: "Ingredient", exact: true })
    .selectOption({ label: "100 g flour" });
  await page.getByLabel("quantity", { exact: true }).fill("100");
  for (let i = 0; i < 2; i++) {
    await press(page.getByRole("button", { name: "Add action" }));
    await page.getByLabel("Add input").nth(i).selectOption("0");
  }
  await page.getByLabel("Prose step").nth(1).selectOption("Dust the pan.");
  await page.getByLabel("Quantity", { exact: true }).first().fill("60");
  await check(page.getByLabel("Remainder").nth(1));
  await page.getByLabel("Inline reference").nth(1).fill("A");
  await page.getByLabel("Inline reference").nth(1).press("Tab");
  // One reference marks the flour in every step that takes some.
  for (const i of [0, 1])
    await press(
      page
        .getByRole("button", { name: "Insert input reference in prose" })
        .nth(i),
    );
  await check(page.getByLabel("Complete graph"));
  await expect(page.getByLabel("Complete graph")).toBeChecked();
  await press(page.getByRole("button", { name: "Save recipe" }));
  await expect(page.getByRole("heading", { name: "Pancakes" })).toBeVisible();
  await page.reload();
  await openLibrary(page, press);
  await press(page.getByRole("button", { name: "Pancakes" }));
  await recipeLoaded(page);
  await press(page.getByRole("tab", { name: "Diagram" }));
  const actions = page.getByLabel("Engineering actions");
  await expect(actions).toContainText("Mix most of the flour. [A]");
  await expect(actions).toContainText("100 g flour");
  await expect(actions).toContainText("Dust the pan. [A]");
  // 60 g of the 100 g are taken, so 40 g remain.
  const uses = page.getByRole("article", { name: "New action" });
  await expect(uses.first()).toContainText("60 g");
  await expect(uses.nth(1)).toContainText("40 g of 100 g flour");
};
onEachDevice(() => {
  test("engineering actions save and reopen with prose and allocations", ({
    signedInPage: page,
  }) => remainder(page, pressEnter, (box) => box.press("Space")));

  test("60 g of 100 g are given to one action by touch, and the other takes 40 g", ({
    signedInPage: page,
  }) => remainder(page, tap, tap));
});
