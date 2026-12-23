import { expect, type Page } from "@playwright/test";
import {
  call,
  dish,
  focusShows,
  make,
  mash,
  press,
  twoDevices,
} from "./cooking";
import { register, test } from "./fixtures";

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name });
const panel = (page: Page) =>
  page.getByRole("region", { name: "Record this meal" });
const record = (page: Page) =>
  page.getByRole("region", { name: "Cook record", exact: true });
const amount = (page: Page, dish: string) =>
  page.getByRole("textbox", {
    name: new RegExp(`^Amount used .*for Butter, .* in ${dish}: Mash$`),
  });

/** Counts butter, so the food holds this many grams. */
const count = (page: Page, grams: string, version = 0) =>
  call(page, "POST", "/stock/change", {
    food_id: "food:butter",
    action: "recalibrate",
    version,
    amount: grams,
    unit: "g",
    reason: "Count",
  });
const butter = async (page: Page) => {
  const { foods } = await call<{
    foods: Array<{ id: string; balances: Array<{ value: string }> }>;
  }>(page, "GET", "/stock?view=all");
  return foods.find((food) => food.id === "food:butter")!.balances[0].value;
};
/** Starts cooking two dishes that need 50 g of butter each, away from the screen under test. */
async function cook(page: Page) {
  const made = await make(page, mash);
  const body = {
    multiplier: "1",
    dishes: ["one", "two"].map((id) => ({
      ...dish(made),
      id,
      selections: {},
      component_choices: [],
    })),
  };
  const { preview_digest } = await call<{ preview_digest: string }>(
    page,
    "POST",
    "/meals/preview",
    { ...body, operation_id: undefined },
  );
  await call(page, "POST", "/cook-sessions", { ...body, preview_digest });
}
async function open(page: Page) {
  await button(page, "Resume cooking").click();
  await button(page, /^Resume Mash, Mash/).click();
  await expect(button(page, "Review and record this meal")).toBeVisible();
}

test("review, edit and record a dinner by keyboard", async ({ page }) => {
  await register(page);
  await count(page, "80");
  await cook(page);
  await open(page);
  await press(page, button(page, "Review and record this meal"));
  await expect(
    page.getByRole("heading", { name: "Review what this meal takes" }),
  ).toBeFocused();
  await expect(panel(page)).toContainText(
    "Takes 30 g. Current stock limited deduction.",
  );
  await press(page, button(page, "Discard this review"));
  await expect(button(page, "Review and record this meal")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(amount(page, "Dish 1")).toBeVisible();

  // The review is offered again after a reload.
  await page.reload();
  await open(page);
  await press(page, button(page, /^Open the review by /));
  await amount(page, "Dish 1").focus();
  expect(await focusShows(page)).toBe(true);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("40");
  await expect(panel(page)).toContainText("Takes 40 g.");
  await page
    .getByRole("textbox", { name: /^Note for Butter, .* in Dish 2/ })
    .focus();
  await page.keyboard.type("Less than usual");
  await count(page, "70", 1);
  await press(page, button(page, "Record this meal"));
  await expect(panel(page)).toContainText(
    "Nothing was recorded, and nothing was taken from stock.",
  );
  await expect(panel(page)).toContainText("Changed since your last review.");
  await expect(amount(page, "Dish 1")).toHaveValue("40");
  expect(await butter(page)).toBe("70");
  await page.screenshot({ path: "shots/e09a/changed.png", fullPage: true });

  await press(page, button(page, "Record this meal"));
  await expect(record(page)).toContainText("Stock 70 g → 30 g");
  await expect(record(page)).toContainText("Stock 30 g → 0 g");
  await expect(record(page)).toContainText("Note: Less than usual");
  expect(await butter(page)).toBe("0");
  await page.screenshot({ path: "shots/e09a/recorded.png", fullPage: true });

  // It left the list of what can be resumed, and the Stock screen shows what it took.
  await press(page, button(page, "All cook sessions"));
  await expect(button(page, /^Resume Mash/)).toHaveCount(0);
  await press(page, button(page, "Back to library"));
  await button(page, "Food stock").click();
  await button(page, "Browse tracking settings").click();
  await page
    .getByRole("button", { name: /Butter · quantity/ })
    .first()
    .click();
  const history = page.getByRole("listitem").filter({ hasText: "· Cook " });
  await expect(history).toHaveText([/remove · 30 → 0 g/, /remove · 70 → 30 g/]);
});

test("signing out leaves no review behind", async ({ browser, page }) => {
  const other = await twoDevices(browser, page);
  await count(page, "80");
  await cook(page);
  await open(page);
  await button(page, "Review and record this meal").click();
  await amount(page, "Dish 1").fill("41");
  const kept = () => page.evaluate(() => JSON.stringify(sessionStorage));
  expect(await kept()).not.toContain("41");
  await button(page, "Sign out").click();
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(await kept()).toBe("{}");
  await expect(page.getByText(/Review what this meal takes/)).toHaveCount(0);
  expect(await butter(other)).toBe("80");

  // Recording it on the other device is shown here as recorded.
  await open(other);
  await button(other, /^Open the review by /).click();
  await expect(amount(other, "Dish 1")).toHaveValue("50");
  await button(other, "Record this meal").click();
  await expect(record(other)).toContainText("Stock 80 g → 30 g");
  await other.context().close();
});

test.describe("on a touch phone", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });

  test("record by touch at 390 px", async ({ page }) => {
    await register(page);
    await count(page, "80");
    await cook(page);
    await button(page, "Resume cooking").tap();
    await button(page, /^Resume Mash, Mash/).tap();
    const fits = async () =>
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(390);
    await button(page, "Review and record this meal").tap();
    await button(page, "Discard this review").tap();
    await button(page, "Review and record this meal").tap();
    await page
      .getByRole("checkbox", { name: /^Skip for Butter.*Dish 1/ })
      .tap();
    await expect(panel(page)).toContainText("because you skip it");
    await expect(panel(page)).toContainText("Takes up to 50 g");
    await fits();
    await page.screenshot({
      path: "shots/e09a/review-touch.png",
      fullPage: true,
    });
    await button(page, "Record this meal").tap();
    await expect(record(page)).toContainText("Skipped by the cook");
    await expect(record(page)).toContainText("Stock 80 g → 30 g");
    await fits();
    await page.screenshot({
      path: "shots/e09a/record-touch.png",
      fullPage: true,
    });
  });
});
