import { expect, type Page, type PlaywrightTestArgs } from "@playwright/test";
import { call, make, press, twoDevices } from "./cooking";
import { onEachDevice, register, test } from "./fixtures";

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name });
const panel = (page: Page) =>
  page.getByRole("region", { name: "Record this meal" });
const record = (page: Page, title = "Cook record") =>
  page.getByRole("region", { name: title, exact: true });
const PIZZA = "Dish 1: Pizza";
const DOUGH = `Dough batch for Dough in ${PIZZA}`;
const part = (page: Page, name: string) =>
  page.getByRole("checkbox", { name, exact: true });
const telling = (page: Page) =>
  page.getByRole("checkbox", {
    name: `Record how much it made and what you kept for ${DOUGH}`,
  });
const entry = (page: Page, name: string) =>
  page.getByRole("textbox", { name: `${name} (g) for ${DOUGH}` });
const credit = (page: Page) =>
  page.getByRole("combobox", {
    name: `Add what you kept to stock for ${DOUGH}`,
  });

type Food = { id: string; name: string; balances: Array<{ value: string }> };
/** What is counted of a food, or nothing. */
async function held(page: Page, name: string) {
  const { foods } = await call<{ foods: Food[] }>(
    page,
    "GET",
    "/stock?view=all",
  );
  return foods.find((food) => food.name === name)?.balances[0]?.value;
}

/**
 * Starts cooking a pizza that needs 400 g of dough, from a batch that makes 1 kg out of
 * 700 g flour. 1000 g flour is counted, and no dough.
 */
async function cook(page: Page) {
  await call(page, "POST", "/stock/change", {
    food_id: "food:flour",
    action: "recalibrate",
    version: 0,
    amount: "1000",
    unit: "g",
    reason: "Count",
  });
  const food = await call(page, "POST", "/catalog/foods", {
    name: "Pizza dough",
  });
  const setting = { scope: "food", target: food.id, mode: "quantity" };
  const { preview_digest: seen } = await call<{ preview_digest: string }>(
    page,
    "POST",
    "/stock/settings/preview",
    { ...setting, operation_id: undefined },
  );
  await call(page, "POST", "/stock/settings", {
    ...setting,
    preview_digest: seen,
  });
  const dough = await make(page, {
    title: "Dough",
    ingredients: [
      {
        text: "350 g wheat flour",
        interpretation: {
          requirements: [
            {
              choices: [
                {
                  food: "wheat flour",
                  food_id: "food:flour",
                  amount: { value: "350", unit: "g" },
                },
              ],
            },
          ],
        },
      },
    ],
    steps: [{ text: "Knead until smooth." }],
    outputs: [
      {
        label: "Dough",
        yield: { amount: "500", unit: "g" },
        food_id: food.id,
      },
    ],
  });
  const output_id = dough.document.outputs![0].id;
  const pizza = await call<{
    id: string;
    revision_id: string;
    document: { components: Array<{ id: string }> };
  }>(page, "POST", "/recipes", {
    document: {
      title: "Pizza",
      steps: [{ text: "Bake until crisp." }],
      components: [
        {
          label: "Base",
          recipe_id: dough.id,
          revision_id: dough.revision_id,
          output_id,
          amount: "400",
          unit: "g",
        },
      ],
    },
  });
  const body = {
    multiplier: "1",
    dishes: [
      {
        id: "pizza",
        recipe_id: pizza.id,
        revision_id: pizza.revision_id,
        factor: "1",
        included: true,
        selections: {},
        component_choices: [
          {
            path: [pizza.document.components[0].id],
            revision_id: dough.revision_id,
            output_id,
            extra_amount: "600",
          },
        ],
      },
    ],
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
  await button(page, /^Resume Pizza/).click();
  await expect(panel(page)).toBeVisible();
}

const byKeyboard = async ({ page }: PlaywrightTestArgs) => {
  await register(page);
  await cook(page);
  await open(page);
  const toggle = async (box: ReturnType<typeof part>) => {
    for (let i = 0; i < 300; i++) {
      if (await box.evaluate((node) => node === document.activeElement)) break;
      await page.keyboard.press("Tab");
    }
    await expect(box).toBeFocused();
    await page.keyboard.press("Space");
  };
  await expect(part(page, PIZZA)).toBeChecked();
  await toggle(part(page, PIZZA));
  await expect(part(page, PIZZA)).not.toBeChecked();
  await press(page, button(page, "Review and record what is selected"));
  await expect(panel(page)).toContainText(
    `Only ${DOUGH} will be recorded. Left for later: ${PIZZA}.`,
  );
  await expect(panel(page)).toContainText("Takes 700 g.");
  await expect(panel(page)).toContainText("Nothing it made is added to stock.");
  await toggle(telling(page));
  await expect(entry(page, "Kept")).toHaveValue("600");

  // A split that does not add up says why and records nothing.
  await press(page, entry(page, "Kept"));
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("601");
  await expect(panel(page)).toContainText(
    "is 1001 g, which is more than the 1000 g made.",
  );
  await page.screenshot({
    path: `shots/e09b/split-wrong-${page.viewportSize()!.width}.png`,
    fullPage: true,
  });
  await press(page, button(page, /^Keep the other 600 g/));
  await expect(entry(page, "Kept")).toHaveValue("600");
  await page.keyboard.press("Tab");
  for (let i = 0; i < 20; i++) {
    if (await credit(page).evaluate((node) => node === document.activeElement))
      break;
    await page.keyboard.press("Tab");
  }
  await expect(credit(page)).toBeFocused();
  await page.keyboard.type("Pizza dough");
  await expect(panel(page)).toContainText(
    "Adds 600 g to Pizza dough in stock.",
  );
  await page.screenshot({
    path: `shots/e09b/split-${page.viewportSize()!.width}.png`,
    fullPage: true,
  });

  // The reply is lost, and the page is reloaded before anyone tries again.
  let sent: { url: string; data: string | null; key: string } | undefined;
  await page.route("**/complete", async (route) => {
    const request = route.request();
    sent = {
      url: request.url(),
      data: request.postData(),
      key: (await request.allHeaders()).authorization,
    };
    await route.fetch();
    await route.abort();
  });
  await press(page, button(page, "Record what was reviewed"));
  await expect(panel(page)).toContainText(
    "No answer came, so it may or may not have been done.",
  );
  await expect(page.locator("body")).not.toContainText("Nothing was recorded");
  await page.unroute("**/complete");
  await page.reload();
  await open(page);
  await expect(record(page)).toContainText(
    "Added to stock: Pizza dough 0 g → 600 g",
  );
  await expect(panel(page)).toContainText(`${DOUGH} · Already recorded`);
  await expect(part(page, DOUGH)).toHaveCount(0);
  const repeated = await page.request.post(sent!.url, {
    data: JSON.parse(sent!.data!),
    headers: { Authorization: sent!.key },
  });
  expect(repeated.status()).toBe(200);
  expect(await held(page, "Wheat flour")).toBe("300");
  expect(await held(page, "Pizza dough")).toBe("600");
  await page.screenshot({
    path: `shots/e09b/dough-recorded-${page.viewportSize()!.width}.png`,
    fullPage: true,
  });

  // Only the pizza is left. Its 400 g came fresh from the batch.
  await press(page, button(page, "Review and record the rest of this meal"));
  await expect(panel(page)).toContainText(`Planned to use 400 g from ${DOUGH}`);
  await press(page, button(page, "Record this meal"));
  await expect(record(page, "Cook record 2 of 2")).toBeVisible();
  await expect(record(page, "Cook record 1 of 2")).toContainText("Kept 600 g");
  expect(await held(page, "Wheat flour")).toBe("300");
  expect(await held(page, "Pizza dough")).toBe("600");
  await page.screenshot({
    path: `shots/e09b/finished-${page.viewportSize()!.width}.png`,
    fullPage: true,
  });

  // The Stock screen shows the same balance and what added it.
  await press(page, button(page, "All cook sessions"));
  await press(page, button(page, "Back to library"));
  await button(page, "Food stock").click();
  await button(page, "Browse tracking settings").click();
  await page
    .getByRole("button", { name: /Pizza dough · quantity/ })
    .first()
    .click();
  await expect(
    page.getByRole("listitem").filter({ hasText: "Kept from cook" }),
  ).toHaveText(/add · 0 → 600 g/);
};

test("signing out leaves no split behind", async ({ browser, page }) => {
  const other = await twoDevices(browser, page);
  await cook(page);
  await open(page);
  await part(page, PIZZA).uncheck();
  await button(page, "Review and record what is selected").click();
  await telling(page).check();
  await entry(page, "Kept").fill("543");
  await credit(page).selectOption({ label: "A new food…" });
  await page.getByRole("textbox", { name: /^Name of the new food/ }).fill("Q7");
  const kept = () =>
    page.evaluate(
      // The random token can hold these characters by chance.
      () =>
        JSON.stringify({ ...sessionStorage, "platform-token": "" }) +
        JSON.stringify(localStorage),
    );
  expect(await kept()).not.toMatch(/543|Q7/);
  await button(page, "Sign out").click();
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify(sessionStorage))).toBe("{}");
  await expect(panel(page)).toHaveCount(0);

  // Nothing of it was saved, so another device starts from the plan.
  expect(await held(other, "Wheat flour")).toBe("1000");
  await open(other);
  await expect(part(other, PIZZA)).toBeChecked();
  await button(other, /^Open the review by /).click();
  await expect(telling(other)).not.toBeChecked();
  await other.context().close();
});

onEachDevice(() => {
  test("record dough, reload and finish by keyboard", byKeyboard);

  test("record a batch by touch", async ({ page }) => {
    await register(page);
    await cook(page);
    await button(page, "Resume cooking").tap();
    await button(page, /^Resume Pizza/).tap();
    const fits = async () =>
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(page.viewportSize()!.width);
    await part(page, PIZZA).tap();
    await fits();
    await page.screenshot({
      path: `shots/e09b/select-touch-${page.viewportSize()!.width}.png`,
      fullPage: true,
    });
    await button(page, "Review and record what is selected").tap();
    await telling(page).tap();
    await entry(page, "Thrown away").fill("50");
    await button(page, /^Keep the other 550 g/).tap();
    await credit(page).selectOption({ label: "A new food…" });
    await page
      .getByRole("textbox", { name: /^Name of the new food/ })
      .fill("Spare dough");
    await page
      .getByRole("checkbox", { name: /^Track the new food by quantity/ })
      .tap();
    await expect(panel(page)).toContainText(
      "Adds 550 g to Spare dough in stock.",
    );
    await fits();
    await page.screenshot({
      path: `shots/e09b/split-touch-${page.viewportSize()!.width}.png`,
      fullPage: true,
    });
    await button(page, "Record what was reviewed").tap();
    await expect(record(page)).toContainText(
      "Added to stock: Spare dough (new food) 0 g → 550 g",
    );
    expect(await held(page, "Wheat flour")).toBe("300");
    await fits();
    await page.screenshot({
      path: `shots/e09b/dough-recorded-touch-${page.viewportSize()!.width}.png`,
      fullPage: true,
    });
  });
});
