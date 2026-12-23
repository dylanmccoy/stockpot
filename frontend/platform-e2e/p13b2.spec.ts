import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { pressEnter } from "./keyboard";
import {
  bought,
  button,
  focused,
  merge,
  NAME,
  noSidewaysScroll,
  past,
  read,
  seed,
  send,
} from "./scallions";

/** Buys 50 g and uses 40 g of the merged food, and plans a soup for the first one with it. */
async function useBoth(page: Page, [garden, market]: string[]) {
  await send(page, "/stock/change", bought(market, "50", 4));
  await send(page, "/stock/change", {
    ...bought(market, "40", 5),
    action: "remove",
    reason: "Used",
  });
  const soup = (await send(page, "/recipes", {
    document: {
      title: "Soup",
      ingredients: [
        {
          text: "30 g garden scallions",
          interpretation: {
            requirements: [
              {
                choices: [
                  {
                    food: "Garden scallions",
                    food_id: garden,
                    amount: { value: "30", unit: "g" },
                  },
                ],
              },
            ],
          },
        },
      ],
      steps: [{ text: "Mix." }],
    },
  })) as unknown as { id: string; revision_id: string };
  type Plan = { version: number; selections: Record<string, object> };
  const plan = await read<Plan>(page, `/recipes/${soup.id}/cooking-plan`);
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const saved = await page.request.put(`/api/recipes/${soup.id}/cooking-plan`, {
    headers: { Authorization: "Bearer " + token },
    data: {
      operation_id: crypto.randomUUID(),
      base_revision: soup.revision_id,
      version: plan.version,
      scale: "1",
      checked: [],
      component_choices: [],
      selections: Object.fromEntries(
        Object.entries(plan.selections).map(([line, chosen]) => [
          line,
          { ...chosen, explicit: true, stock_food_id: market },
        ]),
      ),
    },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  return soup.id;
}

/** What the server has: both foods with their own grams, and the plan with the first one. */
async function apart(page: Page, foods: string[], soup: string) {
  type Food = {
    id: string;
    knowledge: { stock: Array<{ unit: string; value: string }> };
  };
  for (const [id, grams] of [
    [foods[0], "100"],
    [foods[1], "160"],
  ]) {
    const food = await read<Food>(page, "/catalog/foods/" + id);
    expect(food.id).toBe(id);
    expect(food.knowledge.stock.find(({ unit }) => unit === "g")!.value).toBe(
      grams,
    );
  }
  const plan = await read<{
    stock_check: { rows: Array<{ food_id: string }> };
  }>(page, `/recipes/${soup}/cooking-plan`);
  expect(plan.stock_check.rows.map(({ food_id }) => food_id)).toEqual([
    foods[0],
  ]);
}

const PLAN =
  "Garden scallions (proposed) for Cooking plan Soup · 30 g garden scallions";
const share = (page: Page, food: string) =>
  page.getByRole("textbox", { name: food + ", share of stock in g" });

test("split a merge by keyboard and reopen both foods", async ({
  signedInPage: page,
}) => {
  const foods = await seed(page);
  await merge(page, foods);
  const soup = await useBoth(page, foods);
  await pressEnter(button(page, "Food catalog"));
  await page.getByLabel("Food name").focus();
  await page.keyboard.type("scallions");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await pressEnter(button(page, "Market scallions"));
  await pressEnter(button(page, "Past merges"));
  const item = past(page).getByRole("listitem", { name: NAME });
  await pressEnter(button(item, "Preview the undo of " + NAME));
  await expect(
    item.getByRole("region", { name: "Blocks the undo" }),
  ).toContainText("added 50 g");
  await pressEnter(button(item, "Split " + NAME));

  const split = item.getByRole("region", { name: "Split " + NAME });
  await focused(
    split.getByRole("heading", { name: "What belongs to which food?" }),
  );
  const confirm = button(split, "Split into two foods");
  await expect(confirm).toHaveAttribute("aria-disabled", "true");
  await split.screenshot({ path: "shots/p13b2-open.png" });

  // From the heading, Tab reaches each control in turn.
  await page.keyboard.press("Tab");
  await focused(button(split, "Use all proposed foods (1)"));
  await page.keyboard.press("Tab");
  await focused(share(page, "Garden scallions"));
  await page.keyboard.type("100");
  await page.keyboard.press("Enter");
  const rest = button(split, "Give Market scallions the 160 g left");
  await expect(rest).toBeVisible();
  await page.keyboard.press("Tab");
  await focused(share(page, "Market scallions"));
  await page.keyboard.press("Tab");
  await focused(rest);
  await page.keyboard.press("Enter");
  await focused(share(page, "Market scallions"));
  await expect(split.getByText("Nothing left to assign")).toBeVisible();
  await page.keyboard.press("Tab");
  const planned = split.getByRole("radio", { name: PLAN });
  await focused(planned);
  await page.keyboard.press("Space");
  await expect(planned).toBeChecked();
  await expect(confirm).toHaveAttribute("aria-disabled", "false");
  await split.screenshot({ path: "shots/p13b2-assigned.png" });
  await confirm.focus();
  await focused(confirm);
  await page.keyboard.press("Enter");

  await focused(
    page.getByRole("heading", {
      name: "Market scallions",
      exact: true,
      level: 3,
    }),
  );
  const both = page.getByRole("region", { name: "Foods after the split" });
  await expect(
    both.getByRole("region", { name: "Garden scallions" }),
  ).toContainText("100 g");
  await expect(
    both.getByRole("region", { name: "Market scallions" }),
  ).toContainText("160 g");
  await page.screenshot({ path: "shots/p13b2-desktop.png", fullPage: true });
  await apart(page, foods, soup);

  // Each name finds its own food again after a reload, and the list says how the merge ended.
  await page.reload();
  await pressEnter(button(page, "Food catalog"));
  await page.getByLabel("Food name").focus();
  await page.keyboard.type("scallions");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  const detail = page.getByRole("region", { name: "Food detail" });
  for (const [name, grams] of [
    ["Garden scallions", /^100 g/],
    ["Market scallions", /^160 g/],
  ] as const) {
    await pressEnter(button(page, name));
    await expect(
      detail.getByRole("heading", { name, exact: true, level: 3 }),
    ).toBeVisible();
    const amounts = detail.getByText("Measurements, calculations and defaults");
    const total = detail.getByRole("listitem").filter({ hasText: grams });
    if (!(await total.isVisible())) await pressEnter(amounts);
    await expect(total).toBeVisible();
  }
  await pressEnter(button(page, "Past merges"));
  await expect(past(page).getByRole("listitem", { name: NAME })).toContainText(
    "· split on",
  );
  await apart(page, foods, soup);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("split by touch at 390 px", async ({ signedInPage: page }) => {
    const foods = await seed(page);
    await merge(page, foods);
    const soup = await useBoth(page, foods);
    await button(page, "Food catalog").tap();
    await page.getByLabel("Food name").fill("market scallions");
    await button(page, "Search catalog").tap();
    await button(page, "Market scallions").tap();
    await button(page, "Past merges").tap();
    const item = past(page).getByRole("listitem", { name: NAME });
    await button(item, "Preview the undo of " + NAME).tap();
    await button(item, "Split " + NAME).tap();
    const split = item.getByRole("region", { name: "Split " + NAME });

    // One gram too much keeps it closed.
    await share(page, "Garden scallions").tap();
    await page.keyboard.type("101");
    await share(page, "Market scallions").tap();
    await page.keyboard.type("160");
    await split.getByRole("radio", { name: PLAN }).tap();
    await expect(split.getByText("1 g too much")).toBeVisible();
    const confirm = button(split, "Split into two foods");
    await expect(confirm).toHaveAttribute("aria-disabled", "true");
    await noSidewaysScroll(page);
    await split.screenshot({ path: "shots/p13b2-phone.png" });
    await share(page, "Garden scallions").fill("100");
    await page.keyboard.press("Enter");
    await expect(confirm).toHaveAttribute("aria-disabled", "false");
    await confirm.tap();
    const both = page.getByRole("region", { name: "Foods after the split" });
    await expect(both).toContainText("100 g");
    await expect(both).toContainText("160 g");
    await expect(
      page.getByRole("heading", { name: "Market scallions", level: 3 }),
    ).toBeInViewport();
    await noSidewaysScroll(page);
    await apart(page, foods, soup);
  });
});
