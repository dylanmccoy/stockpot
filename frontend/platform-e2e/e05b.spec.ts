import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { onEachDevice, register, test } from "./fixtures";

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
        ? { operation_id: randomUUID(), ...body }
        : body,
    headers: { Authorization: "Bearer " + token },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as T;
}

type Choice = [food: string, foodId: string | null, value: string];
/** A line in grams. More than one choice makes them the author's alternatives. */
const line = (text: string, ...choices: Choice[]) => ({
  text,
  interpretation: {
    requirements: [
      {
        choices: choices.map(([food, food_id, value]) => ({
          food,
          food_id,
          amount: { value, unit: "g" },
        })),
      },
    ],
  },
});
const butter = (value: string) =>
  line(`${value} g butter`, ["butter", "food:butter", value]);

async function count(page: Page, food: string, amount: string) {
  const mode = { scope: "food", target: food, mode: "quantity" };
  const { preview_digest } = await call<{ preview_digest: string }>(
    page,
    "POST",
    "/stock/settings/preview",
    mode,
  );
  await call(page, "POST", "/stock/settings", { ...mode, preview_digest });
  await call(page, "POST", "/stock/change", {
    food_id: food,
    action: "recalibrate",
    version: 0,
    amount,
    unit: "g",
    reason: "Count",
  });
}
const cook = (page: Page, title: string, document: object) =>
  call(page, "POST", "/recipes", { document: { title, ...document } });
const dish = (recipe: Seeded, factor = "1", included = true) => ({
  recipe_id: recipe.id,
  revision_id: recipe.revision_id,
  factor,
  included,
});

const totals = (page: Page) =>
  page.getByRole("region", { name: "Meal totals" });
/** One food's combined need. */
const need = (page: Page, food: string) =>
  totals(page)
    .locator(".meal-needs > li")
    .filter({ has: page.locator("strong", { hasText: food }) });
const stockValues = async (page: Page) =>
  JSON.stringify(await call<unknown>(page, "GET", "/stock"))
    .match(/"value":"[^"]*"/g)
    ?.sort();
const width = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth);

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

/** Pasta and Pizza share a sauce. Greens and its batches take butter or oil. Cake wants all the butter. */
async function sunday(page: Page) {
  const [red, tomatoes] = [
    await call(page, "POST", "/catalog/foods", {
      name: "Red sauce",
      form: "",
    }),
    await call(page, "POST", "/catalog/foods", {
      name: "Tomatoes",
      form: "",
    }),
  ];
  for (const [food, amount] of [
    ["food:butter", "100"],
    ["food:olive-oil", "100"],
    [tomatoes.id, "80"],
    [red.id, "150"],
  ])
    await count(page, food, amount);
  const either = (value: string) =>
    line(
      `${value} g butter or olive oil`,
      ["butter", "food:butter", value],
      ["olive oil", "food:olive-oil", value],
    );
  const sauce = await cook(page, "Sauce", {
    ingredients: [
      line("200 g tomatoes", ["tomatoes", tomatoes.id, "200"]),
      either("80"),
    ],
    outputs: [
      {
        label: "Red sauce",
        food_id: red.id,
        yield: { amount: "400", unit: "g" },
      },
    ],
  });
  const using = (amount: string) => ({
    components: [
      {
        label: "Sauce",
        recipe_id: sauce.id,
        revision_id: sauce.revision_id,
        output_id: sauce.document.outputs![0].id,
        amount,
        unit: "g",
      },
    ],
  });
  const dishes = [
    await cook(page, "Pasta", using("200")),
    await cook(page, "Pizza", using("150")),
    await cook(page, "Greens", { ingredients: [either("50")] }),
    await cook(page, "Cake", { ingredients: [butter("100")] }),
  ];
  await call(page, "POST", "/meals", {
    name: "Sunday",
    multiplier: "1",
    dishes: dishes.map((made) => dish(made)),
  });
}

/** A dish's linked recipes, and where its sauce comes from. */
const linked = (page: Page, name: string) =>
  page.getByRole("region", { name: "Linked recipes in " + name });
const pizzaSource = (page: Page) =>
  page.getByRole("combobox", { name: "Source for Sauce in dish 2: Pizza" });

async function press(page: Page, target: Locator) {
  await tabTo(page, target);
  await page.keyboard.press("Enter");
}

const byKeyboard = async ({ signedInPage: page }: { signedInPage: Page }) => {
  await count(page, "food:butter", "100");
  const potatoes = line("225 g potatoes", ["potatoes", null, "225"]);
  const steak = await cook(page, "Steak", { ingredients: [butter("10")] });
  const mash = await cook(page, "Mash", {
    ingredients: [potatoes, butter("10")],
  });
  const asparagus = await cook(page, "Asparagus", {
    ingredients: [butter("20")],
  });
  const sauce = await cook(page, "Sauce", { ingredients: [butter("30")] });
  await call(page, "POST", "/meals", {
    name: "Steak dinner",
    multiplier: "1",
    dishes: [
      dish(steak, "4"),
      dish(mash, "6"),
      dish(asparagus, "1", false),
      dish(sauce),
    ],
  });
  const asked: string[] = [];
  page.on("request", (request) => {
    if (/\/(stock|preview)/.test(new URL(request.url()).pathname))
      asked.push(request.url());
  });

  await press(page, page.getByRole("button", { name: "Meals", exact: true }));
  await press(
    page,
    page.getByRole("button", { name: "Steak dinner (4 dishes)" }),
  );
  await expect(page.getByText("Ready to use.")).toBeVisible();
  expect(asked).toEqual([]);

  await press(page, page.getByRole("button", { name: "Show totals" }));
  await expect(totals(page)).toContainText("Short: some of what the dinner");
  await expect(need(page, "Butter")).toContainText(
    "130 g needed · 100 g from stock",
  );
  await expect(need(page, "Butter")).toContainText("Short 30 g");
  await expect(need(page, "Butter").getByRole("listitem")).toHaveText([
    "dish 1: Steak · 40 g",
    "dish 2: Mash · 60 g",
    "dish 4: Sauce · 30 g · 30 g not covered",
  ]);
  await expect(need(page, "potatoes")).toContainText("1350 g needed");
  await expect(totals(page)).toContainText(
    "Planned only. Nothing is reserved or taken from stock.",
  );
  await totals(page).screenshot({
    path: `shots/e05b-${page.viewportSize()!.width}.png`,
  });

  const multiplier = page.getByLabel("Meal multiplier");
  await multiplier.focus();
  await page.keyboard.press("Control+A");
  await page.keyboard.type("2");
  await expect(totals(page)).toContainText("Out of date");
  await press(page, page.getByRole("button", { name: "Update totals" }));
  await expect(need(page, "Butter")).toContainText("260 g needed");
  await expect(need(page, "Butter")).toContainText("Short 160 g");
  await expect(totals(page)).not.toContainText("Out of date");
  expect(asked).toHaveLength(2);

  await press(page, page.getByRole("button", { name: "Save meal" }));
  await expect(page.getByText("Meal saved.")).toBeVisible();
  expect(await stockValues(page)).toEqual(['"value":"100"']);
  const lists = await call<{ grocery_lists: unknown[] }>(
    page,
    "GET",
    "/groceries",
  );
  expect(lists.grocery_lists).toEqual([]);
};

test("a dish's sauce is bought instead by keyboard", async ({
  signedInPage: page,
}) => {
  await sunday(page);
  await press(page, page.getByRole("button", { name: "Meals", exact: true }));
  await press(page, page.getByRole("button", { name: "Sunday (4 dishes)" }));
  await press(page, page.getByRole("button", { name: "Show totals" }));
  await expect(need(page, "Tomatoes")).toContainText("Short 20 g");
  await tabTo(page, pizzaSource(page));
  await page.keyboard.type("Buy");
  await expect(need(page, "Red sauce")).toContainText("Short 150 g");
  await expect(linked(page, "dish 2: Pizza")).toContainText(
    "Stored 0 g · Buy 150 g · Make 0 g",
  );
  await press(page, page.getByRole("button", { name: "Save meal" }));
  await expect(page.getByText("Meal saved.")).toBeVisible();
});

onEachDevice(() => {
  test(
    "the steak dinner is totalled, doubled and saved by keyboard",
    byKeyboard,
  );

  test("dishes share stored sauce, and buying it for one is saved with the dinner", async ({
    page,
  }) => {
    await register(page);
    await sunday(page);
    const open = async () => {
      await page.getByRole("button", { name: "Meals", exact: true }).tap();
      await page.getByRole("button", { name: "Sunday (4 dishes)" }).tap();
      await expect(page.getByText("Ready to use.")).toBeVisible();
      await page.getByRole("button", { name: "Show totals" }).tap();
      await expect(totals(page)).toBeVisible();
    };
    await page.reload();
    await open();

    // Pasta comes first, so it takes all the stored sauce. Oil covers what can take it.
    await expect(linked(page, "dish 1: Pasta")).toContainText(
      "Stored 150 g · Buy 0 g · Make 50 g",
    );
    await expect(linked(page, "dish 2: Pizza")).toContainText(
      "Stored 0 g · Buy 0 g · Make 150 g",
    );
    await expect(
      page.getByText("Planned with olive oil, going by stock."),
    ).toBeVisible();
    await expect(need(page, "Butter")).toContainText("Covered");
    await expect(need(page, "Tomatoes")).toContainText("Short 20 g");
    await expect(need(page, "Tomatoes")).toContainText(
      "dish 2: Pizza, for its Sauce · 75 g · 20 g not covered",
    );
    await expect(
      totals(page).getByRole("region", { name: "Prepared stock" }),
    ).toContainText("150 g recorded · 150 g planned here · 0 g left");
    expect(await width(page)).toBeLessThanOrEqual(page.viewportSize()!.width);
    await page.screenshot({
      path: `shots/e05b-touch-${page.viewportSize()!.width}.png`,
      fullPage: true,
    });

    const source = pizzaSource(page);
    await source.tap();
    await source.selectOption({ label: "Buy remainder" });
    await expect(need(page, "Red sauce")).toContainText("Short 150 g");
    await expect(need(page, "Tomatoes")).toContainText("Covered");
    await page.getByRole("button", { name: "Save meal" }).tap();
    await expect(page.getByText("Meal saved.")).toBeVisible();

    await page.reload();
    await open();
    await expect(source).toHaveValue("buy");
    await expect(need(page, "Red sauce")).toContainText("Short 150 g");
    expect(await stockValues(page)).toEqual(
      ["100", "100", "150", "80"].map((v) => `"value":"${v}"`),
    );
    expect(await width(page)).toBeLessThanOrEqual(page.viewportSize()!.width);
    await totals(page).screenshot({
      path: `shots/e05b-touch-bought-${page.viewportSize()!.width}.png`,
    });

    // Signing out leaves nothing of the dinner in the tab.
    await page.getByLabel("Meal name").fill("Sunday lunch");
    await expect
      .poll(() => page.evaluate(() => JSON.stringify(sessionStorage)))
      .toContain("component_choices");
    await page.getByRole("button", { name: "Sign out" }).tap();
    await expect(page.getByLabel("Username")).toBeVisible();
    expect(await page.evaluate(() => Object.keys(sessionStorage))).toEqual([]);
  });
});
