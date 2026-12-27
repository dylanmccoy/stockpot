import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, type Locator, type Page } from "@playwright/test";
import { apiUrl } from "./api-url";
import { button, butter, call, count, dish, seed } from "./dinners";
import { tick } from "./shopping";

// Every address of the app, for the journeys that open them all.

export const heading = (page: Page, name: string | RegExp) =>
  page.getByRole("heading", { name, exact: true });
/** The one line of the shopping list, and what its button opens. */
export const BOUGHT = "90 g butter";
export const line = (page: Page) => tick(page, BOUGHT);

/** A shopping list with one thing, and one record behind every other address. */
export async function household(page: Page) {
  await count(page, "food:butter", "10");
  const soup = await seed(page, {
    title: "Soup",
    ingredients: [butter("50")],
    steps: [{ text: "Melt the butter." }],
  });
  await call(page, "POST", "/shopping-list/recipes", {
    recipes: [{ recipe_id: soup.id, scale: "2" }],
  });
  const dishes = [
    {
      id: "a",
      ...dish(soup, "3"),
      included: true,
      selections: {},
      component_choices: [],
    },
  ];
  const body = { multiplier: "1", dishes };
  const meal = await call<{
    id: string;
    version: number;
    dishes: Array<{ id: string }>;
  }>(page, "POST", "/meals", {
    name: "Sunday",
    multiplier: "1",
    dishes: [dish(soup, "3")],
  });
  const cook = async (of: object = {}) => {
    const { preview_digest } = await call<{ preview_digest: string }>(
      page,
      "POST",
      "/meals/preview",
      body,
    );
    return call<{ id: string; version: number }>(
      page,
      "POST",
      "/cook-sessions",
      { ...body, preview_digest, ...of },
    );
  };
  return { soup, meal, cook };
}
/** A page and a picture that wait for their review. Each needs its bytes sent as they are. */
export async function sources(page: Page) {
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const send = async (path: string, type: string, data: string | Buffer) => {
    const reply = await page.request.post(apiUrl + "/api" + path, {
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": type,
        "X-Operation-Key": randomUUID(),
      },
      data,
    });
    expect(reply.ok(), await reply.text()).toBe(true);
    return (await reply.json()) as { id: string };
  };
  return {
    source: await send(
      "/imports",
      "text/html",
      "<h1>Stew</h1><h2>Ingredients</h2><ul><li>Salt</li></ul><h2>Directions</h2><ol><li>Simmer</li></ol>",
    ),
    card: await send(
      "/image-sources",
      "image/jpeg",
      readFileSync("platform-e2e/images/rotated-photo.jpg"),
    ),
  };
}

export const GROUPS = [
  "recipes",
  "one recipe",
  "imports and images",
  "meals and shopping",
  "stock and cooking",
  "the rest",
] as const;
export type Address = [address: string, shown: (on: Page) => Locator];
/**
 * Every address with a page, and what shows that the page is in. `first` runs before a cook of the
 * soup starts, because there can be only one at a time.
 */
export async function addresses(
  page: Page,
  first?: (made: Awaited<ReturnType<typeof household>>) => Promise<unknown>,
) {
  const made = await household(page);
  await first?.(made);
  const { soup, meal, cook } = made;
  const session = await cook();
  const { source, card } = await sources(page);
  const { id: draft } = await call<{ id: string }>(
    page,
    "POST",
    `/recipes/${soup.id}/engineering-conversions`,
    { base_revision: soup.revision_id, document: soup.document },
  );
  const recipe = "/recipes/" + soup.id;
  const groups: Record<(typeof GROUPS)[number], Address[]> = {
    recipes: [
      ["/recipes", (on) => button(on, "Soup")],
      ["/recipes/new", (on) => heading(on, "New recipe")],
      ["/recipes/import-text", (on) => on.getByLabel("Recipe YAML document")],
    ],
    "one recipe": [
      [recipe, (on) => button(on, "More actions")],
      [recipe + "/edit", (on) => heading(on, "Edit recipe")],
      [recipe + "/history", (on) => heading(on, "Versions")],
      [recipe + "/cooks", (on) => heading(on, "Past cooks")],
      [recipe + "/convert", (on) => heading(on, "Convert Soup")],
      [recipe + "/diagram/" + draft, (on) => button(on, "Accept")],
      [
        recipe + "/edit-text?format=json",
        (on) => on.getByLabel("Recipe JSON document"),
      ],
      [recipe + "/export?format=yaml", (on) => on.getByText("title: Soup")],
    ],
    "imports and images": [
      ["/imports", (on) => on.getByLabel("Public recipe URL")],
      ["/imports/" + source.id, (on) => button(on, "Edit Salt")],
      ["/images", (on) => heading(on, "Saved images")],
      ["/images/" + card.id, (on) => on.getByLabel("The text of the image")],
    ],
    "meals and shopping": [
      ["/meals", (on) => heading(on, "This week")],
      ["/meals/saved", (on) => button(on, "New meal")],
      ["/meals/new", (on) => on.getByLabel("Add a dish")],
      ["/meals/" + meal.id, (on) => on.getByLabel("Meal name")],
      ["/meals/" + meal.id + "/cooks", (on) => heading(on, "Past cooks")],
      ["/shopping", (on) => line(on)],
    ],
    "stock and cooking": [
      ["/stock", (on) => heading(on, "Stock")],
      ["/cooking", (on) => button(on, /^Resume Soup/)],
      ["/cooking/" + session.id, (on) => heading(on, "Cooking Soup")],
      [
        "/cooking/" + session.id + "/finish",
        (on) => heading(on, "How was the soup?"),
      ],
    ],
    "the rest": [
      ["/foods", (on) => heading(on, "Foods")],
      ["/foods/food:onion", (on) => heading(on, "Onion (fresh)")],
      ["/settings", (on) => heading(on, "Settings")],
      ["/preferences", (on) => heading(on, "What the app learned")],
      ["/evaluations", (on) => heading(on, "Evaluation runs")],
      ["/evaluations/compare", (on) => heading(on, "Compare two models")],
      ["/evaluations/export", (on) => heading(on, "Export cases")],
      ["/evaluations/import", (on) => heading(on, "Import cases")],
      ["/evaluations/training", (on) => heading(on, "Training examples")],
      ["/evaluations/challenges", (on) => heading(on, "Challenge cases")],
    ],
  };
  const linked = [recipe, "/meals/" + meal.id];
  return { groups, linked };
}
