import { expect, type Locator, type Page } from "@playwright/test";
import { register, test } from "./fixtures";
import { pressEnter } from "./keyboard";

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
      expect(
        await target.evaluate((node) => getComputedStyle(node).outlineStyle),
      ).not.toBe("none");
      return;
    }
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached " + target.toString());
}

async function openPlan(page: Page, press: (target: Locator) => Promise<void>) {
  await page.reload();
  await press(page.getByRole("button", { name: "Load library" }));
  await press(page.getByRole("button", { name: "Dinner", exact: true }));
  // The linked methods load late and push the button down, under a tap aimed at it.
  await expect(page.getByText("Linked method").first()).toBeVisible();
  await press(page.getByRole("button", { name: "Open cooking plan" }));
  await expect(links(page)).toBeVisible();
}

const links = (page: Page) =>
  page.getByRole("region", { name: "Linked recipes", exact: true });
/** One use's entry, found by the control that names it. */
const entry = (page: Page, name: string) =>
  links(page)
    .getByRole("listitem")
    .filter({
      has: page.getByRole("combobox", {
        name: "Source for " + name,
        exact: true,
      }),
    });
const prepared = (page: Page) =>
  page.getByRole("region", { name: "Prepared stock" });
const sauceBatch = (page: Page) =>
  page.getByRole("group", { name: /^Sauce batch for/ });
const phoneWidth = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth);
const previewed = (page: Page) =>
  expect(
    page.getByText("Preview updated. Save to keep these choices."),
  ).toBeVisible();

test("stored sauce is shared, then bought, saved and listed by keyboard on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await register(page);
  await kitchen(page);
  const press = async (target: Locator) => {
    await tabTo(page, target);
    await pressEnter(target);
  };
  await openPlan(page, press);

  // The direct use is supplied first. The pie's sauce gets the rest and makes 50 g.
  await expect(entry(page, "Sauce")).toContainText(
    "Stored 120 g · Buy 0 g · Make 0 g",
  );
  await expect(entry(page, "Pie › Sauce")).toContainText(
    "Stored 30 g · Buy 0 g · Make 50 g",
  );
  await expect(sauceBatch(page)).toContainText("25 g tomatoes");
  await expect(prepared(page)).toContainText(
    "150 g recorded · 150 g planned here · 0 g left",
  );

  const nested = page.getByRole("textbox", {
    name: "From stock for Pie › Sauce (g)",
  });
  await tabTo(page, nested);
  await page.keyboard.type("80");
  await press(page.getByRole("button", { name: "Preview plan" }));
  await previewed(page);
  await expect(entry(page, "Sauce")).toContainText(
    "Stored 70 g · Buy 0 g · Make 50 g",
  );
  await expect(entry(page, "Pie › Sauce")).toContainText("Covered from stock");

  const source = page.getByRole("combobox", {
    name: "Source for Sauce",
    exact: true,
  });
  await tabTo(page, source);
  await page.keyboard.type("Buy");
  await expect(entry(page, "Sauce")).toContainText(
    "Stored 70 g · Buy 50 g · Make 0 g",
  );
  await expect(sauceBatch(page)).toHaveCount(0);
  const stock = page.getByRole("region", { name: "Stock readiness" });
  await expect(stock).toContainText("Red sauce · 50 g");
  await expect(stock).not.toContainText("tomatoes");

  await press(page.getByRole("button", { name: "Save cooking plan" }));
  await expect(page.getByText("Cooking plan saved.")).toBeVisible();
  await press(
    page.getByRole("button", { name: "Create or open grocery list" }),
  );
  await expect(page.getByText("Grocery list ready.")).toBeVisible();
  const saved = await call<{ grocery_lists: Array<{ id: string }> }>(
    page,
    "GET",
    "/groceries",
  );
  const { lines } = await call<{
    lines: Array<{ food: string; shortfall: string }>;
  }>(page, "GET", "/groceries/" + saved.grocery_lists[0].id);
  expect(lines.map((l) => [l.food, l.shortfall])).toEqual([
    ["Red sauce", "50"],
  ]);

  await openPlan(page, press);
  await expect(page.getByText("Saved plan", { exact: true })).toBeVisible();
  await expect(source).toHaveValue("buy");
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

    const source = page.getByRole("combobox", {
      name: "Source for Pie › Sauce",
    });
    await source.tap();
    await source.selectOption({ label: "Make all" });
    await previewed(page);
    await expect(entry(page, "Pie › Sauce")).toContainText(
      "Stored 0 g · Buy 0 g · Make 80 g",
    );
    await expect(entry(page, "Pie › Sauce")).toContainText(
      "Stock left untouched",
    );
    const extra = page.getByRole("textbox", {
      name: "Extra to make for Pie › Sauce (g)",
    });
    await extra.tap();
    await extra.fill("120");
    await page
      .getByRole("checkbox", {
        name: "Plan to keep the extra as Red sauce, for Pie › Sauce",
      })
      .tap();
    await page.getByRole("button", { name: "Preview plan" }).tap();
    await expect(sauceBatch(page)).toContainText(
      "Includes 120 g planned extra",
    );
    await expect(sauceBatch(page)).toContainText(
      "Plan to keep 120 g as Red sauce",
    );
    await expect(prepared(page)).toContainText(
      "150 g recorded · 120 g planned here · 30 g left",
    );
    await page.getByRole("button", { name: "Save cooking plan" }).tap();
    await expect(page.getByText("Cooking plan saved.")).toBeVisible();
    expect(await stockValues(page)).toEqual(['"value":"150"']);
    expect(await phoneWidth(page)).toBeLessThanOrEqual(390);
    await links(page).screenshot({ path: "shots/e04c-touch.png" });

    await openPlan(page, tap);
    await expect(extra).toHaveValue("120");
    await extra.fill("130");
    await expect
      .poll(() => page.evaluate(() => JSON.stringify(sessionStorage)))
      .toContain("extra_amount");
    await page.getByRole("button", { name: "Sign out" }).tap();
    await expect(page.getByLabel("Username")).toBeVisible();
    expect(
      await page.evaluate(() => JSON.stringify(sessionStorage)),
    ).not.toContain("extra_amount");
  });
});
