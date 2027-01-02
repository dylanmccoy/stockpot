import { expect, type Locator, type Page } from "@playwright/test";
import { press, seed } from "./dinners";
import { place, register, SCREENS, signOut, tap, test } from "./fixtures";
import { openChoices, openLine, recipeLoaded, saveChoices } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import { change, counted, kept, level, track } from "./pantry";
import { housemate, said } from "./shopping";

// Why an ingredient says “Not sure”, and what settles it in its sheet.

const OIL = "food:olive-oil";
const LINE = "2 tbsp olive oil";
const NOBODY = "Nobody has said yet whether there is olive oil.";
const OUT_OF_DATE = "What was recorded of butter is out of date.";

const recipe = (page: Page, title: string, ...lines: string[]) =>
  seed(page, {
    title,
    servings: 4,
    ingredients: lines.map((text) => ({ text })),
    steps: [{ text: "Cook it." }],
  });
const open = async (page: Page, { id }: { id: string }) => {
  await page.goto("/recipes/" + id);
  await recipeLoaded(page);
};
/** Someone with rice, whose oil nobody has checked, on the page of a rice recipe. */
async function rice(page: Page, ...lines: string[]) {
  await register(page, { chef: true });
  await counted(page, "food:rice", "1000");
  const made = await recipe(page, "Rice", "300 g rice", LINE, ...lines);
  await open(page, made);
  return made;
}
/** Butter that was counted, and then needs a new count. */
async function staleButter(page: Page) {
  await counted(page, "food:butter", "300");
  await track(page, "food:butter", "presence");
  await track(page, "food:butter", "quantity");
}
const row = (page: Page, text: string) =>
  page
    .getByRole("region", { name: "Ingredients" })
    .getByRole("listitem")
    .filter({ hasText: text });
const strip = (page: Page) =>
  page.getByRole("region", { name: "What is missing" });
const reasons = (sheet: Locator) =>
  sheet.getByRole("list", { name: "Why it is not sure" });
const setTo = (sheet: Locator, name: string, food = "Olive oil") =>
  sheet
    .getByRole("group", { name: "How much there is: " + food })
    .getByRole("button", { name, exact: true });
const button = (part: Page | Locator, name: string) =>
  part.getByRole("button", { name, exact: true });

/** A pasta with a sauce that takes olive oil. */
async function pasta(page: Page) {
  const sauce = await seed(page, {
    title: "Red sauce",
    ingredients: [{ text: LINE }, { text: "300 g rice" }],
    steps: [{ text: "Simmer." }],
    outputs: [{ label: "Red sauce", yield: { amount: "400", unit: "g" } }],
  });
  return seed(page, {
    title: "Pasta",
    servings: 4,
    ingredients: [{ text: "100 g rice" }],
    steps: [{ text: "Mix." }],
    components: [
      {
        ...{ label: "red sauce", recipe_id: sauce.id, amount: "200" },
        ...{ revision_id: sauce.revision_id, unit: "g" },
        output_id: sauce.document.outputs![0].id,
      },
    ],
  });
}
const linked = (page: Page) =>
  page.getByRole("region", { name: "Outputs and linked recipes" });

test("olive oil that nobody checked", async ({ page }) => {
  await rice(page);
  await expect(row(page, LINE)).toContainText("Not sure");
  const sheet = await openLine(page, LINE);
  await expect(reasons(sheet)).toContainText(NOBODY);
  for (const name of ["Out", "A little", "Half", "Plenty", "Full"])
    await expect(setTo(sheet, name)).toBeVisible();
  await page.keyboard.press("Escape");
  // One that is there has no reason to give.
  const other = await openLine(page, "300 g rice");
  await expect(
    other.getByRole("region", { name: "In your kitchen" }),
  ).toContainText("Rice: 1000 g");
  await expect(reasons(other)).toHaveCount(0);
});

test("one tap on Plenty, and Undo", async ({ page }) => {
  await rice(page);
  const tool = await openChoices(page);
  await saveChoices(tool);
  await expect(tool).toContainText("Not sure");
  const sheet = await openLine(page, LINE);
  await setTo(sheet, "Plenty").click();
  await expect(said(page, "Olive oil was set to Plenty.")).toBeVisible();
  await expect(reasons(sheet)).toHaveCount(0);
  await expect(
    sheet.getByRole("region", { name: "In your kitchen" }),
  ).toContainText("Olive oil: Plenty");
  await expect(setTo(sheet, "Plenty")).toHaveAttribute("aria-pressed", "true");
  await expect(setTo(sheet, "Plenty")).toBeFocused();
  await button(sheet, "Close").click();
  await expect(row(page, LINE)).not.toContainText("Not sure");
  await expect(strip(page)).toContainText("You have everything");
  await expect(tool.getByRole("status").first()).toContainText(
    "You have everything",
  );
  await said(page, "Olive oil was set to Plenty.")
    .getByRole("button", { name: "Undo" })
    .click();
  await expect(
    said(page, "The change to Olive oil was taken back."),
  ).toBeVisible();
  await expect(row(page, LINE)).toContainText("Not sure");
  await expect(strip(page)).toContainText("Not sure");
  await expect(tool).toContainText("Not sure");
  const again = await openLine(page, LINE);
  await expect(reasons(again)).toContainText(NOBODY);
  await setTo(again, "Plenty").click();
  await expect(said(page, "Olive oil was set to Plenty.")).toBeVisible();
  await page.reload();
  await recipeLoaded(page);
  await expect(row(page, LINE)).not.toContainText("Not sure");
  await place(page, "Recipes").click();
  await expect(
    page.getByRole("list", { name: "Recipes", exact: true }),
  ).toContainText("You have everything");
});

test("an old count, a count and a food that is not tracked", async ({
  page,
}) => {
  await register(page, { chef: true });
  await counted(page, OIL, "500", "ml");
  await track(page, OIL, "presence");
  await staleButter(page);
  await track(page, "food:cumin", "untracked");
  const made = await recipe(page, "Rice", LINE, "100 g butter", "1 tsp cumin");
  await open(page, made);
  await expect(row(page, LINE)).not.toContainText("Not sure");
  const oil = await openLine(page, LINE);
  await expect(oil).toContainText(
    "500 ml, counted before it was tracked by level",
  );
  await page.keyboard.press("Escape");

  const butter = await openLine(page, "100 g butter");
  await expect(reasons(butter)).toContainText(OUT_OF_DATE);
  await butter.getByLabel("How much", { exact: true }).fill("50");
  await button(butter, "Save").click();
  await expect(said(page, "Butter was set to 50 g.")).toBeVisible();
  await expect(reasons(butter)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(row(page, "100 g butter")).toContainText("Missing");
  await said(page, "Butter was set to 50 g.")
    .getByRole("button", { name: "Undo" })
    .click();
  await expect(row(page, "100 g butter")).toContainText("Not sure");

  const cumin = await openLine(page, "1 tsp cumin");
  await expect(reasons(cumin)).toContainText("is not tracked");
  await button(cumin, "By level").click();
  await expect(reasons(cumin)).toContainText(/^Nobody has said yet whether/);
  await expect(
    cumin.getByRole("group", { name: /^How much there is: / }),
  ).toBeVisible();
});

test("olive oil in a linked recipe", async ({ page }) => {
  await register(page, { chef: true });
  await counted(page, "food:rice", "1000");
  await open(page, await pasta(page));
  // Half of the sauce, for the servings of the pasta.
  const half = "1 tbsp olive oil";
  const line = linked(page).getByRole("listitem").filter({ hasText: half });
  await expect(line).toContainText("Not sure");
  await expect(linked(page).getByRole("button", { name: /rice/ })).toHaveCount(
    0,
  );
  await line.getByRole("button").click();
  const sheet = page.getByRole("dialog", { name: half });
  await expect(reasons(sheet)).toContainText(NOBODY);
  await setTo(sheet, "Plenty").click();
  await expect(said(page, "Olive oil was set to Plenty.")).toBeVisible();
  await expect(reasons(sheet)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(line).not.toContainText("Not sure");
  // The line is no control any more, so its row has the focus.
  await expect(line).toBeFocused();
  await said(page, "Olive oil was set to Plenty.")
    .getByRole("button", { name: "Undo" })
    .click();
  await line.getByRole("button").click();
  await button(sheet, "Open Red sauce").click();
  await expect(
    page.getByRole("heading", { name: "Red sauce", level: 1 }),
  ).toBeVisible();
});

test("two people and one level", async ({ page, browser }) => {
  await rice(page);
  const other = await housemate(browser, page);
  const sheet = await openLine(page, LINE);
  await expect(setTo(sheet, "Plenty")).toBeVisible();
  await change(other, OIL, { action: "recalibrate", presence: "out" });
  await setTo(sheet, "Plenty").click();
  await expect(sheet).toContainText("Olive oil is Out now.");
  await expect(button(sheet, "Discard")).toBeVisible();
  expect((await kept(page, OIL)).balances[0].value).toBe("out");
  await expect(reasons(sheet)).toHaveCount(0);
  await button(sheet, "Set to Plenty").click();
  await expect(said(page, "Olive oil was set to Plenty.")).toBeVisible();
  expect((await kept(page, OIL)).balances[0].value).toBe("available");
  await other.context().close();
});

test("the page is left before the answer", async ({ page }) => {
  const made = await rice(page);
  let answer = () => {};
  const waits = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/stock/change", async (route) => {
    await waits;
    await route.continue();
  });
  const sheet = await openLine(page, LINE);
  await setTo(sheet, "Plenty").click();
  await expect(setTo(sheet, "Saving…")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(row(page, LINE)).toContainText("Not sure");
  await place(page, "Recipes").click();
  await expect(button(page, "New recipe")).toBeVisible();
  answer();
  const message = said(page, "Olive oil was set to Plenty.");
  await expect(message).toBeVisible();
  await page.getByRole("link", { name: "Rice" }).click();
  await recipeLoaded(page);
  await expect(page).toHaveURL(new RegExp(made.id));
  await expect(row(page, LINE)).not.toContainText("Not sure");
  await message.getByRole("button", { name: "Undo" }).click();
  await expect(row(page, LINE)).toContainText("Not sure");
});

test("signing out forgets what was typed", async ({ page }) => {
  await register(page, { chef: true });
  await staleButter(page);
  await open(page, await recipe(page, "Toast", "100 g butter"));
  const sheet = await openLine(page, "100 g butter");
  await sheet.getByLabel("How much", { exact: true }).fill("4321");
  const stored = () => page.evaluate(() => JSON.stringify(sessionStorage));
  await expect.poll(stored).toContain("4321");
  await page.keyboard.press("Escape");
  await signOut(page);
  expect(await stored()).not.toContain("4321");
});

test("by keyboard", async ({ page }) => {
  await rice(page, "100 g butter");
  await press(page, row(page, LINE).getByRole("button"));
  const sheet = page.getByRole("dialog", { name: LINE });
  await press(page, setTo(sheet, "Half"));
  await expect(said(page, "Olive oil was set to Half.")).toBeVisible();
  await expect(setTo(sheet, "Half")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(row(page, LINE).getByRole("button")).toBeFocused();
  await press(
    page,
    said(page, "Olive oil was set to Half.").getByRole("button", {
      name: "Undo",
    }),
  );
  await expect(row(page, LINE)).toContainText("Not sure");
});

test("a reason leads to where it is settled", async ({ page }) => {
  await register(page, { chef: true });
  await counted(page, "food:butter", "300");
  await open(page, await recipe(page, "Toast", "1 bunch butter"));
  const sheet = await openLine(page, "1 bunch butter");
  await expect(reasons(sheet)).toContainText("cannot be compared");
  await button(reasons(sheet), "Units and measurements").click();
  await expect(sheet).toHaveCount(0);
  const tool = page.getByRole("group", { name: "Units and measurements" });
  await expect(tool.locator(":focus")).toHaveCount(1);
  await expect(tool.getByRole("heading").first()).toBeInViewport();
});

test.describe("phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("by touch at 390 px", async ({ page }) => {
    await rice(page);
    await tap(row(page, LINE).getByRole("button"));
    const sheet = page.getByRole("dialog", { name: LINE });
    await expect(reasons(sheet)).toBeInViewport();
    await tap(setTo(sheet, "Plenty"));
    await expect(said(page, "Olive oil was set to Plenty.")).toBeVisible();
    await tap(button(sheet, "Close"));
    await expect(row(page, LINE)).not.toContainText("Not sure");
  });
});

for (const [name, viewport, percent] of [
  ["390 px", SCREENS.phone, 100],
  ["390 px with 200% text", SCREENS.phone, 200],
  ["768 px", { width: 768, height: 1024 }, 100],
  ["1280 px", SCREENS.desktop, 100],
] as const)
  test(`large text does not scroll sideways · ${name}`, async ({ page }) => {
    test.slow();
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await register(page, { chef: true });
    await level(page, "food:rice", "full");
    await staleButter(page);
    const made = await recipe(
      page,
      "Rice",
      LINE + " or 100 g butter, for the rice",
    );
    const other = await pasta(page);
    const looks = async (sheet: Locator) => {
      if (percent === 200)
        await page.addStyleTag({ content: "html { font-size: 200%; }" });
      await expectNoSideways(page);
      const [content, room] = await sheet.evaluate((node) => [
        node.scrollWidth,
        node.clientWidth,
      ]);
      expect(content).toBeLessThanOrEqual(room);
      await expectTouchable(page);
      await expectReadable(page);
    };
    await open(page, made);
    const sheet = await openLine(page, LINE);
    await expect(reasons(sheet)).toContainText(NOBODY);
    await expect(reasons(sheet)).toContainText(OUT_OF_DATE);
    await expect(setTo(sheet, "Full")).toBeVisible();
    await expect(sheet.getByLabel("How much", { exact: true })).toBeVisible();
    await looks(sheet);
    await open(page, other);
    await linked(page).getByRole("button", { name: "olive oil" }).click();
    const small = page.getByRole("dialog", { name: "1 tbsp olive oil" });
    await expect(setTo(small, "Full")).toBeVisible();
    await looks(small);
  });
