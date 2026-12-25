import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { register, test, tap, openMeals } from "./fixtures";
import { details, inStock, listed, openShopping, said, tick } from "./shopping";

type Seeded = { id: string; revision_id: string };

/** Calls the API as the signed-in user, for the parts of a journey that are not under test. */
async function call<T = Seeded>(
  page: Page,
  method: string,
  path: string,
  body?: object,
) {
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const response = await page.request.fetch("/api" + path, {
    method,
    data: body && { operation_id: randomUUID(), ...body },
    headers: { Authorization: "Bearer " + token },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as T;
}
const cook = (page: Page, title: string, value: string) =>
  call(page, "POST", "/recipes", {
    document: {
      title,
      ingredients: [
        {
          text: `${value} g butter`,
          interpretation: {
            requirements: [
              {
                choices: [
                  {
                    food: "butter",
                    food_id: "food:butter",
                    amount: { value, unit: "g" },
                  },
                ],
              },
            ],
          },
        },
      ],
    },
  });
const countButter = (page: Page) =>
  call(page, "POST", "/stock/change", {
    food_id: "food:butter",
    action: "recalibrate",
    version: 0,
    amount: "100",
    unit: "g",
    reason: "Count",
  });
const butterNow = async (page: Page) =>
  (
    await call<{ changes: Array<{ after_value: string }> }>(
      page,
      "GET",
      "/stock/history/food:butter",
    )
  ).changes[0].after_value;

const button = (page: Page, name: string, exact = true) =>
  page.getByRole("button", { name, exact });

/** Moves focus with Tab alone and checks that the focused control shows it. */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeEnabled();
  for (let i = 0; i < 300; i++) {
    if (
      await target.evaluate((node) => node === node.ownerDocument.activeElement)
    ) {
      expect(
        await target.evaluate((node) => getComputedStyle(node).outlineStyle),
      ).not.toBe("none");
      return;
    }
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached " + target.toString());
}
async function press(page: Page, target: Locator) {
  await tabTo(page, target);
  await page.keyboard.press("Enter");
}

test("the steak dinner is shopped by keyboard on desktop", async ({
  signedInPage: page,
}) => {
  await countButter(page);
  const made = [
    await cook(page, "Steak", "40"),
    await cook(page, "Mash", "60"),
    await cook(page, "Sauce", "30"),
  ];
  await call(page, "POST", "/meals", {
    name: "Steak dinner",
    multiplier: "1",
    dishes: made.map(({ id, revision_id }) => ({
      recipe_id: id,
      revision_id,
      factor: "1",
      included: true,
    })),
  });

  await openMeals(page, (control) => press(page, control));
  await press(page, button(page, "Steak dinner (3 dishes)"));
  await press(page, button(page, "Add to shopping list"));
  await expect(
    said(page, "Added 1 thing for Steak, Mash and Sauce"),
  ).toBeVisible();
  await openShopping(page, (link) => press(page, link));
  // The three dishes need 130 g and share the 100 g in stock, so one lacks 30 g.
  const butter = tick(page, "30 g butter");
  await expect(butter).toBeVisible();

  // One 250 g pack covers it.
  await press(page, details(page, "30 g butter"));
  await tabTo(page, page.getByLabel("An amount"));
  await page.keyboard.press("ArrowRight");
  await expect(page.getByLabel("Packages").last()).toHaveValue("1");
  await tabTo(page, page.getByLabel("Size of one"));
  await page.keyboard.type("250");
  await tabTo(page, page.getByLabel("Unit"));
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("g");
  await press(page, button(page, "Save"));
  const pack = tick(page, "1 × 250 g butter");
  await tabTo(page, pack);
  await page.keyboard.press("Space");
  await page.screenshot({ path: "shots/e05c-desktop.png" });
  await press(page, inStock(page));
  await expect(said(page, "Bought 1 thing")).toBeVisible();
  expect(await butterNow(page)).toBe("350");

  // The dinner lacks nothing now, so it adds nothing twice.
  await openMeals(page, (control) => press(page, control));
  await press(page, button(page, "Steak dinner (3 dishes)"));
  await press(page, button(page, "Add to shopping list"));
  await expect(said(page, "Nothing to add")).toBeVisible();
  await press(page, button(page, "Show totals"));
  await expect(page.getByRole("region", { name: "Meal totals" })).toContainText(
    "Everything the dinner needs is on hand.",
  );

  await page.reload();
  await openShopping(page, (link) => press(page, link));
  await expect(page.getByText("Nothing to buy")).toBeVisible();
  await press(page, page.locator("summary", { hasText: "Bought lately" }));
  await expect(page.getByText("250 g butter")).toBeVisible();
});

test.describe("on a touch phone", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });
  const width = (page: Page) =>
    page.evaluate(() => document.documentElement.scrollWidth);

  test("a one-off is shopped by touch at 390 px", async ({ page }) => {
    await register(page);
    await countButter(page);
    const pie = await cook(page, "Pie", "120");
    const buns = await cook(page, "Buns", "30");
    await page.reload();
    await openMeals(page, tap);
    await button(page, "New meal").tap();
    for (const { id } of [pie, buns])
      await page.getByLabel("Add a dish").selectOption(id);
    await button(page, "Add to shopping list").tap();
    await expect(said(page, "Added 1 thing for Pie and Buns")).toBeVisible();
    await openShopping(page, tap);
    await tick(page, "50 g butter").tap();
    await expect(inStock(page)).toBeVisible();
    expect(await width(page)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: "shots/e05c-touch.png", fullPage: true });
    await inStock(page).tap();
    await expect(said(page, "Bought 1 thing")).toBeVisible();
    expect(await butterNow(page)).toBe("150");

    // The recipe moves on. What was bought for it stays, and nothing is bought again.
    const latest = await call<{ document: object }>(
      page,
      "GET",
      "/recipes/" + pie.id,
    );
    await call(page, "PUT", "/recipes/" + pie.id, {
      base_revision: pie.revision_id,
      document: { ...latest.document, title: "Tart" },
    });
    await page.reload();
    await expect(page.getByText("Nothing to buy")).toBeVisible();
    await page.getByText("Bought lately").tap();
    // One for the pie and one for the buns.
    await expect(page.getByText("30 g butter")).toBeVisible();
    await expect(page.getByText("20 g butter")).toBeVisible();
    expect((await listed(page)).items).toHaveLength(0);
    expect(await width(page)).toBeLessThanOrEqual(390);
    await page.screenshot({
      path: "shots/e05c-touch-reopened.png",
      fullPage: true,
    });
  });
});
