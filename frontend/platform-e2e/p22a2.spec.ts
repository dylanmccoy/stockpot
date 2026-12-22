import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { pressEnter } from "./keyboard";

/** A signed-in cook with one saved recipe open, holding the given ingredient line. */
async function openRecipe(page: Page, request: APIRequestContext, line: string) {
  const name = "p22a2_" + Date.now() + "_" + Math.floor(Math.random() * 1000);
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill(name);
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page.getByRole("button", { name: "New recipe" })).toBeVisible();
  const token = await page.evaluate(() => sessionStorage.getItem("platform-token"));
  const headers = { Authorization: "Bearer " + token };
  const created = await request.post("/api/recipes", { headers, data: { operation_id: "recipe", document: {
    title: "P22A2 soup", ingredients: [{ text: line }], steps: [{ text: "Simmer." }],
  } } });
  expect(created.status()).toBe(201);
  const recipe = await created.json();
  await reopen(page);
  return { headers, recipe };
}

async function reopen(page: Page) {
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).click();
  await page.getByRole("button", { name: "P22A2 soup" }).click();
}

/** The POSTs the browser sends to the comparison routes. */
function comparisonWrites(page: Page) {
  const sent: string[] = [];
  page.on("request", (call) => {
    if (call.method() === "POST" && call.url().includes("food-proposals")) sent.push(call.url());
  });
  return sent;
}

test("rank and choose", async ({ page, request }) => {
  const sent = comparisonWrites(page);
  await openRecipe(page, request, "1 onion");
  await page.getByRole("button", { name: "Find a food for 1 onion" }).click();
  const panel = page.getByRole("region", { name: "Food for 1 onion" });
  await expect(panel.getByRole("button", { name: "Rank with local AI: 1 onion" })).toBeVisible();
  await page.getByRole("button", { name: "Find a food for 1 onion" }).click();
  await expect(panel).toHaveCount(0);
  expect(sent).toEqual([]);

  await page.getByRole("button", { name: "Find a food for 1 onion" }).click();
  await panel.getByRole("button", { name: "Rank with local AI: 1 onion" }).click();
  await expect(panel.getByText("Ranking complete.")).toBeVisible({ timeout: 15_000 });
  await reopen(page);
  await page.getByRole("button", { name: "Find a food for 1 onion" }).click();
  await expect(panel.getByText("Ranking complete.")).toBeVisible();
  await expect(panel.getByRole("list").first().getByRole("listitem")).toHaveText(["Yellow onion", "Red onion", "Onion"]);
  await panel.getByRole("button", { name: "Choose Yellow onion (fresh) for 1 onion" }).click();
  await panel.getByRole("button", { name: "Approve Yellow onion" }).click();
  await expect(page.getByText("Food: Yellow onion")).toBeVisible();
  await expect(page.getByText("Revision 2")).toBeVisible();
  await reopen(page);
  await expect(page.getByText("Food: Yellow onion")).toBeVisible();
  await expect(page.getByRole("button", { name: "Find a food for 1 onion" })).toHaveCount(0);
});

test("late ranking", async ({ page, request }) => {
  const line = "1 onion, HOLD";
  const { headers, recipe } = await openRecipe(page, request, line);
  await page.getByRole("button", { name: "Find a food for " + line }).click();
  const panel = page.getByRole("region", { name: "Food for " + line });
  await panel.getByRole("button", { name: "Rank with local AI: " + line }).click();
  await expect(panel.getByText("Waiting in the local queue.")).toBeVisible({ timeout: 15_000 });
  await panel.getByRole("button", { name: "Choose Red onion (fresh) for " + line }).click();
  await panel.getByRole("button", { name: "Approve Red onion" }).click();
  await expect(page.getByText("Food: Red onion")).toBeVisible();
  await reopen(page);
  await expect(page.getByText("Food: Red onion")).toBeVisible();
  const list = await request.get(`/api/recipes/${recipe.id}/food-proposals`, { headers });
  const [proposal] = (await list.json()).proposals;
  expect(proposal).toMatchObject({ state: "approved", decision: { food_id: "food:red-onion", origin: "manual" } });
  expect(proposal.ranking.result).toBeNull();
});

test("two devices", async ({ page, request }) => {
  const { headers, recipe } = await openRecipe(page, request, "1 onion");
  await page.getByRole("button", { name: "Find a food for 1 onion" }).click();
  const panel = page.getByRole("region", { name: "Food for 1 onion" });
  await panel.getByRole("button", { name: "Compare without AI: 1 onion" }).click();
  await panel.getByRole("button", { name: "Choose Yellow onion (fresh) for 1 onion" }).click();
  const edited = await request.put("/api/recipes/" + recipe.id, { headers, data: {
    operation_id: "device-b", base_revision: recipe.revision_id,
    document: { ...recipe.document, title: "P22A2 soup" , steps: [...recipe.document.steps, { text: "Serve." }] },
  } });
  expect(edited.status()).toBe(200);
  await panel.getByRole("button", { name: "Approve Yellow onion" }).click();
  await expect(panel.getByRole("alert")).toContainText("This recipe changed.");
  await expect(panel.getByRole("group", { name: "Confirm the food for 1 onion" })).toContainText("Yellow onion");
  await panel.getByRole("button", { name: "Load the latest recipe" }).click();
  await expect(page.getByText("Revision 2")).toBeVisible();
  await page.getByRole("button", { name: "Find a food for 1 onion" }).click();
  await expect(panel.getByText("The recipe changed since this comparison.")).toBeVisible();
  await panel.getByRole("button", { name: "Compare without AI: 1 onion" }).click();
  await panel.getByRole("button", { name: "Choose Yellow onion (fresh) for 1 onion" }).click();
  await panel.getByRole("button", { name: "Approve Yellow onion" }).click();
  await expect(page.getByText("Revision 3")).toBeVisible();
});

test("by keyboard", async ({ page, request }) => {
  await openRecipe(page, request, "1 onion");
  const focusVisibly = async () => {
    const outline = await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle);
    expect(outline).not.toBe("none");
  };
  const find = page.getByRole("button", { name: "Find a food for 1 onion" });
  await pressEnter(find);
  const panel = page.getByRole("region", { name: "Food for 1 onion" });
  const rank = panel.getByRole("button", { name: "Rank with local AI: 1 onion" });
  await expect(rank).toBeEnabled();
  await expect(find).toBeFocused();
  /** Tab forward to a control, as a keyboard user would. */
  const tabTo = async (target: Locator) => {
    for (let presses = 0; presses < 60; presses++) {
      await page.keyboard.press("Tab");
      if (await target.evaluate((element) => element === document.activeElement)) break;
    }
    await expect(target).toBeFocused();
    await focusVisibly();
  };
  await tabTo(rank);
  await pressEnter(rank);
  await expect(panel.getByText("Ranking complete.")).toBeVisible({ timeout: 15_000 });
  await find.focus();
  const choose = panel.getByRole("button", { name: "Choose Red onion (fresh) for 1 onion" });
  await tabTo(choose);
  await pressEnter(choose);
  const approve = panel.getByRole("button", { name: "Approve Red onion" });
  await tabTo(approve);
  await pressEnter(approve);
  await expect(page.getByText("Food: Red onion")).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("by touch at 390 px", async ({ page, request }) => {
    await openRecipe(page, request, "1 onion");
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    await page.getByRole("button", { name: "Find a food for 1 onion" }).tap();
    const panel = page.getByRole("region", { name: "Food for 1 onion" });
    await panel.getByRole("button", { name: "Rank with local AI: 1 onion" }).tap();
    await expect(panel.getByText("Ranking complete.")).toBeVisible({ timeout: 15_000 });
    expect(await fits()).toBeTruthy();
    await panel.getByRole("button", { name: "Choose Yellow onion (fresh) for 1 onion" }).tap();
    expect(await fits()).toBeTruthy();
    await panel.getByRole("button", { name: "Approve Yellow onion" }).tap();
    await expect(page.getByText("Food: Yellow onion")).toBeVisible();
    expect(await fits()).toBeTruthy();
  });
});
