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

/** What the server has, as the signed-in cook reads it. */
async function read<T>(page: Page, path: string) {
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const response = await page.request.get("/api" + path, {
    headers: { Authorization: "Bearer " + token },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as T;
}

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
  await pressEnter(button(page, "Food catalog"));
  await page.getByLabel("Food name").focus();
  await page.keyboard.type("scallions");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await pressEnter(button(page, "Garden scallions"));
  await pressEnter(button(page, "Merge into another food"));
  const merge = page.getByRole("region", { name: "Merge this food" });
  await page.keyboard.press("Tab");
  await focused(merge.getByLabel("Search foods for the food to keep"));
  await page.keyboard.type("market scallions");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await pressEnter(button(merge, "Select Market scallions"));

  const confirm = button(merge, "Merge foods");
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
  const heading = page.getByRole("heading", {
    name: "Market scallions",
    exact: true,
  });
  await focused(heading);
  const detail = page.getByRole("region", { name: "Food detail" });
  await expect(detail).toContainText("The foods were merged into this one.");
  await expect(button(page, "Garden scallions")).toHaveCount(0);
  // Its stock is open already.
  const total = detail.getByRole("listitem").filter({ hasText: /^300 g/ });
  await expect(total).toBeVisible();
  await page.screenshot({ path: "shots/p13a2b-desktop.png", fullPage: true });
  await mergedInto(page, foods, "50", "300");

  // The old name still finds the kept food, also after a reload.
  await page.reload();
  await pressEnter(button(page, "Food catalog"));
  await page.getByLabel("Food name").focus();
  await page.keyboard.type("garden scallions");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(button(page, "Garden scallions")).toHaveCount(0);
  await pressEnter(button(page, "Market scallions"));
  await expect(heading).toBeVisible();
  await pressEnter(detail.getByText("Measurements, calculations and defaults"));
  await expect(total).toBeVisible();
  await mergedInto(page, foods, "50", "300");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("merge by touch at 390 px", async ({ signedInPage: page }) => {
    const foods = await seed(page);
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
    const confirm = button(merge, "Merge foods");
    await expect(confirm).toBeEnabled();
    await noSidewaysScroll(page);
    await merge.screenshot({ path: "shots/p13a2b-phone.png" });
    await confirm.tap();
    await expect(
      page.getByRole("region", { name: "Food detail" }),
    ).toContainText("The foods were merged into this one.");
    await expect(
      page.getByRole("heading", { name: "Market scallions", exact: true }),
    ).toBeInViewport();
    await expect(
      page.getByRole("listitem").filter({ hasText: /^250 g/ }),
    ).toBeVisible();
    await noSidewaysScroll(page);
    await mergedInto(page, foods, "75", "250");
  });
});
