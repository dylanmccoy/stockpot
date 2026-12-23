import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { pressEnter } from "./keyboard";

/** Sends one request as the signed-in cook. */
async function send(page: Page, path: string, data: object) {
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const response = await page.request.post("/api" + path, {
    headers: { Authorization: "Bearer " + token },
    data: { operation_id: crypto.randomUUID(), ...data },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as { id: string };
}

const bought = (food_id: string, amount: string, version = 0) => ({
  food_id,
  action: "add",
  version,
  amount,
  unit: "g",
  reason: "Bought",
});

/** Two scallions with 100 g and 150 g, and package sizes of 50 g and 75 g. */
async function seed(page: Page) {
  const foods: string[] = [];
  for (const [name, amount, size] of [
    ["Garden scallions", "100", "50"],
    ["Market scallions", "150", "75"],
  ]) {
    const { id } = await send(page, "/catalog/foods", {
      name,
      form: "",
      category_id: "category:produce",
    });
    foods.push(id);
    await send(page, "/stock/change", bought(id, amount));
    await send(page, "/groceries/purchase-defaults", {
      food_id: id,
      unit: "g",
      state: "",
      basis: "",
      size,
      version: 0,
    });
  }
  return foods;
}

const button = (page: Page | Locator, name: string) =>
  page.getByRole("button", { name, exact: true });

/** Focus stays where a key can find it, and it shows. */
async function focused(control: Locator) {
  await expect(control).toBeFocused();
  expect(
    await control.evaluate((node) => getComputedStyle(node).outlineStyle),
  ).not.toBe("none");
}

async function noSidewaysScroll(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}

test("preview scallions by keyboard, then again after a purchase", async ({
  signedInPage: page,
}) => {
  const [scallions] = await seed(page);
  await pressEnter(button(page, "Food catalog"));
  await page.getByLabel("Food name").focus();
  await page.keyboard.type("garden scallions");
  await page.keyboard.press("Tab");
  await focused(button(page, "Search catalog"));
  await page.keyboard.press("Enter");
  await pressEnter(button(page, "Garden scallions"));
  await pressEnter(button(page, "Merge into another food"));
  const merge = page.getByRole("region", { name: "Merge this food" });
  await expect(merge).toContainText("Garden scallions would be retired.");

  await page.keyboard.press("Tab");
  await focused(merge.getByLabel("Search foods for the food to keep"));
  await page.keyboard.type("market scallions");
  await page.keyboard.press("Tab");
  await focused(button(merge, "Find foods for the food to keep"));
  await page.keyboard.press("Enter");
  await pressEnter(button(merge, "Select Market scallions"));

  const stock = merge.getByRole("region", { name: "Stock after the merge" });
  await expect(stock).toContainText("Garden scallions (retired) · 100 g now");
  await expect(stock).toContainText("Market scallions (kept) · 150 g now");
  await expect(stock).toContainText(
    "Proposed total · 250 g. This is not stock on hand.",
  );
  await expect(button(merge, "Merge foods")).toBeDisabled();

  const size = merge.getByRole("group", {
    name: /^Different saved package sizes/,
  });
  await expect(size).toContainText("not decided");
  await size.getByRole("radio").first().focus();
  await page.keyboard.press("Space");
  const kept = size.getByLabel(/^Keep the surviving food’s: 75 g/);
  await focused(kept);
  await expect(kept).toBeChecked();
  await expect(merge.getByRole("status").last()).toHaveText("Preview updated.");
  await page.keyboard.press("ArrowDown");
  await expect(size.getByLabel(/^Use the retired food’s: 50 g/)).toBeChecked();
  await expect(merge.getByRole("status").last()).toHaveText("Preview updated.");
  await expect(button(merge, "Merge foods")).toBeDisabled();
  await expect(merge).toContainText("Merging is not available yet.");

  await send(page, "/stock/change", bought(scallions, "50", 1));
  await pressEnter(button(merge, "Preview again"));
  await expect(
    merge.getByRole("region", { name: "Changed since the last preview" }),
  ).toContainText("Stock amount Garden scallions · g changed.");
  await focused(button(merge, "Preview again"));
  await expect(stock).toContainText("Proposed total · 300 g");
  await expect(size.getByLabel(/^Use the retired food’s: 50 g/)).toBeChecked();
  const amounts = merge.getByText("Stock amounts · 2 · changed");
  await amounts.press("Enter");
  await expect(
    merge
      .getByRole("listitem")
      .filter({ hasText: "Changed since the last preview" }),
  ).toContainText("Garden scallions · g · 150 g");
  await merge.screenshot({ path: "shots/p13a1b-desktop.png" });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("decide by touch at 390 px", async ({ signedInPage: page }) => {
    const [scallions] = await seed(page);
    await button(page, "Food catalog").tap();
    await page.getByLabel("Food name").fill("garden scallions");
    await button(page, "Search catalog").tap();
    await button(page, "Garden scallions").tap();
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
    await send(page, "/stock/change", bought(scallions, "50", 1));
    await button(merge, "Preview again").tap();
    await expect(
      merge.getByRole("region", { name: "Changed since the last preview" }),
    ).toContainText("Stock amount Garden scallions · g changed.");
    await expect(merge).toContainText("Proposed total · 300 g");
    await merge.getByText("Stock amounts · 2 · changed").tap();
    await noSidewaysScroll(page);
    await merge.screenshot({ path: "shots/p13a1b-phone.png" });
  });
});
