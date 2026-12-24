import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";

test("a committed recipe with a lost response is recovered after reload", async ({
  page,
  request,
}) => {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p29r_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await page.getByRole("button", { name: "New recipe" }).click();
  await page.getByLabel("Title").fill("Recovered soup");
  const operations: string[] = [];
  await page.route(
    "**/api/recipes",
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      operations.push(route.request().postDataJSON().operation_id);
      const committed = await route.fetch();
      expect(committed.status()).toBe(201);
      await route.abort("failed");
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).click();
  await page.getByRole("button", { name: "New recipe" }).click();
  await expect(page.getByLabel("Title")).toHaveValue("Recovered soup");
  page.on("request", (r) => {
    if (r.url().endsWith("/api/recipes") && r.method() === "POST")
      operations.push(r.postDataJSON().operation_id);
  });
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(
    page.getByRole("heading", { name: "Recovered soup" }),
  ).toBeVisible();
  expect(new Set(operations).size).toBe(1);
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const result = await request.get("/api/recipes", {
    headers: { Authorization: "Bearer " + token },
  });
  expect(
    (await result.json()).recipes.filter(
      (r: { title: string }) => r.title === "Recovered soup",
    ),
  ).toHaveLength(1);
});

test("lines saved by a request whose reply was lost are not saved twice", async ({
  signedInPage: page,
}) => {
  await page.getByRole("button", { name: "New recipe" }).click();
  await page.getByLabel("Title").fill("Broth");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await page.getByRole("button", { name: "Edit recipe" }).click();
  await page.getByRole("button", { name: "Add ingredient" }).click();
  await page.getByLabel("Ingredient 1").fill("Salt");
  await page.getByRole("button", { name: "Add step" }).click();
  await page.getByLabel("Step 1").fill("Stir");
  type Doc = Record<"ingredients" | "steps", Array<{ id: string }>>;
  let first: Doc | undefined;
  await page.route(
    "**/api/recipes/*",
    async (route) => {
      const committed = await route.fetch();
      first = ((await committed.json()) as { document: Doc }).document;
      await route.abort("failed");
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "Add ingredient" }).click();
  await page.getByLabel("Ingredient 2").fill("Pepper");
  await page.getByRole("button", { name: "Move up" }).nth(1).click();
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).click();
  await page.getByRole("button", { name: "Broth" }).click();
  await page.getByRole("button", { name: "Edit recipe" }).click();
  await page
    .getByRole("button", { name: "Keep my draft against this revision" })
    .click();
  const saving = page.waitForResponse((r) => r.request().method() === "PUT");
  await page.getByRole("button", { name: "Save recipe" }).click();
  const saved = ((await (await saving).json()) as { document: Doc }).document;
  expect(saved.ingredients).toMatchObject([
    { text: "Pepper" },
    { text: "Salt", id: first!.ingredients[0].id },
  ]);
  expect(saved.steps).toMatchObject([{ text: "Stir", id: first!.steps[0].id }]);
});

test("a cooking plan and a grocery list saved without a reply reopen as saved", async ({
  signedInPage: page,
}) => {
  await page.getByRole("button", { name: "New recipe" }).click();
  await page.getByLabel("Title").fill("Bread");
  await page.getByRole("button", { name: "Add ingredient" }).click();
  await page.getByLabel("Ingredient 1").fill("500 g flour");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByText("Revision 1")).toBeVisible();

  const operations: string[] = [];
  const loseNextSave = (path: RegExp) =>
    page.route(path, async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      operations.push(route.request().postDataJSON().operation_id);
      if (operations.length % 2 === 0) return route.fallback();
      expect((await route.fetch()).ok()).toBe(true);
      await route.abort("failed");
    });
  const reopenPlan = async () => {
    await page.reload();
    await page.getByRole("button", { name: "Load library" }).click();
    await page.getByRole("button", { name: "Bread" }).click();
    await page.getByRole("button", { name: "Open cooking plan" }).click();
  };

  await loseNextSave(/\/cooking-plan$/);
  await page.getByRole("button", { name: "Open cooking plan" }).click();
  await page.getByLabel("Cooking scale", { exact: true }).fill("2");
  await page.getByRole("button", { name: "Save cooking plan" }).click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  await reopenPlan();
  await expect(page.getByText("Saved plan", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Cooking scale", { exact: true })).toHaveValue(
    "2",
  );
  await expect(page.getByRole("region", { name: "Plan conflict" })).toHaveCount(
    0,
  );

  await page
    .getByRole("button", { name: "Create or open grocery list" })
    .click();
  await loseNextSave(/\/groceries\/[^/]+$/);
  const mark = page.getByLabel("Mark for purchase");
  const marked = !(await mark.isChecked());
  await mark.click();
  await page.getByRole("button", { name: "Save grocery list" }).click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  await reopenPlan();
  await page.getByRole("button", { name: "Browse grocery lists" }).click();
  await page.getByRole("button", { name: /^Open list/ }).click();
  await expect(mark).toBeChecked({ checked: marked });
  await expect(
    page.getByRole("region", { name: "Latest grocery list" }),
  ).toHaveCount(0);

  expect(operations).toHaveLength(4);
  expect(operations[1]).toBe(operations[0]);
  expect(operations[3]).toBe(operations[2]);

  // A preview made while a save is unconfirmed is no later edit to review.
  await page.unrouteAll();
  await page.route(/\/cooking-plan$/, (route) => route.abort("failed"), {
    times: 1,
  });
  await page.getByLabel("Cooking scale", { exact: true }).fill("3");
  await page.getByRole("button", { name: "Save cooking plan" }).click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  await page.getByRole("button", { name: "Preview plan" }).click();
  await expect(page.getByText(/^Preview updated/)).toBeVisible();
  await page.getByRole("button", { name: "Save cooking plan" }).click();
  await expect(page.getByText("Cooking plan saved.")).toBeVisible();
  await expect(page.getByLabel("Cooking scale", { exact: true })).toHaveValue(
    "3",
  );
});

/** Lets the server make the next write to `path`, and loses its reply. Returns the keys sent. */
async function loseNextReply(page: Page, path: RegExp) {
  const operations: string[] = [];
  await page.route(path, async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    operations.push(route.request().postDataJSON().operation_id);
    if (operations.length > 1) return route.fallback();
    expect((await route.fetch()).ok()).toBe(true);
    await route.abort("failed");
  });
  return operations;
}

test("a conversion saved without a reply keeps later edits and reopens as saved", async ({
  signedInPage: page,
}) => {
  await page.getByRole("button", { name: "New recipe" }).click();
  await page.getByLabel("Title").fill("Butter sauce");
  await page.getByRole("button", { name: "Add ingredient" }).click();
  await page.getByLabel("Ingredient 1", { exact: true }).fill("100 g butter");
  await page.getByRole("button", { name: "Add step" }).click();
  await page.getByLabel("Step 1", { exact: true }).fill("Melt the butter.");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByText("Revision 1")).toBeVisible();
  await page.getByRole("button", { name: "Convert to engineering" }).click();
  await page.getByRole("button", { name: "Start conversion draft" }).click();
  await page.getByRole("button", { name: "Add action" }).click();
  const label = page.getByLabel("label", { exact: true });
  const save = page.getByRole("button", { name: "Save draft" });
  const elsewhere = page.getByRole("group", {
    name: "Draft changed elsewhere",
  });
  await label.fill("Melt");
  await page.getByLabel("Add input").selectOption("0");

  // Later edits follow the confirmed save in one press.
  const first = await loseNextReply(page, /\/engineering-conversions\/[^/]+$/);
  await save.click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  await label.fill("Melt gently");
  await save.click();
  await expect(page.getByText("Draft saved.")).toBeVisible();
  await expect(elsewhere).toHaveCount(0);
  await expect(page.getByText("Draft · saved version 3")).toBeVisible();
  expect(first).toHaveLength(3);
  expect(first[1]).toBe(first[0]);

  // A reload finds the save the server made.
  await page.unrouteAll();
  const second = await loseNextReply(page, /\/engineering-conversions\/[^/]+$/);
  await label.fill("Melt slowly");
  await save.click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).click();
  await page.getByRole("button", { name: "Butter sauce" }).click();
  await page.getByRole("button", { name: "Convert to engineering" }).click();
  await expect(page.getByText("Draft · saved version 4")).toBeVisible();
  await expect(label).toHaveValue("Melt slowly");
  await expect(elsewhere).toHaveCount(0);
  await expect(save).toBeDisabled();
  expect(second).toHaveLength(2);
  expect(second[1]).toBe(second[0]);
});

test("image text saved without a reply keeps what was typed since", async ({
  signedInPage: page,
}) => {
  await page.getByRole("button", { name: "Recipe from an image" }).click();
  await page
    .getByLabel(/^Photo, screenshot/)
    .setInputFiles("platform-e2e/images/rotated-photo.jpg");
  await page.getByRole("button", { name: "Upload image" }).click();
  const box = page.getByLabel("Transcription");
  await box.fill("Pancakes");
  const operations = await loseNextReply(page, /\/transcript$/);
  await page.getByRole("button", { name: "Save text" }).click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  await box.fill("Pancakes for two");
  await page.getByRole("button", { name: "Save text" }).click();
  await expect(page.getByText("Text saved.")).toBeVisible();
  await expect(
    page.getByText("Saved version 3", { exact: true }),
  ).toBeVisible();
  await expect(box).toHaveValue("Pancakes for two");
  expect(operations).toHaveLength(3);
  expect(operations[1]).toBe(operations[0]);
});
