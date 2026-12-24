import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { register, test, place } from "./fixtures";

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

const list = (page: Page) => page.getByRole("region", { name: "Grocery list" });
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

  await press(page, place(page, "Meals"));
  await press(page, button(page, "Steak dinner (3 dishes)"));
  await expect(
    page.getByText("Show totals first. The grocery list is made from them."),
  ).toBeVisible();
  await press(page, button(page, "Show totals"));
  await press(page, button(page, "Create grocery list"));
  await expect(
    list(page).getByRole("heading", { name: "Grocery list for Steak dinner" }),
  ).toBeVisible();
  await expect(list(page).getByText("Shortfall 30 g")).toBeVisible();
  await expect(
    list(page)
      .getByRole("list", { name: "Dishes using Butter" })
      .getByRole("listitem"),
  ).toHaveText([
    "dish 1: Steak · 40 g",
    "dish 2: Mash · 60 g",
    "dish 3: Sauce · 30 g · 30 g not covered",
  ]);

  // One 250 g pack covers it. The shortfall stays what the dinner lacks.
  await tabTo(page, page.getByLabel("Mark for purchase · Butter"));
  await page.keyboard.press("Space");
  await tabTo(page, page.getByLabel("Purchase method · Butter"));
  await page.keyboard.type("Packages");
  await tabTo(page, page.getByLabel("Package size (g) · Butter"));
  await page.keyboard.type("250");
  await press(page, button(page, "Save grocery list"));
  await expect(list(page).getByText("Grocery list saved.")).toBeVisible();
  await expect(list(page).getByText("Shortfall 30 g")).toBeVisible();
  await expect(
    list(page).getByText("Saved purchase · 250 g · 1 packages"),
  ).toBeVisible();
  await list(page).screenshot({ path: "shots/e05c-desktop.png" });
  await press(page, button(page, "Receive checked purchases"));
  await expect(list(page).getByText(/^Purchases received/)).toBeVisible();
  expect(await butterNow(page)).toBe("350");

  // The totals on screen are from before the purchase, so they make no second list.
  await press(page, button(page, "Create grocery list"));
  await expect(
    page.getByText(
      /^No grocery list was made, because these totals are out of date/,
    ),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Meal totals" })).toContainText(
    "Everything the dinner needs is on hand.",
  );
  await page.screenshot({ path: "shots/e05c-moved.png", fullPage: true });

  await page.reload();
  await press(page, place(page, "Meals"));
  await press(page, button(page, "Open grocery list for Steak dinner"));
  await expect(list(page).getByText("Received so far · 250 g")).toBeVisible();
  await expect(list(page).getByText("Received in full")).toBeVisible();
  await expect(list(page).getByText("Shortfall 30 g")).toBeVisible();
});

test.describe("on a touch phone", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });
  const width = (page: Page) =>
    page.evaluate(() => document.documentElement.scrollWidth);

  test("a one-off's list is made by touch at 390 px and reopened", async ({
    page,
  }) => {
    await register(page);
    await countButter(page);
    const pie = await cook(page, "Pie", "120");
    const buns = await cook(page, "Buns", "30");
    await page.reload();
    await place(page, "Meals").tap();
    await button(page, "New meal").tap();
    for (const { id } of [pie, buns])
      await page.getByLabel("Add a dish").selectOption(id);
    await button(page, "Show totals").tap();
    await button(page, "Create grocery list").tap();
    await expect(
      list(page).getByRole("heading", { name: "Grocery list for Pie, Buns" }),
    ).toBeVisible();
    await page.getByLabel("Mark for purchase · Butter").tap();
    await button(page, "Save grocery list").tap();
    await expect(list(page).getByText("Grocery list saved.")).toBeVisible();
    expect(await width(page)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: "shots/e05c-touch.png", fullPage: true });
    await button(page, "Receive checked purchases").tap();
    await expect(list(page).getByText(/^Purchases received/)).toBeVisible();
    expect(await butterNow(page)).toBe("150");

    // The recipe moves on. The list keeps the revisions and dishes it was made for.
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
    await place(page, "Meals").tap();
    // This tab kept the unsaved one-off, so it opens first.
    await button(page, "All meals").tap();
    await button(page, "Open grocery list for Pie, Buns").tap();
    await expect(
      list(page).getByText("Planned for Pie × 1, Buns × 1 · meal × 1"),
    ).toBeVisible();
    await expect(list(page).getByText("Received so far · 50 g")).toBeVisible();
    expect(await width(page)).toBeLessThanOrEqual(390);
    await page.screenshot({
      path: "shots/e05c-touch-reopened.png",
      fullPage: true,
    });
  });
});
