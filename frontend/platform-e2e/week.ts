import type { Page } from "@playwright/test";
import { call, seed } from "./dinners";
import { counted, dayFromNow } from "./pantry";

/** Gram foods, so that a count covers a line without a conversion. */
export type Need = [food: string, name: string, grams: string];
export const RICE: Need = ["food:rice", "rice", "300"];
export const FLOUR: Need = [
  "food:all-purpose-flour",
  "all-purpose flour",
  "200",
];
export const BUTTER: Need = ["food:butter", "butter", "50"];

/** A recipe that needs these foods. Without a time it has no “Start by”. */
export async function supper(
  page: Page,
  title: string,
  {
    minutes,
    servings,
    needs = [],
    lines = [],
  }: {
    minutes?: number;
    servings?: number;
    needs?: Need[];
    /** Lines as they are written, for the server to read. */
    lines?: string[];
  } = {},
) {
  const { id, revision_id } = await seed(page, {
    title,
    ...(minutes && { total_minutes: minutes }),
    ...(servings && { servings }),
    ingredients: [
      ...needs.map(([food_id, food, value], i) => ({
        id: "temp:" + i,
        text: `${value} g ${food}`,
        interpretation: {
          requirements: [
            { choices: [{ food, food_id, amount: { value, unit: "g" } }] },
          ],
        },
      })),
      ...lines.map((text) => ({ text })),
    ],
    steps: [{ text: "Cook it." }],
  });
  return { id, revision_id, title };
}

export type Planned = {
  id: string;
  version: number;
  planned_on: string;
  slot: string;
  kind: string;
  title: string;
  status: string;
  scale: string | null;
  portions: number | null;
  recipe_id: string | null;
  meal_id: string | null;
  position: number;
  cook_session_id: string | null;
};

/** Plans something as someone else would. `days` counts from today. */
export const plan = (
  page: Page,
  days: number,
  body: { recipe_id?: string; meal_id?: string; [field: string]: unknown },
) =>
  call<Planned>(page, "POST", "/planned-meals", {
    ...{ kind: "cook", slot: "dinner", planned_on: dayFromNow(days) },
    ...body,
  });

/** The plans of the next two weeks, as the server has them. */
export const planned = async (page: Page) =>
  (
    await call<{ planned_meals: Planned[] }>(
      page,
      "GET",
      `/planned-meals?start_on=${dayFromNow(0)}&end_on=${dayFromNow(13)}`,
    )
  ).planned_meals;

/** A kitchen with ideas for tonight and a few days that are planned. */
export async function kitchen(page: Page) {
  await counted(page, RICE[0], "1000");
  await counted(page, BUTTER[0], "20");
  const recipes = {
    soup: await supper(page, "Tomato soup", {
      ...{ minutes: 25, servings: 4 },
      needs: [["food:tomato", "tomato", "800"]],
    }),
    curry: await supper(page, "Green curry", {
      ...{ minutes: 45, servings: 4, needs: [RICE] },
    }),
    pancakes: await supper(page, "Lemon pancakes", {
      ...{ minutes: 15, needs: [FLOUR, BUTTER] },
    }),
    fried: await supper(page, "Egg fried rice", {
      ...{ minutes: 20, servings: 2, needs: [RICE] },
    }),
    beans: await supper(page, "Slow beans", {
      lines: ["2 cans white beans", "1 lb chicken breast, then 2 cups broth"],
    }),
    salad: await supper(page, "Potato salad", {
      ...{ minutes: 30, needs: [["food:potato", "potato", "500"]] },
    }),
    roast: await supper(page, "Roast chicken with lemon and herbs", {
      ...{ minutes: 90, servings: 4, needs: [BUTTER] },
    }),
  };
  const meal = await call<{ id: string }>(page, "POST", "/meals", {
    name: "Sunday lunch",
    multiplier: "1",
    dishes: [recipes.roast, recipes.salad].map(({ id, revision_id }) => ({
      ...{ recipe_id: id, revision_id, factor: "1" },
    })),
  });
  return { ...recipes, meal };
}
