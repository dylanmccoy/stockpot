import { expect, type Locator, type Page } from "@playwright/test";

/** What a test says of a recipe on the page. */
export type Shown = {
  title: string;
  missing?: string[];
  unsure?: number;
  of?: number;
  minutes?: number | null;
  cooked?: number;
};

/** The recipes as `GET /recipe-summaries` lists them. */
const summaries = (recipes: Shown[]) =>
  recipes.map(
    (
      { title, missing = [], unsure = 0, of = 12, minutes = 25, cooked = 3 },
      i,
    ) => ({
      card: {
        id: "made-up-" + i,
        revision_id: "r" + i,
        title,
        servings: 4,
        total_minutes: minutes,
        picture: {
          kind: null,
          version: 0,
          updated_at: null,
          photo: null,
          drawing: null,
        },
        drawing: {
          dish_type: i % 2 ? "soup" : "salad",
          color: "red",
          ingredients: ["tomato"],
        },
        cooked_count: cooked,
        last_cooked_at: null,
        last_rating: 5,
        clean_plates_count: 3,
      },
      stock: {
        status: missing.length ? "missing" : unsure ? "unsure" : "ready",
        food_count: of,
        missing_count: missing.length,
        unsure_count: unsure,
        missing: missing.map((name) => ({ food_id: name, name, lines: [] })),
        unsure: [],
      },
    }),
  );

/**
 * Lists recipes that the household does not have, so each has just the foods the test wants. Both
 * reads answer `after`. What each recipe lacks waits for `checked` too.
 */
export async function lists(
  page: Page,
  recipes: Shown[],
  after?: Promise<void>,
  checked?: Promise<void>,
) {
  await page.route("**/api/recipe-cards", async (route) => {
    await after;
    return route.fulfill({
      json: { recipes: summaries(recipes).map(({ card }) => card) },
    });
  });
  await page.route("**/api/recipe-summaries", async (route) => {
    await after;
    await checked;
    return route.fulfill({
      json: {
        recipes: summaries(recipes).map(({ card, stock }) => ({
          ...card,
          ...stock,
        })),
      },
    });
  });
}

/** Scrolls down as a reader does, until `card` is on the page. Cards far from the screen are not. */
export async function scrollTo(page: Page, card: Locator) {
  await expect(async () => {
    if (!(await card.count()))
      await page.evaluate(() => window.scrollBy(0, window.innerHeight));
    await expect(card).toHaveCount(1, { timeout: 50 });
  }).toPass({ intervals: [0] });
}

const FOODS = [
  "Lemons",
  "Parmesan",
  "Basil",
  "Extra virgin olive oil",
  "Monterey Jack",
  "Garlic",
];
/** Each kind of line, with a long title next to a short one. */
export const EVERY_LINE: Shown[] = [
  { title: "A none" },
  { title: "B one", missing: ["Lemons"] },
  {
    title: "C eleven, and a title that takes more than one line on a phone",
    missing: Array.from({ length: 11 }, (_, i) => "Food " + i),
  },
  {
    title: "D long name",
    missing: ["Black mustard seeds from the shop around the corner"],
  },
  { title: "E six", missing: FOODS },
  { title: "F three", missing: FOODS.slice(0, 3), minutes: null },
  { title: "G unsure", unsure: 12 },
  { title: "H one unsure", unsure: 1 },
  { title: "I nobody knows", unsure: 0, of: 0 },
  { title: "J many unsure", unsure: 28 },
];
