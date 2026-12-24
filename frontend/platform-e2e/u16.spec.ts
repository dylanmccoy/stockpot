import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { call, seed as recipe, type Seeded } from "./dinners";
import { openLibrary, register, SCREENS, test } from "./fixtures";
import { pressEnter } from "./keyboard";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import {
  bought,
  button,
  focused,
  merge,
  NAME,
  openFood,
  past,
  read,
  seed as scallions,
  title,
} from "./scallions";

const DARK = "rgb(27, 18, 12)";
const words = (page: Page) =>
  page.getByRole("list", { name: "Words without a food" });
const sheet = (page: Page, word = "zaatar") =>
  page.getByRole("dialog", { name: `Choose a food for “${word}”` });
const merging = (page: Page) =>
  page.getByRole("region", { name: "Merge this food" });
const mode = async (page: Page, mode: "chef" | "dev") => {
  const { version } = await read<{ version: number }>(
    page,
    "/preferences/interface",
  );
  await call(page, "PUT", "/preferences/interface", { version, mode });
};

const plain = (page: Page, name: string, ...lines: string[]) =>
  recipe(page, {
    title: name,
    ingredients: lines.map((text) => ({ text })),
    steps: [{ text: "Cook." }],
  });
/** A cook in chef mode with recipes that name three words without a food, and Zaatar to choose. */
async function kitchen(page: Page) {
  await register(page);
  await mode(page, "chef");
  const { id: zaatar } = await call(page, "POST", "/catalog/foods", {
    name: "Zaatar",
    form: "",
    category_id: null,
  });
  const soup = await plain(page, "Soup", "1 tbsp zaatar", "1 tsp zaatar");
  await plain(page, "Stew", "2 tbsp Zaatar", "11/2 cups buttermilk");
  await plain(page, "Bread", "1 cup emmer flour");
  await plain(page, "Cake", "2 tsp amchur");
  const pie = await plain(page, "Pie", "1 cup emmer flour");
  await call(page, "POST", `/recipes/${pie.id}/archive`, {
    base_revision: pie.revision_id,
  });
  await page.goto("/foods");
  await expect(words(page)).toBeVisible();
  return { zaatar, soup };
}
type Document = {
  ingredients: Array<{
    text: string;
    interpretation?: {
      requirements: Array<{ choices: Array<{ food_id: string | null }> }>;
    };
  }>;
  steps: Array<{ text: string }>;
};
const document = async (page: Page, { id }: { id: string }) =>
  (await read<{ document: Document }>(page, "/recipes/" + id)).document;
const foodsOf = ({ ingredients }: Document) =>
  ingredients.map(
    ({ interpretation }) =>
      interpretation?.requirements[0].choices[0].food_id ?? null,
  );

test("the most used word opens by keyboard, and its food is kept", async ({
  page,
}) => {
  const { zaatar, soup } = await kitchen(page);
  await expect(words(page).getByRole("listitem")).toHaveText([
    "zaatar2 recipes",
    "amchur1 recipe",
    "emmer flour1 recipe",
  ]);
  await pressEnter(button(page, "zaatar"));
  await expect(sheet(page)).toBeVisible();
  // It looked for the word at once, and Escape gives the focus back.
  await expect(button(page, "Select Zaatar")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button(page, "zaatar")).toBeFocused();
  // The card shows the focus of the button that fills it.
  await expect(words(page).locator("[data-ui]").first()).not.toHaveCSS(
    "outline-style",
    "none",
  );
  await pressEnter(button(page, "zaatar"));
  await pressEnter(button(page, "Select Zaatar"));
  await expect(
    page.getByText("Zaatar is now the food for “1 tbsp zaatar” in Soup."),
  ).toBeVisible();
  await expect(sheet(page)).toHaveCount(0);
  await focused(page.getByRole("heading", { name: "Needs attention" }));
  await page.reload();
  // The other line of Soup is still open.
  await expect(words(page).getByRole("listitem").first()).toHaveText(
    "zaatar2 recipes",
  );
  await expect(foodsOf(await document(page, soup))).toEqual([zaatar, null]);
  await pressEnter(button(page, "zaatar"));
  await expect(
    sheet(page).getByLabel("Which of the 2 lines").getByRole("option"),
  ).toHaveText(["Soup · 1 tsp zaatar", "Stew · 2 tbsp Zaatar"]);
});

test("a food goes into a recipe that someone else changed", async ({
  page,
}) => {
  const { zaatar, soup } = await kitchen(page);
  await button(page, "zaatar").click();
  await expect(button(page, "Select Zaatar")).toBeVisible();
  const before = await document(page, soup);
  await call(page, "PUT", "/recipes/" + soup.id, {
    base_revision: soup.revision_id,
    document: { ...before, steps: [...before.steps, { text: "Rest." }] },
  });
  await button(page, "Select Zaatar").click();
  await expect(sheet(page).getByRole("alert")).toContainText(
    "Someone else changed Soup",
  );
  expect(foodsOf(await document(page, soup))).toEqual([null, null]);
  await button(page, "Save Zaatar").click();
  await expect(sheet(page)).toHaveCount(0);
  const saved = await document(page, soup);
  expect(foodsOf(saved)).toEqual([zaatar, null]);
  expect(saved.steps).toHaveLength(2);
});

test.describe("by touch", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });

  test("choosing a food and merging two at 390 px", async ({ page }) => {
    const { zaatar, soup } = await kitchen(page);
    await scallions(page);
    await button(page, "zaatar").tap();
    await sheet(page)
      .getByLabel("Which of the 3 lines")
      .selectOption("Soup · 1 tsp zaatar");
    await button(page, "Select Zaatar").tap();
    await expect(sheet(page)).toHaveCount(0);
    expect(foodsOf(await document(page, soup))).toEqual([null, zaatar]);

    await openFood(page, "Garden scallions", true);
    await button(page, "Merge into another food").tap();
    await merging(page)
      .getByLabel("Search foods for the food to keep")
      .fill("market scallions");
    await button(page, "Find foods for the food to keep").tap();
    await button(page, "Select Market scallions").tap();
    // What the merge asks is said without the full list.
    const keep = merging(page).getByLabel(/^Keep the surviving food’s: 75 g/);
    await expect(keep).toBeInViewport();
    await expect(
      merging(page).getByRole("region", { name: "Stock after the merge" }),
    ).toBeHidden();
    await keep.tap();
    await expect(
      merging(page).getByText(
        /^Merging retires Garden scallions and leaves Market scallions with 250 g in stock/,
      ),
    ).toBeVisible();
    await button(page, "Merge foods").tap();
    await expect(title(page, "Market scallions")).toBeInViewport();
    await expectNoSideways(page);
  });
});

test("the address of a food", async ({ page, browser }) => {
  const { zaatar } = await kitchen(page);
  await openFood(page, "Zaatar");
  expect(new URL(page.url()).pathname).toBe("/foods/" + zaatar);
  await page.reload();
  await expect(title(page, "Zaatar")).toBeVisible();
  await page.goBack();
  await expect(title(page, "Foods")).toBeVisible();
  await page.goForward();
  await expect(title(page, "Zaatar")).toBeVisible();
  // Another household learns nothing from the address.
  const other = await (await browser.newContext()).newPage();
  await register(other);
  for (const id of [zaatar, "nothing"]) {
    await other.goto("/foods/" + id);
    await expect(title(other, "Page not found")).toBeVisible();
    await expect(other.getByText("Zaatar")).toHaveCount(0);
  }
  await other.goto("/foods/food:onion");
  await expect(title(other, "Onion (fresh)")).toBeVisible();
  await other.context().close();
});

test("a link to a food opens after signing in", async ({ page }) => {
  await page.goto("/foods/food:onion");
  await page.getByLabel("Username").fill("link_" + randomUUID());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await button(page, "Register").click();
  await expect(title(page, "Onion (fresh)")).toBeVisible();
});

test("the address of a merged food", async ({ page }) => {
  await register(page);
  const foods = await scallions(page);
  await merge(page, foods);
  await page.goto("/foods/" + foods[0]);
  await expect(title(page, "Market scallions")).toBeVisible();
  const said = page.getByText("Garden scallions was merged into this food.");
  await expect(said).toBeVisible();
  await pressEnter(button(page, "Past merges"));
  await pressEnter(button(page, "Preview the undo of " + NAME));
  await pressEnter(button(page, "Undo this merge"));
  // Both foods stand under the message, and this address shows the first again.
  await expect(
    page.getByRole("region", { name: "Foods after the undo" }),
  ).toBeVisible();
  await expect(title(page, "Garden scallions")).toBeFocused();
  await page.reload();
  await expect(title(page, "Garden scallions")).toBeVisible();
  await expect(said).toHaveCount(0);
});

test("IDs show only in dev mode", async ({ page }) => {
  await register(page);
  await mode(page, "chef");
  const [garden, market] = await scallions(page);
  const open = async () => {
    await page.goto("/foods/" + garden);
    await page.getByText("Add a relationship").click();
    await page.getByText("Measurements, package sizes and history").click();
    await button(page, "Merge into another food").click();
    await merging(page)
      .getByLabel("Search foods for the food to keep")
      .fill("market scallions");
    await button(page, "Find foods for the food to keep").click();
    await button(page, "Select Market scallions").click();
    await page.getByText("Everything this merge changes").click();
    await expect(page.getByText("Records this merge touches")).toBeVisible();
  };
  await open();
  for (const id of [garden, market])
    await expect(page.locator("main")).not.toContainText(id);
  await expect(page.getByLabel("Target food ID")).toHaveCount(0);
  await expect(page.getByText(/^Reference/)).toHaveCount(0);

  await mode(page, "dev");
  await open();
  await expect(
    page.getByText(`Reference ${garden} · g · version 1`).first(),
  ).toBeVisible();
  await expect(page.getByText(/· content [0-9a-f]{8}/).first()).toBeVisible();
  await page.getByLabel("Target food ID").fill(market);
  await page.getByLabel("Reason").fill("Same plant");
  await pressEnter(button(page, "Save relationship"));
  await expect(
    page.getByText("Garden scallions counts as Market scallions · Same plant"),
  ).toBeVisible();
});

/** 1 lb of one flour, merged into another, after a cook took 300 ml. 301 g are left, with a long rest. */
async function longBalance(page: Page) {
  const [a, b] = await Promise.all(
    ["Garden flour", "Market flour"].map(async (name) => {
      const body = { name, form: "", category_id: "category:produce" };
      return (await call(page, "POST", "/catalog/foods", body)).id;
    }),
  );
  await call(page, "POST", "/stock/change", { ...bought(a, "1"), unit: "lb" });
  await call(page, "POST", "/measurements/evidence", {
    food: "Garden flour",
    food_id: a,
    from_amount: { value: "1", unit: "cup" },
    to_amount: { value: "120", unit: "g" },
    convention: "us_customary",
    context: "level",
    source: "kitchen scale",
    certainty: "exact",
    provenance: "measured",
  });
  await merge(page, [a, b]);
  const amount = { value: "300", unit: "ml" };
  const { id } = await recipe(page, {
    title: "Flatbread",
    ingredients: [
      {
        text: "300 ml flour",
        interpretation: {
          requirements: [
            { choices: [{ food: "Garden flour", food_id: a, amount }] },
          ],
        },
      },
    ],
    steps: [{ text: "Cook." }],
  });
  type Plan = Seeded & {
    version: number;
    selections: Record<string, object>;
    stock_check: {
      rows: Array<Record<"requirement_id" | "choice_id" | "food_id", string>>;
    };
  };
  const path = `/recipes/${id}/cooking-plan`;
  const plan = await read<Plan>(page, path);
  await call(page, "PUT", path, {
    base_revision: plan.revision_id,
    version: plan.version,
    scale: "1",
    checked: [],
    component_choices: [],
    selections: Object.fromEntries(
      Object.entries(plan.selections).map(([line, chosen]) => [
        line,
        { ...chosen, measurement_context: "level" },
      ]),
    ),
  });
  const now = await read<Plan>(page, path);
  const review = await call(page, "POST", `/recipes/${id}/cook-reviews`, {
    version: now.version,
    base_revision: now.revision_id,
    choices: Object.fromEntries(
      now.stock_check.rows.map((row) => [
        row.requirement_id,
        [row.choice_id, row.food_id],
      ]),
    ),
  });
  await call(page, "POST", "/cook-records", { review_id: review.id });
  return [a, b];
}

test("splits a balance that is too long to type", async ({ page }) => {
  await register(page);
  const [a, b] = await longBalance(page);
  await page.goto("/foods/" + b);
  await pressEnter(button(page, "Past merges"));
  const name = "Garden flour into Market flour";
  const item = past(page).getByRole("listitem", { name });
  await pressEnter(button(item, "Preview the undo of " + name));
  await pressEnter(button(item, "Split " + name));
  const share = (food: string) =>
    page.getByRole("textbox", { name: food + ", share of stock in g" });
  await share("Market flour").fill("100");
  await pressEnter(share("Market flour"));
  await pressEnter(button(item, "Give Garden flour the 201 g left"));
  await expect(share("Garden flour")).toHaveValue("201");
  await share("Market flour").fill("50");
  await expect(share("Garden flour")).toHaveValue("");
  await pressEnter(share("Market flour"));
  await expect(button(item, "Give Garden flour the 251 g left")).toBeVisible();
  await share("Market flour").fill("100");
  await pressEnter(share("Market flour"));
  await pressEnter(button(item, "Give Garden flour the 201 g left"));
  await pressEnter(button(item, "Split into two foods"));
  await expect(
    page.getByRole("region", { name: "Foods after the split" }),
  ).toBeVisible();
  await page.reload();
  await expect(title(page, "Market flour")).toBeVisible();
  type Food = { knowledge: { stock: Array<{ value: string }> } };
  const grams = async (id: string) =>
    (await read<Food>(page, "/catalog/foods/" + id)).knowledge.stock[0].value;
  expect(await grams(a)).toBe("3177053017210367/15772549100000");
  expect(await grams(b)).toBe("100");
});

/** Each look of the pages, as a function that brings it up. */
const LOOKS: Record<string, (page: Page) => Promise<unknown>> = {
  Foods: async (page) => {
    await page.goto("/foods");
    await page.getByLabel("Food name").fill("scallions");
    await button(page, "Find food").click();
    await expect(
      page.getByRole("link", { name: "Garden scallions" }),
    ).toBeVisible();
    await page.getByText("Add a food").click();
    await page.getByText("Categories", { exact: true }).click();
    await expect(page.getByText("Baking")).toBeVisible();
    await expect(words(page)).toBeVisible();
  },
  "the choice for a line": async (page) => {
    await page.goto("/foods");
    await button(page, "zaatar").click();
    await expect(button(page, "Select Zaatar")).toBeVisible();
  },
  "a merge": async (page) => {
    const { foods } = await read<{
      foods: Array<{ id: string; name: string }>;
    }>(page, "/catalog/search?q=garden%20scallions");
    const { id } = foods.find(({ name }) => name === "Garden scallions")!;
    await page.goto("/foods/" + id);
    await page.getByText("Add a relationship").click();
    await page.getByText("Measurements, package sizes and history").click();
    await button(page, "Merge into another food").click();
    await merging(page)
      .getByLabel("Search foods for the food to keep")
      .fill("market scallions");
    await button(page, "Find foods for the food to keep").click();
    await button(page, "Select Market scallions").click();
    await page.getByText("Everything this merge changes").click();
    await expect(page.getByText("Records this merge touches")).toBeVisible();
  },
};
/** Changes the foods after a merge, so that only a split can part them. Takes the place of `a merge`. */
async function split(page: Page) {
  const { foods } = await read<{ foods: Array<{ id: string; name: string }> }>(
    page,
    "/catalog/search?q=scallions",
  );
  const [garden, market] = ["Garden scallions", "Market scallions"].map(
    (name) => foods.find((food) => food.name === name)!.id,
  );
  await merge(page, [garden, market]);
  await call(page, "POST", "/stock/change", bought(market, "50", 4));
  await page.goto("/foods/" + garden);
  await button(page, "Past merges").click();
  await button(page, "Preview the undo of " + NAME).click();
  await button(page, "Split " + NAME).click();
  await expect(
    page.getByRole("textbox", {
      name: "Garden scallions, share of stock in g",
    }),
  ).toBeVisible();
}

for (const [name, show] of [
  ...Object.entries(LOOKS),
  ["a split", split],
] as const)
  test(`readable, reachable and not sideways · ${name}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await kitchen(page);
    await scallions(page);
    await show(page);
    for (const width of [1280, 768, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expectNoSideways(page);
      if (width === 768) continue;
      await expectReadable(page);
      await expectTouchable(page);
    }
    // It follows the device while it is open, and nothing moves by itself.
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await expect(page.locator("body")).toHaveCSS("background-color", DARK);
    expect(
      await page.evaluate(
        () =>
          window.document
            .getAnimations()
            .filter(({ playState }) => playState === "running").length,
      ),
    ).toBe(0);
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    await expectNoSideways(page);
  });

test("the picker on an old screen at 390 px", async ({ page }) => {
  await page.setViewportSize(SCREENS.phone);
  await register(page);
  await openLibrary(page);
  await button(page, "New recipe").click();
  await button(page, "Add ingredient").click();
  await page.getByLabel("Ingredient 1").fill("1 onion");
  await button(page, "Review interpretation").click();
  await page.getByText("Resolve with catalog").click();
  await pressEnter(button(page, "Find foods"));
  await expect(button(page, "Select Onion fresh")).toBeVisible();
  await expectNoSideways(page);
  await button(page, "Create draft food").click();
  await expect(button(page, "Save draft food")).toBeVisible();
  await expectNoSideways(page);
  await pressEnter(button(page, "Select Onion fresh"));
  // As before, applying the reading keeps the chosen food.
  await button(page, "Apply interpretation").click();
  await expect(button(page, "Apply interpretation")).toHaveCount(0);
});
