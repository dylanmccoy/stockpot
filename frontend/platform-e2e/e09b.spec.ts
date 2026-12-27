import { expect, type Page, type PlaywrightTestArgs } from "@playwright/test";
import { call, make, press, twoDevices, fits } from "./cooking";
import {
  onEachDevice,
  register,
  storedText,
  test,
  openCooks,
  tap,
  signOut,
} from "./fixtures";
import { historyLine, openFood, openPart } from "./pantry";

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name });
const PIZZA = "Pizza";
const DOUGH = "Dough for Pizza";
const done = (page: Page) =>
  page.getByRole("button", { name: "Done", exact: true });
/** The line just above Done. It opens the list. */
const stock = (page: Page) =>
  page.locator("summary").filter({ hasText: /leaves? stock/ });
/** What the page shows about the stock of one dish or batch. */
const lines = (page: Page, name: string) =>
  page.getByRole("region", { name: "Stock for " + name });
const record = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });
const part = (page: Page, name: string) =>
  page.getByRole("checkbox", { name, exact: true });
const telling = (page: Page) =>
  page.getByRole("checkbox", {
    name: `Add what you kept to stock of ${DOUGH}`,
  });
const entry = (page: Page, name: string) =>
  page.getByRole("textbox", { name: `${name} (g) of ${DOUGH}` });
const credit = (page: Page) =>
  page.getByRole("combobox", { name: `Keep it as of ${DOUGH}` });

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
  await openCooks(page);
  await button(page, /^Resume Pizza/).click();
  await page.getByRole("link", { name: "Finish", exact: true }).click();
  await expect(done(page)).toBeEnabled();
}

const byKeyboard = async ({ page }: PlaywrightTestArgs) => {
  await register(page);
  await cook(page);
  await open(page);
  const reach = async (box: ReturnType<typeof part>) => {
    for (let i = 0; i < 300; i++) {
      if (await box.evaluate((node) => node === document.activeElement)) break;
      await page.keyboard.press("Tab");
    }
    await expect(box).toBeFocused();
  };
  const toggle = async (box: ReturnType<typeof part>) => {
    await reach(box);
    await page.keyboard.press("Space");
  };
  await press(page, stock(page));
  await expect(part(page, PIZZA)).toBeChecked();
  await expect(lines(page, PIZZA)).toContainText(
    "Base 400 g comes from Dough for Pizza",
  );
  await toggle(part(page, PIZZA));
  await expect(part(page, PIZZA)).not.toBeChecked();
  await expect(
    page.getByText(`Done saves ${DOUGH}. Pizza stays open, with your answers.`),
  ).toBeVisible();
  await expect(lines(page, DOUGH)).toContainText("700 g");
  await toggle(telling(page));
  await expect(entry(page, "Made")).toHaveValue("1000");
  await expect(page.getByText("600 g left to keep")).toBeVisible();

  // A split that does not add up says why and records nothing.
  await press(page, entry(page, "Thrown away"));
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("601");
  await expect(lines(page, DOUGH)).toContainText(
    "400 g used and 601 g thrown away is more than the 1000 g made.",
  );
  await expect(done(page)).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("0");
  await reach(credit(page));
  await page.keyboard.type("Pizza dough");
  await expect(done(page)).toBeEnabled();

  // The reply is lost, and the page is reloaded before anyone tries again.
  const sent: unknown[] = [];
  await page.route("**/complete", async (route) => {
    sent.push(route.request().postDataJSON());
    if (sent.length > 1) return route.continue();
    await route.fetch();
    await route.abort();
  });
  await press(page, done(page));
  await expect.poll(() => held(page, "Pizza dough")).toBe("600");
  await page.reload();
  // The page finds out by itself that it had arrived, and only the pizza is left.
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).toEqual(sent[0]);
  await openCooks(page);
  await button(page, /^Resume Pizza/).click();
  await expect(
    page.getByText(/Pizza dough in stock went from 0 to 600 g/),
  ).toBeVisible();
  expect(await held(page, "Wheat flour")).toBe("300");
  await press(page, page.getByRole("link", { name: "Finish", exact: true }));
  await press(page, stock(page));
  await expect(page.getByText(`${DOUGH} is finished already`)).toBeVisible();
  await expect(part(page, DOUGH)).toHaveCount(0);

  // The 400 g of the pizza came fresh from the batch.
  await expect(lines(page, PIZZA)).toContainText("Base 400 g comes from");
  const at = page.url();
  await press(page, done(page));
  await expect(page).toHaveURL("/meals");
  await page.goto(at);
  await expect(record(page, DOUGH)).toContainText("600 g kept");
  expect(await held(page, "Wheat flour")).toBe("300");
  expect(await held(page, "Pizza dough")).toBe("600");

  // The Stock screen shows the same balance and what added it.
  await openFood(page, "Pizza dough");
  await openPart(page, "History");
  await expect(historyLine(page, "Kept from cook")).toHaveText(/^Added 600 g/);
};

test("signing out leaves no split behind", async ({ browser, page }) => {
  const other = await twoDevices(browser, page);
  await cook(page);
  await open(page);
  await stock(page).click();
  await part(page, PIZZA).uncheck();
  await telling(page).check();
  await entry(page, "Made").fill("943");
  await credit(page).selectOption({ label: "A new food…" });
  await page.getByRole("textbox", { name: /^Name of the new food/ }).fill("Q7");
  await signOut(page);
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(await storedText(page)).toBe("{}{}");
  await expect(stock(page)).toHaveCount(0);

  // Nothing of it was saved, so another device starts from the plan.
  expect(await held(other, "Wheat flour")).toBe("1000");
  await open(other);
  await stock(other).click();
  await expect(part(other, PIZZA)).toBeChecked();
  await expect(telling(other)).not.toBeChecked();
  await other.context().close();
});

onEachDevice(() => {
  test("finish dough, reload and finish the rest by keyboard", byKeyboard);

  test("finish a batch by touch", async ({ page }) => {
    await register(page);
    await cook(page);
    await openCooks(page, tap);
    await button(page, /^Resume Pizza/).tap();
    await page.getByRole("link", { name: "Finish", exact: true }).tap();
    await stock(page).tap();
    await part(page, PIZZA).tap();
    await telling(page).tap();
    await entry(page, "Thrown away").fill("50");
    await expect(page.getByText("550 g left to keep")).toBeVisible();
    await credit(page).selectOption({ label: "A new food…" });
    await page
      .getByRole("textbox", { name: /^Name of the new food/ })
      .fill("Spare dough");
    await fits(page);
    await expect(done(page)).toBeEnabled();
    await done(page).tap();
    await expect(
      page.getByText(
        /Spare dough \(a new food\) in stock went from 0 to 550 g/,
      ),
    ).toBeVisible();
    expect(await held(page, "Wheat flour")).toBe("300");
    expect(await held(page, "Spare dough")).toBe("550");
    await fits(page);

    // The pizza is not made after all. Dropping it takes and gives nothing more.
    await openCooks(page, tap);
    await button(page, /^Resume Pizza/).tap();
    await button(page, "Drop this cook").tap();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Yes, drop it" })
      .tap();
    await expect
      .poll(
        async () =>
          (
            await call<{ cook_sessions: object[] }>(
              page,
              "GET",
              "/cook-sessions",
            )
          ).cook_sessions,
      )
      .toEqual([]);
    expect(await held(page, "Wheat flour")).toBe("300");
    expect(await held(page, "Spare dough")).toBe("550");
  });
});
