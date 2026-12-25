import { expect, type Locator, type Page } from "@playwright/test";
import { test, openLibrary } from "./fixtures";
import { pressEnter } from "./keyboard";
import { openLine, recipeLoaded } from "./loaded";

/** Saves a recipe holding the given ingredient line for the signed-in cook, and opens it. */
async function openRecipe(page: Page, line: string) {
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  const created = await page.request.post("/api/recipes", {
    headers,
    data: {
      operation_id: "recipe",
      document: {
        title: "P22A2 soup",
        ingredients: [{ text: line }],
        steps: [{ text: "Simmer." }],
      },
    },
  });
  expect(created.status()).toBe(201);
  const recipe = await created.json();
  await reopen(page, line);
  return { headers, recipe };
}

/** Opens the recipe and then everything about its line. */
async function reopen(page: Page, line: string) {
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: "P22A2 soup" }).click();
  await recipeLoaded(page);
  await openLine(page, line);
}

/** The POSTs the browser sends to the comparison routes. */
function comparisonWrites(page: Page) {
  const sent: string[] = [];
  page.on("request", (call) => {
    if (call.method() === "POST" && call.url().includes("food-proposals"))
      sent.push(call.url());
  });
  return sent;
}

test("rank and choose", async ({ signedInPage: page }) => {
  const sent = comparisonWrites(page);
  await openRecipe(page, "1 cooking onion");
  await page
    .getByRole("button", { name: "Find a food for 1 cooking onion" })
    .click();
  const panel = page.getByRole("region", { name: "Food for 1 cooking onion" });
  await expect(
    panel.getByRole("button", { name: "Rank with local AI: 1 cooking onion" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Find a food for 1 cooking onion" })
    .click();
  await expect(panel).toHaveCount(0);
  expect(sent).toEqual([]);

  const close = page.getByRole("button", { name: "Close" });
  await close.click();
  await page.getByRole("button", { name: "Kitchen view" }).click();
  await openLine(page, "1 cooking onion");
  await expect(
    page.getByRole("button", { name: "Find a food for 1 cooking onion" }),
  ).toBeHidden();
  await close.click();
  await page.getByRole("button", { name: "Exit kitchen view" }).click();
  await openLine(page, "1 cooking onion");

  await page
    .getByRole("button", { name: "Find a food for 1 cooking onion" })
    .click();
  await panel
    .getByRole("button", { name: "Rank with local AI: 1 cooking onion" })
    .click();
  await expect(panel.getByText("Ranking complete.")).toBeVisible({
    timeout: 15_000,
  });
  await reopen(page, "1 cooking onion");
  await page
    .getByRole("button", { name: "Find a food for 1 cooking onion" })
    .click();
  await expect(panel.getByText("Ranking complete.")).toBeVisible();
  await expect(
    panel.getByRole("list").first().getByRole("listitem"),
  ).toHaveText(["Yellow onion", "White onion", "Red onion", "Onion"]);
  await panel
    .getByRole("button", {
      name: "Choose Yellow onion (fresh) for 1 cooking onion",
    })
    .click();
  await panel.getByRole("button", { name: "Approve Yellow onion" }).click();
  await expect(page.getByText("Food: Yellow onion")).toBeVisible();
  await expect(page.getByText("Revision 2")).toBeVisible();
  await reopen(page, "1 cooking onion");
  await expect(page.getByText("Food: Yellow onion")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Find a food for 1 cooking onion" }),
  ).toHaveCount(0);
});

test("late ranking", async ({ signedInPage: page }) => {
  const line = "1 onion, HOLD";
  const { headers, recipe } = await openRecipe(page, line);
  await page.getByRole("button", { name: "Find a food for " + line }).click();
  const panel = page.getByRole("region", { name: "Food for " + line });
  await panel
    .getByRole("button", { name: "Rank with local AI: " + line })
    .click();
  await expect(panel.getByText("Waiting in the local queue.")).toBeVisible({
    timeout: 15_000,
  });
  await panel
    .getByRole("button", { name: "Choose Red onion (fresh) for " + line })
    .click();
  await panel.getByRole("button", { name: "Approve Red onion" }).click();
  await expect(page.getByText("Food: Red onion")).toBeVisible();
  await reopen(page, line);
  await expect(page.getByText("Food: Red onion")).toBeVisible();
  const list = await page.request.get(
    `/api/recipes/${recipe.id}/food-proposals`,
    { headers },
  );
  const [listed] = (await list.json()).proposals;
  const saved = await page.request.get("/api/food-proposals/" + listed.id, {
    headers,
  });
  const proposal = await saved.json();
  expect(proposal).toMatchObject({
    state: "approved",
    decision: { food_id: "food:red-onion", origin: "manual" },
  });
  expect(proposal.ranking.result).toBeNull();
});

test("two devices", async ({ signedInPage: page }) => {
  const { headers, recipe } = await openRecipe(page, "1 cooking onion");
  await page
    .getByRole("button", { name: "Find a food for 1 cooking onion" })
    .click();
  const panel = page.getByRole("region", { name: "Food for 1 cooking onion" });
  await panel
    .getByRole("button", { name: "Compare without AI: 1 cooking onion" })
    .click();
  await panel
    .getByRole("button", {
      name: "Choose Yellow onion (fresh) for 1 cooking onion",
    })
    .click();
  const edited = await page.request.put("/api/recipes/" + recipe.id, {
    headers,
    data: {
      operation_id: "device-b",
      base_revision: recipe.revision_id,
      document: {
        ...recipe.document,
        title: "P22A2 soup",
        steps: [...recipe.document.steps, { text: "Serve." }],
      },
    },
  });
  expect(edited.status()).toBe(200);
  await panel.getByRole("button", { name: "Approve Yellow onion" }).click();
  await expect(panel.getByRole("alert")).toContainText("This recipe changed.");
  await expect(
    panel.getByRole("group", { name: "Confirm the food for 1 cooking onion" }),
  ).toContainText("Yellow onion");
  await panel.getByRole("button", { name: "Load the latest recipe" }).click();
  await expect(page.getByText("Revision 2")).toBeVisible();
  await page
    .getByRole("button", { name: "Find a food for 1 cooking onion" })
    .click();
  await expect(
    panel.getByText("The recipe changed since this comparison."),
  ).toBeVisible();
  await panel
    .getByRole("button", { name: "Compare without AI: 1 cooking onion" })
    .click();
  await panel
    .getByRole("button", {
      name: "Choose Yellow onion (fresh) for 1 cooking onion",
    })
    .click();
  await panel.getByRole("button", { name: "Approve Yellow onion" }).click();
  await expect(page.getByText("Revision 3")).toBeVisible();
});

test("by keyboard", async ({ signedInPage: page }) => {
  await openRecipe(page, "1 cooking onion");
  const focusVisibly = async () => {
    const outline = await page.evaluate(
      () => getComputedStyle(document.activeElement!).outlineStyle,
    );
    expect(outline).not.toBe("none");
  };
  const find = page.getByRole("button", {
    name: "Find a food for 1 cooking onion",
  });
  await pressEnter(find);
  const panel = page.getByRole("region", { name: "Food for 1 cooking onion" });
  const rank = panel.getByRole("button", {
    name: "Rank with local AI: 1 cooking onion",
  });
  await expect(rank).toBeEnabled();
  await expect(find).toBeFocused();
  /** Tab forward to a control, as a keyboard user would. */
  const tabTo = async (target: Locator) => {
    for (let presses = 0; presses < 60; presses++) {
      await page.keyboard.press("Tab");
      if (
        await target.evaluate((element) => element === document.activeElement)
      )
        break;
    }
    await expect(target).toBeFocused();
    await focusVisibly();
  };
  await tabTo(rank);
  await pressEnter(rank);
  await expect(panel.getByText("Ranking complete.")).toBeVisible({
    timeout: 15_000,
  });
  await find.focus();
  const choose = panel.getByRole("button", {
    name: "Choose Red onion (fresh) for 1 cooking onion",
  });
  await tabTo(choose);
  await pressEnter(choose);
  const approve = panel.getByRole("button", { name: "Approve Red onion" });
  await tabTo(approve);
  await pressEnter(approve);
  await expect(page.getByText("Food: Red onion")).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("by touch at 390 px", async ({ signedInPage: page }) => {
    await openRecipe(page, "1 cooking onion");
    const fits = () =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      );
    await page
      .getByRole("button", { name: "Find a food for 1 cooking onion" })
      .tap();
    const panel = page.getByRole("region", {
      name: "Food for 1 cooking onion",
    });
    await panel
      .getByRole("button", { name: "Rank with local AI: 1 cooking onion" })
      .tap();
    await expect(panel.getByText("Ranking complete.")).toBeVisible({
      timeout: 15_000,
    });
    expect(await fits()).toBeTruthy();
    await panel
      .getByRole("button", {
        name: "Choose Yellow onion (fresh) for 1 cooking onion",
      })
      .tap();
    expect(await fits()).toBeTruthy();
    await panel.getByRole("button", { name: "Approve Yellow onion" }).tap();
    await expect(page.getByText("Food: Yellow onion")).toBeVisible();
    expect(await fits()).toBeTruthy();
  });
});
