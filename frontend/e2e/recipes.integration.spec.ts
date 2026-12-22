import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

/**
 * Recipes against the **real backend** (frontend ticket 15 / plan Phase 3 gate).
 *
 * `playwright.integration.config.ts` boots an isolated FastAPI backend (`uv run
 * uvicorn`, own port, throwaway DB) beside a throwaway Vite dev server; every
 * request below travels the real dev proxy. This is the end-to-end counterpart
 * of the RecipeList / RecipeForm / RecipeDetail suites, which run the same
 * screens against MSW.
 *
 * Covered:
 *  - RecipeList renders the real `GET /api/recipes`, newest first
 *  - RecipeForm create: a mixed pasted-string + structured-object ingredient
 *    body round-trips — the pasted row keeps `raw_text` and is re-parsed
 *    server-side, the object row is stored structured, units are lower-cased
 *    and NOT singularized
 *  - RecipeForm edit / PUT full-replace: a removed row is gone after the real
 *    PUT + refetch, and the server-side ingredient-id churn doesn't break the
 *    table
 *  - a `loc`-mapped `422` lands on the ingredient row that produced it — the
 *    real backend union-tags the path
 *    (`["body","ingredients",N,"RecipeIngredientIn","item"]` + a `…,N,"str"`
 *    sibling); `lib/apiError.ts` `normalizeLoc` collapses it
 *  - RecipeDetail body: ingredients + steps render and the multiplier rescales
 *    a displayed quantity
 */

const PASSWORD = "correct-horse-battery";
/** localStorage key owned by `src/api/client.ts` (`TOKEN_KEY`). */
const TOKEN_KEY = "recipe.token";

const freshUsername = () =>
  `e2e_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

/** Register a fresh user through the real API and seed its bearer token into
 *  localStorage before the first navigation, so every spec starts signed in
 *  without driving the login form (that path is ticket 14's). */
async function signIn(page: Page, request: APIRequestContext): Promise<void> {
  const username = freshUsername();
  const res = await request.post("/api/auth/register", {
    data: { username, password: PASSWORD, code: E2E_REGISTRATION_CODE },
  });
  expect(res.status(), await res.text()).toBe(201);
  const { token } = (await res.json()) as { token: string };
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, value),
    [TOKEN_KEY, token] as const,
  );
}

/** POST a recipe straight through the API — fixture setup for the read/edit
 *  specs. Returns the created `id`. */
async function createRecipe(
  request: APIRequestContext,
  page: Page,
  body: Record<string, unknown>,
): Promise<number> {
  const token = await page.evaluate(
    (key) => window.localStorage.getItem(key),
    TOKEN_KEY,
  );
  const res = await request.post("/api/recipes", {
    headers: { authorization: `Bearer ${token}` },
    data: body,
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { id: number }).id;
}

const row = (page: Page, n: number) => ({
  quantity: page.getByLabel(`Quantity for ingredient ${n}`),
  unit: page.getByLabel(`Unit for ingredient ${n}`),
  item: page.getByLabel(`Item for ingredient ${n}`),
  note: page.getByLabel(`Note for ingredient ${n}`),
});

/** The RecipeDetail ingredients list, scoped away from the availability table
 *  below it (which repeats ingredient names and amounts in its own cells). */
const ingredientsList = (page: Page) =>
  page.getByRole("region", { name: "Ingredients" });
const stepsList = (page: Page) => page.getByRole("region", { name: "Steps" });

test.describe("recipes · real backend", () => {
  test("RecipeList renders the real recipe index, newest first", async ({
    page,
    request,
  }) => {
    await signIn(page, request);
    await page.goto("/");
    // Unique titles — the integration DB is shared across the parallel specs, so
    // assert the relative order of *these two* rows, not an absolute position.
    const tag = Math.random().toString(36).slice(2, 8);
    const older = `Older Bake ${tag}`;
    const newer = `Newer Roast ${tag}`;
    await createRecipe(request, page, { title: older });
    await createRecipe(request, page, { title: newer });
    await page.reload();

    const titles = page.getByRole("heading", { level: 2 });
    await expect(titles.filter({ hasText: older })).toBeVisible();
    await expect(titles.filter({ hasText: newer })).toBeVisible();
    // newest first: the "Newer Roast" row sits above its "Older Bake" sibling
    const names = await titles.allInnerTexts();
    expect(names.indexOf(newer)).toBeLessThan(names.indexOf(older));
    expect(names.indexOf(newer)).toBeGreaterThanOrEqual(0);
  });

  test("create round-trips a mixed pasted + structured ingredient body", async ({
    page,
    request,
  }) => {
    await signIn(page, request);
    await page.goto("/recipes/new");

    await page.getByLabel(/^Title/).fill("Sheet Pan Chicken");

    // row 1 — a hand-entered structured row; "Tbsp." must persist as "tbsp"
    await row(page, 1).quantity.fill("1.5");
    await row(page, 1).unit.fill("Tbsp.");
    await row(page, 1).item.fill("olive oil");

    // rows 2-3 — pasted, left untouched, so they cross as bare strings
    await page.getByRole("button", { name: "Paste ingredients" }).click();
    const dialog = page.getByRole("dialog", { name: "Paste ingredients" });
    await dialog
      .getByLabel("Ingredient lines")
      .fill("2 cups flour\nsalt to taste");
    await dialog.getByRole("button", { name: /^Add \d+ rows?$/ }).click();

    await page.getByRole("button", { name: "Save recipe" }).click();

    // landed on the new recipe's detail page
    await expect(
      page.getByRole("heading", { name: "Sheet Pan Chicken", level: 1 }),
    ).toBeVisible();
    const shown = ingredientsList(page);
    await expect(shown.getByText("olive oil")).toBeVisible();
    await expect(shown.getByText("flour")).toBeVisible();
    await expect(shown.getByText("salt", { exact: true })).toBeVisible();

    // the API row is what really matters — assert the persisted shape
    const id = Number(page.url().split("/recipes/")[1]);
    const token = await page.evaluate(
      (key) => window.localStorage.getItem(key),
      TOKEN_KEY,
    );
    const fetched = await request.get(`/api/recipes/${id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const recipe = (await fetched.json()) as {
      ingredients: Array<{
        item: string;
        unit: string | null;
        quantity: number | null;
        raw_text: string | null;
      }>;
    };
    expect(recipe.ingredients).toEqual([
      // structured row: unit lower-cased, trailing "." stripped, NOT singular
      {
        item: "olive oil",
        unit: "tbsp",
        quantity: 1.5,
        raw_text: null,
        id: expect.any(Number),
        position: 0,
        note: null,
        normalized_name: "olive oil",
        optional: false,
        default_included: true,
        default_alternative: null,
        alternatives: [],
        scaling: null,
      },
      // pasted row: server kept the raw line and re-parsed it ("cups" stays)
      {
        item: "flour",
        unit: "cups",
        quantity: 2,
        raw_text: "2 cups flour",
        id: expect.any(Number),
        position: 1,
        note: null,
        normalized_name: "flour",
        optional: false,
        default_included: true,
        default_alternative: null,
        alternatives: [],
        scaling: null,
      },
      {
        item: "salt",
        unit: null,
        quantity: null,
        raw_text: "salt to taste",
        id: expect.any(Number),
        position: 2,
        note: expect.anything(),
        normalized_name: "salt",
        optional: false,
        default_included: true,
        default_alternative: null,
        alternatives: [],
        scaling: null,
      },
    ]);
  });

  test("PUT full-replace removes a row while retaining surviving identities", async ({
    page,
    request,
  }) => {
    await signIn(page, request);
    await page.goto("/");
    const id = await createRecipe(request, page, {
      title: "Three Ingredients",
      ingredients: [
        { item: "flour", quantity: 200, unit: "g" },
        { item: "butter", quantity: 100, unit: "g" },
        { item: "sugar", quantity: 50, unit: "g" },
      ],
    });

    await page.goto(`/recipes/${id}/edit`);
    await expect(row(page, 1).item).toHaveValue("flour");

    // remove the middle row, then save the full replace
    await page.getByRole("button", { name: "Remove ingredient 2" }).click();
    await page.getByRole("button", { name: "Save changes" }).click();

    // back on detail — butter is gone, the other two remain
    await expect(
      page.getByRole("heading", { name: "Three Ingredients", level: 1 }),
    ).toBeVisible();
    const shown = ingredientsList(page);
    await expect(shown.getByText("flour")).toBeVisible();
    await expect(shown.getByText("sugar")).toBeVisible();
    await expect(shown.getByText("butter")).toHaveCount(0);

    // Re-open the editor from the response: retained rows keep their IDs.
    await page.goto(`/recipes/${id}/edit`);
    await expect(row(page, 1).item).toHaveValue("flour");
    await expect(row(page, 2).item).toHaveValue("sugar");
    await expect(row(page, 3).item).toHaveCount(0);
  });

  test("structured actions survive editing and keep plain instructions and ingredient links", async ({
    page,
    request,
  }) => {
    await signIn(page, request);
    await page.goto("/");
    const id = await createRecipe(request, page, {
      title: "Structured bread",
      ingredients: ["2 cups flour", "1 cup water"],
      steps: ["Heat the oven to 180 C.", "Mix until smooth.", "Serve warm."],
    });
    const token = await page.evaluate(
      (key) => localStorage.getItem(key),
      TOKEN_KEY,
    );
    const read = async () => {
      const response = await request.get("/api/recipes/" + id, {
        headers: { authorization: "Bearer " + token },
      });
      expect(response.status()).toBe(200);
      return response.json();
    };
    const original = await read();
    await page.goto("/recipes/" + id + "/edit");
    await page.getByRole("button", { name: "Structure step 1" }).click();
    await page.getByLabel("Action label for step 1").fill("Preheat");
    await page.getByLabel("Equipment for step 1").fill("oven, convection");
    await page.getByLabel("Temperature for step 1").fill("180 C");
    await page.getByLabel("Active minutes for step 1").fill("0");
    await page.getByRole("button", { name: "Structure step 2" }).click();
    await page.getByLabel("Action label for step 2").fill("Mix");
    await page.getByLabel("Use flour (ingredient 1) for step 2").check();
    await page.getByLabel("Use water (ingredient 2) for step 2").check();
    await page.getByLabel("Active minutes for step 2").fill("5");
    await page.getByLabel("Passive minutes for step 2").fill("10");
    await page.getByRole("button", { name: "Move ingredient 2 up" }).click();
    await expect(
      page.getByLabel("Use flour (ingredient 2) for step 2"),
    ).toBeChecked();
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(
      page.getByRole("heading", { name: "Structured bread" }),
    ).toBeVisible();
    const saved = await read();
    expect(saved.step_ids).toEqual(original.step_ids);
    expect(saved.steps).toEqual([
      "Heat the oven to 180 C.",
      "Mix until smooth.",
      "Serve warm.",
    ]);
    expect(saved.step_actions[0]).toMatchObject({
      label: "Preheat",
      ingredient_ids: [],
      equipment: ["oven, convection"],
      temperature: "180 C",
      active_minutes: 0,
      passive_minutes: null,
    });
    expect(saved.step_actions[1]).toMatchObject({
      label: "Mix",
      ingredient_ids: original.ingredients.map((row: { id: number }) => row.id),
      active_minutes: 5,
      passive_minutes: 10,
    });
    expect(saved.step_actions[2]).toBeNull();
    await page.goto("/recipes/" + id + "/edit");
    await expect(page.getByLabel("Action label for step 1")).toHaveValue(
      "Preheat",
    );
    await expect(page.getByLabel("Passive minutes for step 1")).toHaveValue("");
    await expect(
      page.getByLabel("Use flour (ingredient 2) for step 2"),
    ).toBeChecked();
    await page.getByLabel(/^Title/).fill("Structured bread updated");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(
      page.getByRole("heading", {
        name: "Structured bread updated",
        exact: true,
      }),
    ).toBeVisible();
    const resaved = await read();
    expect(resaved.steps[1]).toBe("Mix until smooth.");
    expect(resaved.step_actions[0].equipment).toEqual(["oven, convection"]);
  });

  test("real editor keeps duplicate ingredient and step identities across reorder, edit, insert, and repeat save", async ({
    page,
    request,
  }) => {
    await signIn(page, request);
    await page.goto("/");
    const recipeId = await createRecipe(request, page, {
      title: "Identity Chili " + Math.random().toString(36).slice(2, 8),
      ingredients: [
        { item: "pepper", quantity: 1 },
        { item: "pepper", quantity: 2 },
      ],
      steps: ["Slice pepper", "Cook pepper"],
    });
    const token = await page.evaluate(
      (key) => window.localStorage.getItem(key),
      TOKEN_KEY,
    );
    const read = async () => {
      const response = await request.get("/api/recipes/" + recipeId, {
        headers: { authorization: "Bearer " + token },
      });
      expect(response.status()).toBe(200);
      return response.json() as Promise<{
        ingredients: Array<{
          id: number;
          item: string;
          quantity: number | null;
        }>;
        steps: string[];
        step_ids: number[];
      }>;
    };
    const original = await read();
    const [first, second] = original.ingredients;
    const [sliceStep, cookStep] = original.step_ids;

    await page.goto("/recipes/" + recipeId + "/edit");
    await expect(row(page, 1).item).toHaveValue("pepper");
    await page.getByRole("button", { name: "Move ingredient 2 up" }).click();
    await row(page, 1).quantity.fill("5");
    await page.getByRole("button", { name: "Add ingredient" }).click();
    await row(page, 3).item.fill("pepper");
    await row(page, 3).quantity.fill("3");

    await page.getByRole("button", { name: "Move step 2 up" }).click();
    await page
      .getByRole("textbox", { name: "Step 1" })
      .fill("Cook pepper gently");
    await page.getByRole("button", { name: "Add step" }).click();
    await page.getByRole("textbox", { name: "Step 3" }).fill("Serve");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: /Identity Chili/ }),
    ).toBeVisible();

    const firstSave = await read();
    expect(firstSave.ingredients.map((ingredient) => ingredient.id)).toEqual([
      second.id,
      first.id,
      expect.any(Number),
    ]);
    expect(firstSave.ingredients[0].quantity).toBe(5);
    expect(firstSave.ingredients[2].id).not.toBe(first.id);
    expect(firstSave.ingredients[2].id).not.toBe(second.id);
    expect(firstSave.steps).toEqual([
      "Cook pepper gently",
      "Slice pepper",
      "Serve",
    ]);
    expect(firstSave.step_ids.slice(0, 2)).toEqual([cookStep, sliceStep]);
    const insertedStepId = firstSave.step_ids[2];
    expect(insertedStepId).not.toBe(sliceStep);
    expect(insertedStepId).not.toBe(cookStep);

    await page.goto("/recipes/" + recipeId + "/edit");
    await expect(row(page, 1).quantity).toHaveValue("5");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: /Identity Chili/ }),
    ).toBeVisible();
    const secondSave = await read();
    expect(secondSave.ingredients.map((ingredient) => ingredient.id)).toEqual(
      firstSave.ingredients.map((ingredient) => ingredient.id),
    );
    expect(secondSave.step_ids).toEqual(firstSave.step_ids);

    await page.goto("/recipes/" + recipeId + "/edit");
    await page.getByRole("button", { name: "Remove ingredient 2" }).click();
    await page.getByRole("button", { name: "Remove step 2" }).click();
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: /Identity Chili/ }),
    ).toBeVisible();
    const finalSave = await read();
    expect(finalSave.ingredients.map((ingredient) => ingredient.id)).toEqual([
      second.id,
      firstSave.ingredients[2].id,
    ]);
    expect(finalSave.steps).toEqual(["Cook pepper gently", "Serve"]);
    expect(finalSave.step_ids).toEqual([cookStep, insertedStepId]);
  });

  test("a loc-mapped 422 lands on the offending ingredient row", async ({
    page,
    request,
  }) => {
    await signIn(page, request);
    await page.goto("/recipes/new");

    await page.getByLabel(/^Title/).fill("Bad Row");
    await row(page, 1).item.fill("good");
    await page.getByRole("button", { name: "Add ingredient" }).click();
    // 201 chars — past the object element's Pydantic max_length (not truncated),
    // and past the form's own client guard (which only checks for a non-empty
    // item). The backend answers with a union-tagged `loc`.
    await row(page, 2).item.fill("x".repeat(201));
    await page.getByRole("button", { name: "Save recipe" }).click();

    // the row-2 item cell carries the error; row 1 is clean; no navigation
    await expect(row(page, 2).item).toHaveAttribute("aria-invalid", "true");
    await expect(row(page, 1).item).not.toHaveAttribute("aria-invalid", "true");
    await expect(
      page.getByText("String should have at most 200 characters"),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/recipes\/new$/);
    // the "Input should be a valid string" losing-branch sibling stays hidden
    await expect(page.getByText("Input should be a valid string")).toHaveCount(
      0,
    );
  });

  test("RecipeDetail body renders and the multiplier rescales quantities", async ({
    page,
    request,
  }) => {
    await signIn(page, request);
    await page.goto("/");
    const id = await createRecipe(request, page, {
      title: "Scalable Loaf",
      steps: ["Mix", "Bake"],
      ingredients: [{ item: "flour", quantity: 200, unit: "g" }],
    });

    await page.goto(`/recipes/${id}`);
    await expect(
      page.getByRole("heading", { name: "Scalable Loaf", level: 1 }),
    ).toBeVisible();
    const shown = ingredientsList(page);
    await expect(shown.getByText("200 g")).toBeVisible();
    await expect(
      stepsList(page).getByRole("listitem").filter({ hasText: "Mix" }),
    ).toBeVisible();

    // multiplier preset ×2 → the ingredient line rescales to 400 g
    await page
      .getByRole("group", { name: "Multiplier" })
      .getByRole("button", { name: "2", exact: true })
      .click();
    await expect(shown.getByText("400 g")).toBeVisible();
    await expect(shown.getByText("200 g")).toHaveCount(0);
  });
});

test.describe("meals · real backend", () => {
  test("named plans persist across household members while one-off edits stay local", async ({
    page,
    request,
    browser,
  }) => {
    await signIn(page, request);
    await page.goto("/");
    const tag = Math.random().toString(36).slice(2, 8);
    const mealName = `Steak dinner ${tag}`;
    const steakId = await createRecipe(request, page, {
      title: `Steaks ${tag}`,
      servings: 4,
      ingredients: [{ quantity: 4, unit: null, item: "steaks" }],
      steps: [],
    });
    const potatoId = await createRecipe(request, page, {
      title: `Potatoes ${tag}`,
      servings: 4,
      ingredients: [{ quantity: 100, unit: "g", item: "potatoes" }],
      steps: [],
    });
    const asparagusId = await createRecipe(request, page, {
      title: `Asparagus ${tag}`,
      servings: 4,
      steps: [],
    });
    const token = await page.evaluate(
      (key) => window.localStorage.getItem(key),
      TOKEN_KEY,
    );

    await page.goto("/meals");
    await page.getByRole("button", { name: "Start one-off meal" }).click();
    await page.getByLabel("Dish 1").selectOption(String(steakId));
    await page.getByRole("button", { name: "Add dish" }).click();
    await page.getByLabel("Dish 2").selectOption(String(potatoId));
    await page.getByRole("button", { name: "Add dish" }).click();
    await page.getByLabel("Dish 3").selectOption(String(asparagusId));
    await page.getByLabel("Meal name").fill(mealName);
    await page.getByLabel("Portions").nth(1).fill("6");
    await page.getByRole("button", { name: "Save as new named meal" }).click();
    await expect(page.getByText("Meal saved.")).toBeVisible();

    const before = await request.get("/api/meals", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(before.status()).toBe(200);
    const saved = (await before.json()) as Array<{
      id: number;
      name: string;
      dishes: Array<{ recipe_id: number; portions: number; included: boolean }>;
    }>;
    const original = saved.find((meal) => meal.name === mealName);
    expect(original).toBeDefined();
    expect(original!.dishes.map((dish) => dish.included)).toEqual([
      true,
      true,
      true,
    ]);

    // A second browser context signs in as a different household member.
    const otherDevice = await browser.newPage();
    try {
      await signIn(otherDevice, request);
      await otherDevice.goto("/meals");
      await otherDevice.getByRole("button", { name: mealName }).click();
      await otherDevice.getByLabel("Portions").nth(0).fill("4");
      await otherDevice.getByLabel("Portions").nth(1).fill("6");
      await otherDevice
        .getByRole("checkbox", { name: "Include this run" })
        .nth(2)
        .uncheck();

      await otherDevice
        .getByRole("link", { name: "Open traditional recipe at this scale" })
        .nth(0)
        .click();
      await expect(
        otherDevice.getByRole("heading", { name: `Steaks ${tag}`, level: 1 }),
      ).toBeVisible();
      await expect(
        otherDevice.getByRole("region", { name: "Ingredients" }),
      ).toContainText(/4\s*steaks/);
      await otherDevice.goBack();
      await expect(otherDevice.getByLabel("Portions").nth(0)).toHaveValue("4");

      await otherDevice
        .getByRole("link", { name: "Open traditional recipe at this scale" })
        .nth(1)
        .click();
      await expect(
        otherDevice.getByRole("heading", { name: `Potatoes ${tag}`, level: 1 }),
      ).toBeVisible();
      await expect(
        otherDevice.getByRole("region", { name: "Ingredients" }),
      ).toContainText(/150\s*g/);
      await otherDevice.goBack();
      await expect(otherDevice.getByLabel("Portions").nth(1)).toHaveValue("6");

      await otherDevice.getByLabel("Whole-meal multiplier").fill("2");
      await expect(
        otherDevice.getByText("Effective portions: 12"),
      ).toBeVisible();
      await expect(
        otherDevice.getByText(`Omitted: Asparagus ${tag}`),
      ).toBeVisible();

      await otherDevice
        .getByRole("link", { name: "Open traditional recipe at this scale" })
        .nth(1)
        .click();
      await expect(
        otherDevice.getByRole("heading", { name: `Potatoes ${tag}`, level: 1 }),
      ).toBeVisible();
      const ingredientRows = otherDevice.getByRole("region", {
        name: "Ingredients",
      });
      await expect(ingredientRows.getByText("300 g")).toBeVisible();

      await otherDevice.goBack();
      await expect(otherDevice).toHaveURL(/\/meals$/);
      await expect(otherDevice.getByLabel("Portions").nth(0)).toHaveValue("4");
      await expect(otherDevice.getByLabel("Portions").nth(1)).toHaveValue("6");
      await expect(otherDevice.getByLabel("Whole-meal multiplier")).toHaveValue(
        "2",
      );
      await expect(
        otherDevice.getByRole("checkbox", { name: "Include this run" }).nth(2),
      ).not.toBeChecked();

      const after = await request.get(`/api/meals/${original!.id}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(after.status()).toBe(200);
      const unchanged = (await after.json()) as typeof original;
      expect(unchanged!.dishes.map((dish) => dish.included)).toEqual([
        true,
        true,
        true,
      ]);
      expect(unchanged!.dishes[1].portions).toBe(6);

      await otherDevice.reload();
      await expect(
        otherDevice.getByText("Effective portions: 12"),
      ).toBeVisible();
      await expect(
        otherDevice.getByRole("checkbox", { name: "Include this run" }).nth(2),
      ).not.toBeChecked();
      await otherDevice.getByRole("button", { name: mealName }).click();
      await expect(
        otherDevice.getByRole("checkbox", { name: "Include this run" }).nth(2),
      ).toBeChecked();
      await expect(otherDevice.getByLabel("Whole-meal multiplier")).toHaveValue(
        "1",
      );
      await expect(
        otherDevice.getByText("Included: Asparagus " + tag),
      ).toBeVisible();
    } finally {
      await otherDevice.close();
    }
  });
});

test("meal requirements combine scaled dishes and create a shortfall list", async ({
  page,
  request,
}) => {
  await signIn(page, request);
  await page.goto("/");
  const tag = Math.random().toString(36).slice(2, 8);
  const butter = `Butter ${tag}`;
  const steakId = await createRecipe(request, page, {
    title: `Steak ${tag}`,
    servings: 4,
    ingredients: [
      { item: "Steak", quantity: 4, unit: "unit" },
      { item: butter, quantity: 20, unit: "g" },
    ],
  });
  const potatoId = await createRecipe(request, page, {
    title: `Potatoes ${tag}`,
    servings: 4,
    ingredients: [
      { item: `Potatoes ${tag}`, quantity: 900, unit: "g" },
      { item: butter, quantity: 60, unit: "g" },
    ],
  });
  const asparagusId = await createRecipe(request, page, {
    title: `Asparagus ${tag}`,
    servings: 4,
    ingredients: [{ item: `Asparagus ${tag}`, quantity: 400, unit: "g" }],
  });
  const sauceId = await createRecipe(request, page, {
    title: `Peppercorn sauce ${tag}`,
    servings: 4,
    ingredients: [{ item: butter, quantity: 20, unit: "g" }],
  });
  const token = await page.evaluate(
    (key) => window.localStorage.getItem(key),
    TOKEN_KEY,
  );
  const headers = { authorization: `Bearer ${token}` };
  const added = await request.post("/api/inventory", {
    headers,
    data: { item: butter, quantity: 100, unit: "g" },
  });
  expect(added.status()).toBe(201);
  await page.goto("/meals");
  await page.getByRole("button", { name: "Start one-off meal" }).click();
  await page.getByLabel("Dish 1").selectOption(String(steakId));
  await page.getByRole("button", { name: "Add dish" }).click();
  await page.getByLabel("Dish 2").selectOption(String(potatoId));
  await page.getByLabel("Portions").nth(1).fill("6");
  await page.getByRole("button", { name: "Add dish" }).click();
  await page.getByLabel("Dish 3").selectOption(String(asparagusId));
  await page.getByRole("button", { name: "Add dish" }).click();
  await page.getByLabel("Dish 4").selectOption(String(sauceId));
  await page.getByLabel("Meal name").fill(`Dinner ${tag}`);
  await page.getByRole("button", { name: "Save as new named meal" }).click();
  await expect(page.getByText("Meal saved.")).toBeVisible();
  await page
    .getByRole("checkbox", { name: "Include this run" })
    .nth(2)
    .uncheck();
  await page.getByRole("button", { name: "Check availability" }).click();
  const requirements = page.getByRole("region", { name: "Meal requirements" });
  await expect(requirements.getByText(/Need 130 g/)).toBeVisible();
  await expect(requirements.getByText(/Short 30 g/)).toBeVisible();
  await expect(
    requirements.getByText(/Need 1.35e\+?3 g|Need 1350 g/),
  ).toBeVisible();
  await expect(requirements.getByText(`Asparagus ${tag}`)).toHaveCount(0);
  await page.getByRole("button", { name: "Create grocery list" }).click();
  await page.getByRole("link", { name: "Open created grocery list" }).click();
  await expect(page.getByText(butter)).toBeVisible();
  await expect(page.getByText("30 g")).toBeVisible();
  const stock = await request.get("/api/inventory", { headers });
  expect(
    (await stock.json()).find((row: { item: string }) => row.item === butter)
      .quantity_base,
  ).toBe(100);
});

test("pancake results connect branches and survive a rejected cyclic edit", async ({
  page,
  request,
}) => {
  await signIn(page, request);
  await page.goto("/recipes/new");
  await page.getByLabel(/^Title/).fill("Pancake dependencies");
  const steps = [
    ["Mix dry ingredients", "Dry"],
    ["Whisk wet ingredients", "Wet"],
    ["Fold together", "Batter"],
    ["Cook first batch", ""],
    ["Cook second batch", ""],
  ];
  for (const [index, [instruction, result]] of steps.entries()) {
    const n = index + 1;
    await page.getByRole("button", { name: "Add step" }).click();
    await page.getByLabel(`Step ${n}`, { exact: true }).fill(instruction);
    await page.getByLabel(`Structure step ${n}`).click();
    await page.getByLabel(`Action label for step ${n}`).fill(instruction);
    if (result) await page.getByLabel(`Result name for step ${n}`).fill(result);
  }
  await page.getByLabel("Use result Dry from step 1 in step 3").check();
  await page.getByLabel("Use result Wet from step 2 in step 3").check();
  await page.getByLabel("Use result Batter from step 3 in step 4").check();
  await page.getByLabel("Use result Batter from step 3 in step 5").check();
  await page.getByLabel("Step 4 must precede step 5").check();
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(
    page.getByRole("heading", { name: "Pancake dependencies" }),
  ).toBeVisible();
  const id = Number(new URL(page.url()).pathname.split("/").pop());
  const token = await page.evaluate(
    (key) => localStorage.getItem(key),
    TOKEN_KEY,
  );
  const headers = { authorization: `Bearer ${token}` };
  const saved = await (
    await request.get(`/api/recipes/${id}`, { headers })
  ).json();
  expect(saved.step_actions[2].input_step_ids).toEqual(
    saved.step_ids.slice(0, 2),
  );
  expect(saved.step_actions[4].input_step_ids).toEqual([saved.step_ids[2]]);
  const stepsWithCycle = saved.steps.map((text: string, i: number) => ({
    id: saved.step_ids[i],
    text,
    action: saved.step_actions[i],
  }));
  stepsWithCycle[0].action = {
    ...stepsWithCycle[0].action,
    input_step_ids: [saved.step_ids[2]],
  };
  const failed = await request.put(`/api/recipes/${id}`, {
    headers,
    data: {
      title: saved.title,
      identity_mode: "explicit",
      steps: stepsWithCycle,
    },
  });
  expect(failed.status()).toBe(422);
  expect(await failed.text()).toMatch(/cycle/i);
  await page.goto(`/recipes/${id}/edit`);
  // The editor prevents this cycle before a save is attempted. The API
  // rejection above independently verifies the server's cycle protection.
  await expect(
    page.getByLabel("Use result Batter from step 3 in step 1"),
  ).toBeDisabled();
  await page.reload();
  await expect(page.getByLabel("Result name for step 3")).toHaveValue("Batter");
  await expect(
    page.getByLabel("Use result Dry from step 1 in step 3"),
  ).toBeChecked();
  await expect(page.getByLabel("Step 4 must precede step 5")).toBeChecked();
  await page.getByLabel("Remove step 1").click();
  await expect(page.getByRole("dialog")).toContainText("Step 3");
  await page.getByRole("button", { name: "Cancel removal" }).click();
  await page.getByLabel("Remove step 1").click();
  await page
    .getByRole("button", { name: "Remove and mark for repair" })
    .click();
  await expect(
    page.getByRole("alert").filter({ hasText: /Repair needed.*Dry/i }),
  ).toBeVisible();
  await expect(
    page.getByLabel("Use result Wet from step 1 in step 2"),
  ).toBeChecked();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText(/links that need repair/i)).toBeVisible();
  await page.goto(`/recipes/${id}/edit`);
  await expect(
    page.getByRole("alert").filter({ hasText: /Repair needed.*Dry/i }),
  ).toBeVisible();
});

test("divided butter survives editor reload", async ({ page, request }) => {
  await signIn(page, request);
  await page.goto("/recipes/new");
  await page.getByLabel(/^Title/).fill("Divided butter");
  await page.getByLabel("Item for ingredient 1").fill("butter");
  await page.getByLabel("Quantity for ingredient 1").fill("100");
  await page.getByLabel("Unit for ingredient 1").fill("g");
  for (const n of [1, 2]) {
    await page.getByRole("button", { name: "Add step" }).click();
    await page.getByLabel(`Step ${n}`, { exact: true }).fill(`Use butter ${n}`);
    await page.getByLabel(`Structure step ${n}`).click();
    await page.getByLabel(`Action label for step ${n}`).fill("Use");
    await page.getByLabel(`Use butter (ingredient 1) for step ${n}`).check();
  }
  await page.getByLabel("Portion of butter for step 1").selectOption("amount");
  await page.getByLabel("Portion amount of butter for step 1").fill("70");
  await page.getByLabel("Portion unit of butter for step 1").fill("g");
  await page
    .getByLabel("Portion of butter for step 2")
    .selectOption("remainder");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(
    page.getByRole("heading", { name: "Divided butter" }),
  ).toBeVisible();
  await expect(page.getByText(/30 g remaining/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/30 g remaining/)).toBeVisible();
  const id = Number(new URL(page.url()).pathname.split("/").pop());
  await page.goto(`/recipes/${id}/edit`);
  await expect(page.getByLabel("Portion of butter for step 1")).toHaveValue(
    "amount",
  );
  await expect(
    page.getByLabel("Portion amount of butter for step 1"),
  ).toHaveValue("70");
  await expect(page.getByLabel("Portion of butter for step 2")).toHaveValue(
    "remainder",
  );
});

test("reserved cooking water is reused without additional grocery demand", async ({
  page,
  request,
}) => {
  await signIn(page, request);
  await page.goto("/recipes/new");
  await page.getByLabel(/^Title/).fill("Reserved pasta water");
  await page.getByLabel("Item for ingredient 1").fill("water");
  await page.getByLabel("Quantity for ingredient 1").fill("500");
  await page.getByLabel("Unit for ingredient 1").fill("ml");
  for (const n of [1, 2]) {
    await page.getByRole("button", { name: "Add step" }).click();
    await page
      .getByLabel(`Step ${n}`, { exact: true })
      .fill(n === 1 ? "Reserve cooking water" : "Emulsify with reserved water");
    await page.getByLabel(`Structure step ${n}`).click();
    await page
      .getByLabel(`Action label for step ${n}`)
      .fill(n === 1 ? "Reserve" : "Emulsify");
  }
  await page.getByLabel("Use water (ingredient 1) for step 1").check();
  await page.getByLabel("Result name for step 1").fill("Pasta water");
  await page.getByLabel("Result amount for step 1").fill("150");
  await page.getByLabel("Result unit for step 1").fill("ml");
  await page.getByLabel("Use result Pasta water from step 1 in step 2").check();
  await page
    .getByLabel("Portion of Pasta water for step 2")
    .selectOption("remainder");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(
    page.getByRole("heading", { name: "Reserved pasta water" }),
  ).toBeVisible();
  const id = Number(new URL(page.url()).pathname.split("/").pop());
  const token = await page.evaluate(
    (key) => localStorage.getItem(key),
    TOKEN_KEY,
  );
  const headers = { authorization: `Bearer ${token}` };
  const response = await request.get(`/api/recipes/${id}/availability`, {
    headers,
  });
  expect(response.ok()).toBeTruthy();
  const availability = await response.json();
  expect(availability.lines).toHaveLength(1);
  expect(availability.lines[0].need).toBe(500);
  await page.reload();
  await expect(page.getByText(/0 ml remaining/)).toBeVisible();
  await page.goto(`/recipes/${id}/edit`);
  await expect(page.getByLabel("Result amount for step 1")).toHaveValue("150");
  await expect(
    page.getByLabel("Portion of Pasta water for step 2"),
  ).toHaveValue("remainder");
});

test("stale editors can reload and correct a structured recipe after another client saves", async ({
  page,
  request,
}) => {
  await signIn(page, request);
  await page.goto("/");
  const id = await createRecipe(request, page, {
    title: "Concurrent dough",
    ingredients: [
      { item: "flour", quantity: 100, unit: "g" },
      { item: "flour", quantity: 200, unit: "g" },
    ],
    steps: [
      {
        text: "Mix the first flour.",
        action: { label: "Mix", ingredient_positions: [0] },
      },
    ],
  });
  const token = await page.evaluate(
    (key) => localStorage.getItem(key),
    TOKEN_KEY,
  );
  const headers = { authorization: `Bearer ${token}` };
  const original = await (
    await request.get(`/api/recipes/${id}`, { headers })
  ).json();
  await page.goto(`/recipes/${id}/edit`);
  await page.getByLabel(/^Title/).fill("Unsaved local title");
  const [first, second] = original.ingredients;
  const remote = await request.put(`/api/recipes/${id}`, {
    headers,
    data: {
      title: "Remote dough",
      identity_mode: "explicit",
      expected_updated_at: original.updated_at,
      ingredients: [
        {
          id: second.id,
          item: second.item,
          quantity: second.quantity,
          unit: second.unit,
        },
        {
          id: first.id,
          item: first.item,
          quantity: first.quantity,
          unit: first.unit,
        },
      ],
      steps: [
        {
          id: original.step_ids[0],
          text: original.steps[0],
          action: {
            label: "Mix",
            ingredient_ids: [first.id],
          },
        },
      ],
    },
  });
  expect(remote.status(), await remote.text()).toBe(200);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("alert")).toContainText(
    /changed in another session/i,
  );
  await expect(page.getByLabel(/^Title/)).toHaveValue("Unsaved local title");
  await page.getByRole("button", { name: "Reload latest recipe" }).click();
  await page.getByRole("button", { name: "Discard edits and reload" }).click();
  await expect(page.getByLabel(/^Title/)).toHaveValue("Remote dough");
  await expect(
    page.getByLabel("Use flour (ingredient 2) for step 1"),
  ).toBeChecked();
  await page.getByLabel(/^Title/).fill("Corrected dough");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(
    page.getByRole("heading", { name: "Corrected dough" }),
  ).toBeVisible();
  const final = await (
    await request.get(`/api/recipes/${id}`, { headers })
  ).json();
  expect(final.ingredients.map((row: { id: number }) => row.id)).toEqual([
    second.id,
    first.id,
  ]);
  expect(final.step_actions[0].ingredient_ids).toEqual([first.id]);
});

test("engineering table shows saved pancake branches without a cooking session", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 640, height: 800 });
  await signIn(page, request);
  await page.goto("/");
  const id = await createRecipe(request, page, {
    title: "Pancake engineering reference",
    ingredients: [
      { item: "Flour", quantity: 100, unit: "g" },
      { item: "Egg", quantity: 2, unit: "each" },
      { item: "Milk", quantity: 150, unit: "ml", note: "Warm" },
      {
        item: "Very finely ground whole wheat flour for the long row",
        quantity: 10,
        unit: "g",
      },
    ],
    steps: [
      {
        text: "Mix flour.",
        action: {
          label: "Mix dry",
          ingredient_positions: [0],
          output_name: "Dry",
        },
      },
      {
        text: "Whisk egg and milk.",
        action: {
          label: "Whisk wet",
          ingredient_positions: [1, 2],
          output_name: "Wet",
        },
      },
      {
        text: "Fold together.",
        action: {
          label: "Fold",
          input_step_positions: [0, 1],
          output_name: "Batter",
        },
      },
      {
        text: "Rest batter.",
        action: {
          label: "Rest",
          input_step_positions: [2],
          passive_minutes: 10,
        },
      },
      {
        text: "Cook first batch.",
        action: { label: "Cook first batch", prerequisite_step_positions: [3] },
      },
      {
        text: "Cook second batch.",
        action: {
          label: "Cook second batch",
          prerequisite_step_positions: [4],
        },
      },
      {
        text: "Serve warm.",
        action: { label: "Serve warm", prerequisite_step_positions: [5] },
      },
    ],
  });
  await page.goto(`/recipes/${id}`);
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  await page.getByRole("button", { name: "Table", exact: true }).click();
  const table = page.getByRole("table", { name: /engineering table/i });
  await expect(table).toBeVisible();
  await expect(table.getByText("Mix dry")).toBeVisible();
  await expect(table.getByText("Whisk wet")).toBeVisible();
  await expect(table.getByText("Fold", { exact: true })).toBeVisible();
  await expect(table.getByText("Rest", { exact: true })).toBeVisible();
  await expect(table.getByText("Passive 10 min")).toBeVisible();
  await expect(
    table.getByRole("columnheader", { name: "Stage 1" }),
  ).toHaveAttribute("colspan", "2");
  await expect(table.getByText("Warm", { exact: true })).toBeVisible();
  const region = page.getByRole("region", {
    name: "Scrollable engineering table",
  });
  const ingredient = table
    .getByRole("rowheader", { name: /Flour 100 g/ })
    .first();
  const before = await ingredient.boundingBox();
  await region.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
  });
  const after = await ingredient.boundingBox();
  expect(await region.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  expect(Math.abs((before?.x ?? 0) - (after?.x ?? 0))).toBeLessThan(2);
  await region.evaluate((el) => {
    el.scrollLeft = 0;
  });
  await table.getByText("Full instruction").first().click();
  await expect(table.getByText("Mix flour.")).toBeVisible();
  await page.getByLabel("Monochrome").check();
  await page.getByRole("button", { name: "Traditional", exact: true }).click();
  await expect(page.getByRole("region", { name: "Steps" })).toContainText(
    "Rest batter.",
  );
});

test("engineering table keeps ingredients pinned across a long recipe", async ({
  page,
  request,
}) => {
  await signIn(page, request);
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto("/");
  const id = await createRecipe(request, page, {
    title: "Long engineering reference",
    ingredients: [{ item: "Flour", quantity: 100, unit: "g" }],
    steps: Array.from({ length: 12 }, (_, index) => ({
      text: "Work the mixture " + (index + 1) + ".",
      action: {
        label: "Mix " + (index + 1),
        output_name: "Mixture " + (index + 1),
        ingredient_positions: index === 0 ? [0] : [],
        input_step_positions: index === 0 ? [] : [index - 1],
      },
    })),
  });
  await page.goto("/recipes/" + id);
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  const scroll = page.getByRole("region", {
    name: "Scrollable engineering table",
  });
  const ingredient = scroll.getByRole("rowheader", { name: /Flour/ });
  // Position the table vertically before testing horizontal scrolling. Page
  // controls above it can leave the final action below the browser viewport.
  await scroll.evaluate((element) =>
    element.scrollIntoView({ block: "center", inline: "nearest" }),
  );
  await expect(ingredient).toBeVisible();
  const before = await ingredient.boundingBox();
  const overflow = await scroll.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
    return element.scrollWidth - element.clientWidth;
  });
  expect(overflow).toBeGreaterThan(0);
  const after = await ingredient.boundingBox();
  expect(before).not.toBeNull();
  expect(after).not.toBeNull();
  expect(Math.abs(after!.x - before!.x)).toBeLessThan(2);
  await expect(scroll.getByText("Mix 12", { exact: true })).toBeInViewport();
  await page.reload();
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  await expect(
    page.getByRole("table", { name: /engineering table/i }),
  ).toBeVisible();
});

test("engineering table preserves scaled portions and balances after reload", async ({
  page,
  request,
}) => {
  await signIn(page, request);
  await page.goto("/");
  const id = await createRecipe(request, page, {
    title: "Divided butter reference",
    ingredients: [{ item: "Butter", quantity: 100, unit: "g" }],
    steps: [
      {
        text: "Melt 40 g butter.",
        action: {
          label: "Melt butter",
          ingredient_positions: [0],
          allocations: [
            {
              source: "ingredient",
              source_position: 0,
              mode: "amount",
              amount: 40,
              unit: "",
            },
          ],
          output_name: "Melted butter",
          output_quantity: 40,
          output_unit: "g",
        },
      },
      {
        text: "Keep the remaining butter cold.",
        action: {
          label: "Keep cold",
          ingredient_positions: [0],
          allocations: [
            { source: "ingredient", source_position: 0, mode: "remainder" },
          ],
        },
      },
      {
        text: "Add the melted butter.",
        action: {
          label: "Add melted butter",
          input_step_positions: [0],
          allocations: [
            { source: "result", source_position: 0, mode: "remainder" },
          ],
        },
      },
    ],
  });
  await page.goto("/recipes/" + id);
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  await page
    .getByRole("group", { name: "Multiplier" })
    .getByRole("button", { name: "2", exact: true })
    .click();
  const table = page.getByRole("table", { name: /engineering table/i });
  await expect(
    table.getByRole("columnheader", { name: "Stage 1" }),
  ).toHaveAttribute("colspan", "2");
  await expect(table.getByText("Butter: 80 g", { exact: true })).toBeVisible();
  await expect(
    table.getByText("Butter: 120 g remaining", { exact: true }),
  ).toBeVisible();
  const reserve = table.getByRole("button", {
    name: "Melted butter [A]",
    exact: true,
  });
  await expect(reserve).toBeVisible();
  await expect(reserve.locator("..")).toContainText("80 g");
  await expect(table.getByText("Melted butter: Remainder")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  await expect(table.getByText("Butter: 40 g", { exact: true })).toBeVisible();
});

test("engineering view follows substitutions and omitted steps", async ({
  page,
  request,
}) => {
  await signIn(page, request);
  await page.goto("/");
  const id = await createRecipe(request, page, {
    title: "Choice-aware engineering reference",
    ingredients: [
      {
        item: "Butter",
        quantity: 20,
        unit: "g",
        alternatives: [{ item: "Oil", quantity: 15, unit: "ml" }],
      },
      { item: "Parsley", optional: true },
    ],
    steps: [
      {
        text: "Add 10 g Butter.",
        action: {
          label: "Add Butter",
          ingredient_positions: [0],
          allocations: [
            {
              source: "ingredient",
              source_position: 0,
              mode: "amount",
              amount: 10,
              unit: "g",
            },
          ],
        },
      },
      {
        text: "Add the remaining Butter.",
        action: {
          label: "Add remainder",
          ingredient_positions: [0],
          allocations: [
            { source: "ingredient", source_position: 0, mode: "remainder" },
          ],
        },
      },
      {
        text: "Garnish with Parsley.",
        action: { label: "Garnish", ingredient_positions: [1] },
      },
    ],
  });
  await page.goto("/recipes/" + id);
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  const oil = await page
    .getByLabel("Choice for Butter")
    .locator("option", { hasText: "Oil" })
    .getAttribute("value");
  expect(oil).toBeTruthy();
  await page.getByLabel("Choice for Butter").selectOption(oil!);
  await page.getByLabel("Choice for Parsley").selectOption("omit");
  await page
    .getByRole("group", { name: "Multiplier" })
    .getByRole("button", { name: "2", exact: true })
    .click();
  const table = page.getByRole("table", { name: /engineering table/i });
  await expect(table.getByText("Oil: 15 ml", { exact: true })).toBeVisible();
  await expect(
    table.getByText("Oil: 15 ml remaining", { exact: true }),
  ).toBeVisible();
  await expect(table.getByText("Parsley", { exact: true })).toHaveCount(0);
  await expect(table.getByText("Garnish", { exact: true })).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  await expect(table.getByText("Oil: 7.5 ml", { exact: true })).toBeVisible();
});

test("inline mentions and selectors share identities after editing", async ({
  page,
  request,
}) => {
  await signIn(page, request);
  await page.goto("/recipes/new");
  await page.getByLabel(/^Title/).fill("Mention batter");
  await page.getByLabel("Item for ingredient 1").fill("flour");
  await page.getByRole("button", { name: "Add ingredient" }).press("Enter");
  await page.getByLabel("Item for ingredient 2").fill("flour");
  await page.getByRole("button", { name: "Add step" }).press("Enter");
  await page.getByLabel("Step 1", { exact: true }).fill("Mix @fl");
  await page.getByLabel("Step 1", { exact: true }).press("ArrowDown");
  await page.getByLabel("Step 1", { exact: true }).press("Enter");
  await expect(page.getByLabel("Step 1", { exact: true })).toHaveValue(
    "Mix flour",
  );
  await expect(
    page.getByLabel("Use flour (ingredient 2) for step 1"),
  ).toBeChecked();
  await page.getByLabel("Result name for step 1").fill("batter");
  await page.getByRole("button", { name: "Add step" }).press("Enter");
  await page.getByLabel("Step 2", { exact: true }).fill("Fold @bat");
  await page.getByLabel("Step 2", { exact: true }).press("Enter");
  await page.getByRole("button", { name: "Save recipe" }).press("Enter");
  await expect(
    page.getByRole("heading", { name: "Mention batter" }),
  ).toBeVisible();
  const id = Number(new URL(page.url()).pathname.split("/").pop());
  await page
    .getByRole("button", { name: "Engineering", exact: true })
    .press("Enter");
  const table = page.getByRole("table", { name: /engineering table/i });
  await expect(table.getByText("Uses batter", { exact: true })).toBeVisible();
  await table
    .locator("details")
    .filter({ hasText: "Fold batter" })
    .getByText("Full instruction")
    .press("Enter");
  await expect(table.getByText("Fold batter", { exact: true })).toBeVisible();
  await page.goto(`/recipes/${id}/edit`);
  await expect(page.getByLabel("Step 2", { exact: true })).toHaveValue(
    "Fold batter",
  );
  await expect(
    page.getByLabel("Use result batter from step 1 in step 2"),
  ).toBeChecked();
  await page.getByLabel("Item for ingredient 2").fill("rye");
  await expect(page.getByLabel("Step 1", { exact: true })).toHaveValue(
    "Mix rye",
  );
  await page.getByLabel("Use flour (ingredient 1) for step 1").press("Space");
  await page.getByLabel("Use rye (ingredient 2) for step 1").press("Space");
  await page.getByRole("button", { name: "Save changes" }).press("Enter");
  await expect(
    page.getByRole("heading", { name: "Mention batter" }),
  ).toBeVisible();
  const token = await page.evaluate(
    (key) => localStorage.getItem(key),
    TOKEN_KEY,
  );
  const saved = await (
    await request.get(`/api/recipes/${id}`, {
      headers: { authorization: `Bearer ${token}` },
    })
  ).json();
  expect(saved.step_actions[0].ingredient_ids).toEqual([
    saved.ingredients[0].id,
  ]);
  expect(saved.step_actions[0].mentions).toEqual([]);
  await page.goto(`/recipes/${id}/edit`);
  await expect(page.getByLabel("Step 1", { exact: true })).toHaveValue(
    "Mix rye",
  );
  await expect(
    page.getByLabel("Use flour (ingredient 1) for step 1"),
  ).toBeChecked();
});
