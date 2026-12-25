import { expect, type PlaywrightTestArgs } from "@playwright/test";
import { SCREENS, register, test, openLibrary } from "./fixtures";
import { pressEnter } from "./keyboard";
import { fromMenu, recipeLoaded } from "./loaded";
import { expectNoSideways } from "./looks";

const recordCooking = async ({ page, request }: PlaywrightTestArgs) => {
  await register(page);
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  const count = await request.post("/api/stock/change", {
    headers,
    data: {
      operation_id: "count",
      food_id: "food:flour",
      action: "recalibrate",
      version: 0,
      amount: "1000",
      unit: "g",
      reason: "Count",
    },
  });
  expect(count.ok()).toBeTruthy();
  const response = await request.post("/api/recipes", {
    headers,
    data: {
      operation_id: "recipe",
      document: {
        title: "Cook fixture",
        ingredients: [
          {
            text: "800 g wheat flour",
            interpretation: {
              requirements: [
                {
                  choices: [
                    {
                      food: "Wheat flour",
                      food_id: "food:flour",
                      amount: { value: "800", unit: "g" },
                    },
                  ],
                },
              ],
            },
          },
        ],
        steps: [{ text: "Mix." }],
      },
    },
  });
  expect(response.status()).toBe(201);
  // No screen makes such a record any more, but households have them.
  const { id, revision_id } = (await response.json()) as Record<string, string>;
  const post = async (path: string, data: object) => {
    const reply = await request.post("/api" + path, { headers, data });
    expect(reply.ok(), await reply.text()).toBeTruthy();
    return (await reply.json()) as {
      id: string;
      rows: Array<{ requirement_id: string }>;
    };
  };
  const reviewed = (operation_id: string) =>
    post(`/recipes/${id}/cook-reviews`, {
      operation_id,
      version: 0,
      base_revision: revision_id,
      choices,
    });
  const plan = await request.get(`/api/recipes/${id}/cooking-plan`, {
    headers,
  });
  const { stock_check } = (await plan.json()) as {
    stock_check: {
      rows: Array<{
        requirement_id: string;
        choice_id: string;
        food_id: string | null;
      }>;
    };
  };
  const choices = Object.fromEntries(
    stock_check.rows.map((row) => [
      row.requirement_id,
      [row.choice_id, row.food_id],
    ]),
  );
  const review = await reviewed("review");
  await post("/cook-records", {
    operation_id: "record",
    review_id: review.id,
    deduct: true,
    edits: [
      {
        requirement_id: review.rows[0].requirement_id,
        amount: "750",
        proposed_text: "750 g wheat flour",
      },
    ],
    rating: 4,
    feedback: "Less flour next time",
  });
  await reviewed("unfinished");
  const history = await request.get("/api/stock/history/food:flour", {
    headers,
  });
  expect((await history.json()).changes[0].after_value).toBe("250");

  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Cook fixture" }));
  await recipeLoaded(page);
  await fromMenu(page, "Past cooks", pressEnter);
  await expect(page.getByText("4 out of 5")).toBeVisible();
  await expect(page.getByText("Less flour next time")).toBeVisible();
  await pressEnter(page.getByRole("button", { name: "Discard" }));
  await expect(page.getByText("A cook that was never finished")).toHaveCount(0);
  await pressEnter(
    page.locator("summary").filter({ hasText: "What was used" }),
  );
  await expect(page.getByText("Stock went from 1000 g to 250 g")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
  await expectNoSideways(page);
  await pressEnter(
    page.getByRole("button", { name: "Change the recipe from this" }),
  );
  await expect(
    page.getByRole("heading", { name: "Edit recipe" }),
  ).toBeVisible();
  await expect(page.getByLabel("Ingredient 1")).toHaveValue(
    "750 g wheat flour",
  );
  await pressEnter(page.getByRole("button", { name: "Cancel", exact: true }));
};
for (const [screen, viewport] of Object.entries(SCREENS))
  test.describe(screen, () => {
    test.use({ viewport });
    test(
      "an old record says what it took and proposes a change",
      recordCooking,
    );
  });
