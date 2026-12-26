import { expect, type Locator, type Page } from "@playwright/test";
import { register, test, openLibrary, signOut } from "./fixtures";
import { expectFocusShown, pressEnter } from "./keyboard";
import { press as byKey } from "./cooking";
import { deeper, openChoices, saveChoices } from "./loaded";
import { listed, said } from "./shopping";

type Seeded = {
  id: string;
  revision_id: string;
  document: { outputs?: Array<{ id: string }> };
};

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
    // A preview writes nothing, so it takes no key.
    data:
      body && !path.endsWith("/preview")
        ? { operation_id: crypto.randomUUID(), ...body }
        : body,
    headers: { Authorization: "Bearer " + token },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as T;
}

const line = (amount: string, unit: string, food: string) => ({
  text: amount + " " + unit + " " + food,
  interpretation: {
    requirements: [{ choices: [{ food, amount: { value: amount, unit } }] }],
  },
});

const linkTo = (
  child: Seeded,
  label: string,
  amount: string,
  unit: string,
) => ({
  label,
  recipe_id: child.id,
  revision_id: child.revision_id,
  output_id: child.document.outputs![0].id,
  amount,
  unit,
});

/** 150 g of stored red sauce, needed 120 g directly and 80 g inside a pie. */
async function kitchen(page: Page) {
  const food = await call<{ id: string }>(page, "POST", "/catalog/foods", {
    name: "Red sauce",
    form: "",
  });
  const mode = { scope: "food", target: food.id, mode: "quantity" };
  const operation = crypto.randomUUID();
  const preview = await call<{ preview_digest: string }>(
    page,
    "POST",
    "/stock/settings/preview",
    mode,
  );
  await call(page, "POST", "/stock/settings", {
    ...mode,
    operation_id: operation,
    preview_digest: preview.preview_digest,
  });
  await call(page, "POST", "/stock/change", {
    food_id: food.id,
    action: "recalibrate",
    version: 0,
    amount: "150",
    unit: "g",
    reason: "Count",
  });
  const sauce = await call(page, "POST", "/recipes", {
    document: {
      title: "Sauce",
      ingredients: [line("200", "g", "tomatoes")],
      steps: [{ text: "Stir until smooth." }],
      outputs: [
        {
          label: "Red sauce",
          food_id: food.id,
          yield: { amount: "400", unit: "g" },
        },
      ],
    },
  });
  const pie = await call(page, "POST", "/recipes", {
    document: {
      title: "Pie",
      ingredients: [line("250", "g", "flour")],
      outputs: [{ label: "Pie", yield: { amount: "1", unit: "unit" } }],
      components: [linkTo(sauce, "Filling", "80", "g")],
    },
  });
  await call(page, "POST", "/recipes", {
    document: {
      title: "Dinner",
      components: [
        linkTo(sauce, "Left", "120", "g"),
        linkTo(pie, "Pie", "1", "unit"),
      ],
    },
  });
}

const stockValues = async (page: Page) => {
  const stock = await call<unknown>(page, "GET", "/stock");
  return JSON.stringify(stock).match(/"value":"[^"]*"/g);
};

/** Moves focus with Tab alone and checks that the focused control shows it. */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeEnabled();
  for (let i = 0; i < 300; i++) {
    if (
      await target.evaluate((node) => node === node.ownerDocument.activeElement)
    ) {
      await expectFocusShown(target);
      return;
    }
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached " + target.toString());
}

async function openPlan(page: Page, press: (target: Locator) => Promise<void>) {
  await page.reload();
  await openLibrary(page, press);
  await press(page.getByRole("button", { name: "Dinner", exact: true }));
  await openChoices(page, press);
  await expect(links(page)).toBeVisible();
}

const section = (page: Page) =>
  page.getByRole("group", { name: "Change what I use" });
const links = (page: Page) =>
  page.getByRole("region", { name: "Recipes in this one" });
/** One use's row, which says where the portion comes from. A press shows its settings. */
const entry = (page: Page, name: string) =>
  links(page).getByRole("button", { name: new RegExp("^" + name + " ") });
const prepared = (page: Page) =>
  page.getByRole("region", { name: "Prepared stock" });
/** Dev mode keeps the balances of prepared stock one press away. */
const workedOut = (page: Page) =>
  deeper(section(page), "How this is worked out");
const sauceBatch = (page: Page) =>
  links(page)
    .getByRole("heading", { level: 4, name: /^To make .* of Sauce/ })
    .locator("..");
const phoneWidth = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth);

test("stored sauce is shared, then bought, saved and listed by keyboard on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await register(page);
  await kitchen(page);
  const press = async (target: Locator) => {
    await expect(target).toBeEnabled();
    // The arrows move inside a menu, and Tab does not.
    if ((await target.getAttribute("role")) === "menuitem")
      return byKey(page, target);
    await tabTo(page, target);
    await pressEnter(target);
  };
  await openPlan(page, press);

  // The direct use is supplied first. The pie's sauce gets the rest and makes 50 g.
  await expect(entry(page, "Sauce")).toContainText("120 g from stock");
  await expect(entry(page, "Sauce")).not.toContainText(/to (buy|make)/);
  await expect(entry(page, "Pie › Sauce")).toContainText(
    "30 g from stock, 50 g to make",
  );
  await expect(sauceBatch(page)).toContainText("tomatoes 25 g");
  await press(workedOut(page));
  await expect(prepared(page)).toContainText(
    "150 g recorded · 150 g planned here · 0 g left",
  );

  await press(entry(page, "Pie › Sauce"));
  const nested = page.getByRole("textbox", {
    name: "From stock for Pie › Sauce, in g",
  });
  await tabTo(page, nested);
  await page.keyboard.type("80");
  await expect(entry(page, "Sauce")).toContainText(
    "70 g from stock, 50 g to make",
  );
  await expect(entry(page, "Pie › Sauce")).toContainText("80 g from stock");
  await expect(entry(page, "Pie › Sauce")).not.toContainText("to make");

  await press(entry(page, "Sauce"));
  const source = page.getByRole("radio", {
    name: "Use what there is and buy the rest",
  });
  await tabTo(
    page,
    page.getByRole("radio", { name: "Use what there is and make the rest" }),
  );
  await page.keyboard.press("ArrowDown");
  await expect(source).toBeChecked();
  await expect(entry(page, "Sauce")).toContainText(
    "70 g from stock, 50 g to buy",
  );
  await expect(sauceBatch(page)).toHaveCount(0);
  const answer = page.getByRole("status", { name: "With these choices" });
  await expect(answer).toContainText("Missing red sauce");
  await expect(answer).not.toContainText("tomatoes");

  await saveChoices(section(page), press);
  await press(deeper(section(page), /More$/));
  await press(page.getByRole("button", { name: "Add to shopping list" }));
  await expect(
    said(page, "Added 2 things for Dinner. Not sure about 250 g flour"),
  ).toBeVisible();
  expect(
    (await listed(page)).items.map(({ name, amount }) => [name, amount]),
  ).toEqual([
    ["250 g flour", "250"],
    ["Red sauce", "50"],
  ]);

  await openPlan(page, press);
  await expect(
    section(page).getByText(/^(Not saved yet|Nothing is saved)/),
  ).toHaveCount(0);
  await press(entry(page, "Sauce"));
  await expect(source).toBeChecked();
  await press(entry(page, "Pie › Sauce"));
  await expect(nested).toHaveValue("80");
  expect(await stockValues(page)).toEqual(['"value":"150"']);
  expect(await phoneWidth(page)).toBeLessThanOrEqual(390);
  await links(page).screenshot({ path: "shots/e04c-phone.png" });
  await page.setViewportSize({ width: 1280, height: 900 });
  await links(page).screenshot({ path: "shots/e04c-desktop.png" });
});

test.describe("on a touch phone", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });

  test("sources and extra yield are chosen by tapping, and signing out drops the draft", async ({
    page,
  }) => {
    await register(page);
    await kitchen(page);
    const tap = (target: Locator) => target.tap();
    await openPlan(page, tap);

    await entry(page, "Pie › Sauce").tap();
    await page.getByRole("radio", { name: "Make all of it" }).tap();
    await expect(entry(page, "Pie › Sauce")).toContainText("80 g to make");
    await expect(entry(page, "Pie › Sauce")).not.toContainText("from stock");
    const extra = page.getByRole("textbox", {
      name: "Extra Pie › Sauce to make, in g",
    });
    await extra.tap();
    await extra.fill("120");
    await page
      .getByRole("checkbox", { name: "Keep the extra as Red sauce" })
      .tap();
    await expect(sauceBatch(page)).toContainText("With 120 g extra");
    await expect(sauceBatch(page)).toContainText("120 g to keep as Red sauce");
    await workedOut(page).tap();
    await expect(prepared(page)).toContainText(
      "150 g recorded · 120 g planned here · 30 g left",
    );
    await saveChoices(section(page), tap);
    expect(await stockValues(page)).toEqual(['"value":"150"']);
    expect(await phoneWidth(page)).toBeLessThanOrEqual(390);
    await links(page).screenshot({ path: "shots/e04c-touch.png" });

    await openPlan(page, tap);
    await entry(page, "Pie › Sauce").tap();
    await expect(extra).toHaveValue("120");
    await extra.fill("130");
    await expect
      .poll(() => page.evaluate(() => JSON.stringify(sessionStorage)))
      .toContain("extra_amount");
    await signOut(page, tap);
    await expect(page.getByLabel("Username")).toBeVisible();
    expect(
      await page.evaluate(() => JSON.stringify(sessionStorage)),
    ).not.toContain("extra_amount");
  });
});
