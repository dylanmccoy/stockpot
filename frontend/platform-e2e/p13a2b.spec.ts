import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { pressEnter } from "./keyboard";
import {
  bought,
  button,
  focused,
  more,
  noSidewaysScroll,
  openFood,
  read,
  seed,
  send,
  title,
} from "./scallions";

/** Both IDs open the kept food, which holds all of the stock and the chosen size. */
async function mergedInto(
  page: Page,
  [retired, kept]: string[],
  size: string,
  amount: string,
) {
  type Food = {
    id: string;
    knowledge: {
      stock: Array<{ value: string }>;
      purchase_defaults: Array<{ size: string }>;
    };
  };
  for (const id of [retired, kept]) {
    const food = await read<Food>(page, "/catalog/foods/" + id);
    expect(food.id).toBe(kept);
    expect(food.knowledge.stock.map(({ value }) => value)).toEqual([amount]);
    expect(food.knowledge.purchase_defaults.map((each) => each.size)).toEqual([
      size,
    ]);
  }
}

test("merge scallions by keyboard and reopen the survivor", async ({
  signedInPage: page,
}) => {
  const foods = await seed(page);
  await openFood(page, "Garden scallions");
  await pressEnter(button(page, "Merge into another food"));
  const merge = page.getByRole("region", { name: "Merge this food" });
  await page.keyboard.press("Tab");
  await focused(merge.getByLabel("Search foods for the food to keep"));
  await page.keyboard.type("market scallions");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await pressEnter(button(merge, "Select Market scallions"));

  const confirm = button(merge, "Merge foods");
  await pressEnter(more(merge, "Everything this merge changes"));
  await expect(confirm).toBeDisabled();
  await expect(confirm).toHaveAccessibleDescription("Decide 1 more first.");
  const size = merge.getByRole("group", {
    name: /^Different saved package sizes/,
  });
  await size.getByRole("radio").first().focus();
  await page.keyboard.press("ArrowDown");
  await expect(size.getByLabel(/^Use the retired food’s: 50 g/)).toBeChecked();
  await expect(confirm).toBeEnabled();

  // Someone buys more in the last second, so it asks once more.
  await send(page, "/stock/change", bought(foods[0], "50", 1));
  await confirm.focus();
  await focused(confirm);
  await page.keyboard.press("Enter");
  await expect(merge.getByRole("status").last()).toContainText(
    "Nothing was merged, because these foods changed.",
  );
  await expect(
    merge.getByRole("region", { name: "Changed since the last preview" }),
  ).toContainText("Stock amount Garden scallions · g changed.");
  await expect(
    merge.getByRole("region", { name: "Stock after the merge" }),
  ).toContainText("Proposed total · 300 g");
  await expect(size.getByLabel(/^Use the retired food’s: 50 g/)).toBeChecked();
  await expect(confirm).toBeEnabled();
  await merge.screenshot({ path: "shots/p13a2b-refused.png" });
  await pressEnter(confirm);

  // The kept food opens, and a key can go on from there.
  const heading = title(page, "Market scallions");
  await focused(heading);
  const merged = page.getByText("Garden scallions was merged into this food.");
  await expect(merged).toBeVisible();
  const total = page.getByRole("listitem").filter({ hasText: /^300 g/ });
  await expect(total).toBeVisible();
  await page.screenshot({ path: "shots/p13a2b-desktop.png", fullPage: true });
  await mergedInto(page, foods, "50", "300");

  // The old address and the old name still find the kept food, also after a reload.
  await page.reload();
  await expect(merged).toBeVisible();
  await expect(total).toBeVisible();
  await pressEnter(page.getByRole("link", { name: "All foods" }));
  await page.getByLabel("Food name").fill("garden scallions");
  await page.keyboard.press("Enter");
  await pressEnter(page.getByRole("link", { name: "Market scallions" }));
  await expect(heading).toBeVisible();
  await expect(merged).toHaveCount(0);
  await expect(total).toBeVisible();
  await mergedInto(page, foods, "50", "300");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("merge by touch at 390 px", async ({ signedInPage: page }) => {
    const foods = await seed(page);
    await openFood(page, "Garden scallions", true);
    await button(page, "Merge into another food").tap();
    const merge = page.getByRole("region", { name: "Merge this food" });
    await merge
      .getByLabel("Search foods for the food to keep")
      .fill("market scallions");
    await button(merge, "Find foods for the food to keep").tap();
    await button(merge, "Select Market scallions").tap();
    const size = merge.getByRole("group", {
      name: /^Different saved package sizes/,
    });
    await size.getByText(/^Keep the surviving food’s: 75 g/).tap();
    await expect(merge.getByRole("status").last()).toHaveText(
      "Preview updated.",
    );
    await expect(size.getByLabel(/^Keep the surviving food’s/)).toBeChecked();
    // Someone buys more, and the preview is asked for again before the merge.
    await send(page, "/stock/change", bought(foods[0], "50", 1));
    await button(merge, "Preview again").tap();
    await expect(
      merge.getByRole("region", { name: "Changed since the last preview" }),
    ).toContainText("Stock amount Garden scallions · g changed.");
    await expect(merge).toContainText("Proposed total · 300 g");
    await more(merge, "Everything this merge changes").tap();
    const confirm = button(merge, "Merge foods");
    await expect(confirm).toBeEnabled();
    await noSidewaysScroll(page);
    await merge.screenshot({ path: "shots/p13a2b-phone.png" });
    await confirm.tap();
    await expect(
      page.getByText("Garden scallions was merged into this food."),
    ).toBeVisible();
    await expect(title(page, "Market scallions")).toBeInViewport();
    await expect(
      page.getByRole("listitem").filter({ hasText: /^300 g/ }),
    ).toBeVisible();
    await noSidewaysScroll(page);
    await mergedInto(page, foods, "75", "300");
  });
});
