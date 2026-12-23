import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { pressEnter } from "./keyboard";
import {
  bought,
  button,
  focused,
  noSidewaysScroll,
  read,
  seed,
  send,
} from "./scallions";

/** Merges the two scallions, keeping the package size of the second. */
async function merge(page: Page, [source_id, survivor_id]: string[]) {
  const ask = { source_id, survivor_id };
  const open = (await send(page, "/foods/merges/preview", {
    ...ask,
    decisions: {},
    operation_id: undefined,
  })) as unknown as { conflicts: Array<{ id: string }> };
  const decisions = Object.fromEntries(
    open.conflicts.map(({ id }) => [id, "keep"]),
  );
  const { preview_digest } = (await send(page, "/foods/merges/preview", {
    ...ask,
    decisions,
    operation_id: undefined,
  })) as unknown as { preview_digest: string };
  await send(page, "/foods/merges", { ...ask, decisions, preview_digest });
}

/** What the server has for each food: its own ID, grams and package size. */
async function apart(page: Page, foods: string[]) {
  type Food = {
    id: string;
    knowledge: {
      stock: Array<{ unit: string; value: string }>;
      purchase_defaults: Array<{ size: string }>;
    };
  };
  for (const [id, grams, size] of [
    [foods[0], "100", "50"],
    [foods[1], "150", "75"],
  ]) {
    const food = await read<Food>(page, "/catalog/foods/" + id);
    expect(food.id).toBe(id);
    expect(food.knowledge.stock.find(({ unit }) => unit === "g")!.value).toBe(
      grams,
    );
    expect(food.knowledge.purchase_defaults.map((each) => each.size)).toEqual([
      size,
    ]);
  }
}

const past = (page: Page) => page.getByRole("region", { name: "Past merges" });
const NAME = "Garden scallions into Market scallions";

test("undo a merge by keyboard and reopen both foods", async ({
  signedInPage: page,
}) => {
  const foods = await seed(page);
  await merge(page, foods);
  await pressEnter(button(page, "Food catalog"));
  await page.getByLabel("Food name").focus();
  await page.keyboard.type("scallions");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await pressEnter(button(page, "Market scallions"));
  await pressEnter(button(page, "Past merges"));
  const item = past(page).getByRole("listitem", { name: NAME });
  await pressEnter(button(item, "Preview the undo of " + NAME));
  const undo = item.getByRole("region", { name: "Undo " + NAME });
  await expect(
    undo.getByRole("region", { name: "Returns to each food" }),
  ).toContainText("Garden scallions: 100 g. Market scallions: 150 g");

  // Someone buys a can of the kept food in the last second. It stays there.
  const confirm = button(undo, "Undo this merge");
  await send(page, "/stock/change", { ...bought(foods[1], "2"), unit: "can" });
  await confirm.focus();
  await focused(confirm);
  await page.keyboard.press("Enter");
  await expect(past(page).getByRole("status")).toContainText(
    "Nothing was undone, because these foods changed.",
  );
  await expect(
    undo.getByRole("region", { name: "Stays as it is" }),
  ).toContainText("Market scallions: 2 can");
  await expect(confirm).toBeFocused();
  await past(page).screenshot({ path: "shots/p13b1-preview.png" });
  await page.keyboard.press("Enter");

  const heading = page.getByRole("heading", {
    name: "Market scallions",
    exact: true,
    level: 3,
  });
  await focused(heading);
  const both = page.getByRole("region", { name: "Foods after the undo" });
  await expect(
    both.getByRole("region", { name: "Garden scallions" }),
  ).toContainText("100 g");
  const kept = both.getByRole("region", { name: "Market scallions" });
  await expect(kept).toContainText("150 g");
  await expect(kept).toContainText("2 can");
  await page.screenshot({ path: "shots/p13b1-desktop.png", fullPage: true });
  await apart(page, foods);

  // Each name finds its own food again, also after a reload.
  await page.reload();
  await pressEnter(button(page, "Food catalog"));
  await page.getByLabel("Food name").focus();
  await page.keyboard.type("scallions");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  const detail = page.getByRole("region", { name: "Food detail" });
  for (const [name, grams] of [
    ["Garden scallions", /^100 g/],
    ["Market scallions", /^150 g/],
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
  await apart(page, foods);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("undo by touch at 390 px", async ({ signedInPage: page }) => {
    const foods = await seed(page);
    await merge(page, foods);
    const { id } = await send(page, "/stock/change", bought(foods[1], "50", 4));
    await button(page, "Food catalog").tap();
    await page.getByLabel("Food name").fill("market scallions");
    await button(page, "Search catalog").tap();
    await button(page, "Market scallions").tap();
    await button(page, "Past merges").tap();
    const item = past(page).getByRole("listitem", { name: NAME });
    await button(item, "Preview the undo of " + NAME).tap();

    // A purchase of what both foods had blocks it, until that is undone.
    const confirm = button(item, "Undo this merge");
    await expect(confirm).toBeDisabled();
    await expect(
      item.getByRole("region", { name: "Blocks the undo" }),
    ).toContainText("It changed the g that both foods had.");
    await noSidewaysScroll(page);
    await past(page).screenshot({ path: "shots/p13b1-blocked.png" });
    await send(page, "/stock/change", {
      food_id: foods[1],
      action: "reverse",
      version: 5,
      unit: "g",
      reason: "Bought twice",
      reverse_id: id,
    });
    await button(item, "Preview the undo of " + NAME).tap();
    await expect(confirm).toBeEnabled();
    await noSidewaysScroll(page);
    await past(page).screenshot({ path: "shots/p13b1-phone.png" });
    await confirm.tap();
    const both = page.getByRole("region", { name: "Foods after the undo" });
    await expect(both).toContainText("100 g");
    await expect(both).toContainText("150 g");
    await expect(
      page.getByRole("heading", { name: "Market scallions", level: 3 }),
    ).toBeInViewport();
    await noSidewaysScroll(page);
    await apart(page, foods);
  });
});
