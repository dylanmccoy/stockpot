import { expect, type Page } from "@playwright/test";
import {
  call,
  dinner,
  focusShows,
  make,
  mash,
  press,
  twoDevices,
} from "./cooking";
import {
  onEachDevice,
  register,
  test,
  openLibrary,
  tap,
  openCooks,
  openMeals,
} from "./fixtures";
import { deeper, openChoices, recipeLoaded, saveChoices } from "./loaded";

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name });
const box = (page: Page, name: string) => page.getByRole("checkbox", { name });
const melt = "Step 1 of Mash, 1 of 2: Melt the butter.";
const rest = "Step 2 of Mash, 1 of 2: Let it rest.";
const resume = async (page: Page) => {
  await openCooks(page, (link) => press(page, link));
  await press(page, button(page, /^Resume Dinner: Mash, Mash, Pasta/));
  await expect(page.getByRole("heading", { level: 3 }).last()).toBeVisible();
};
const changes = async (page: Page) => ({
  stock: await call<object>(page, "GET", "/stock"),
  recipes: await call<object>(page, "GET", "/recipes"),
});

test("two devices cook one dinner by keyboard, and the losing check is applied again after a reload", async ({
  browser,
  page,
}) => {
  const other = await twoDevices(browser, page);
  const potatoes = await dinner(page);
  const before = await changes(page);
  const sent: string[] = [];
  for (const device of [page, other])
    device.on("request", (request) => {
      if (request.method() !== "GET")
        sent.push(
          new URL(request.url()).pathname.replace(/[0-9a-f-]{36}/, ":id"),
        );
    });
  await openMeals(page, (control) => press(page, control));
  await press(page, button(page, "Dinner (3 dishes)"));
  await expect(button(page, "Start cooking")).toBeDisabled();
  await expect(
    page.getByText("Show the totals before you start."),
  ).toBeVisible();
  await press(page, button(page, "Show totals"));
  await press(page, button(page, "Start cooking"));
  await expect(
    page.getByRole("heading", { name: "Cooking Dinner" }),
  ).toBeVisible();

  await resume(other);
  // The recipe moves on. Both devices keep what was pinned.
  const current = await call<{ document: { steps: object[] } }>(
    page,
    "GET",
    "/recipes/" + potatoes.id,
  );
  await call(page, "PUT", "/recipes/" + potatoes.id, {
    base_revision: potatoes.revision_id,
    document: { ...current.document, title: "Burnt mash" },
  });
  const revised = await changes(page);

  // The other device does not know of it yet when its cook checks something.
  await other.route("**/api/cook-sessions", (route) => route.abort());
  await box(page, melt).focus();
  await page.keyboard.press("Space");
  await expect(button(page, "Mash, 1 of 2 · 1 of 3 checked")).toBeVisible();
  expect(await focusShows(page)).toBe(true);
  await expect(box(page, melt)).toBeFocused();

  await box(other, rest).focus();
  await other.keyboard.press("Space");
  const conflict = other.getByRole("region", {
    name: "Changed on another device",
  });
  await expect(conflict).toContainText("Check “Let it rest.” in Mash, 1 of 2");
  await expect(box(other, melt)).toBeChecked();
  await expect(box(other, rest)).not.toBeChecked();
  await other.screenshot({ path: "shots/e07a/conflict.png", fullPage: true });
  await other.unroute("**/api/cook-sessions");
  await other.reload();
  await resume(other);
  await expect(conflict).toContainText("Check “Let it rest.” in Mash, 1 of 2");
  await press(other, button(other, "Apply my changes again"));
  await expect(button(other, "Mash, 1 of 2 · 2 of 3 checked")).toBeVisible();
  await expect(box(other, rest)).toBeFocused();
  expect(await focusShows(other)).toBe(true);

  // An uncheck on one device shows on the other, in the engineering format too.
  await other.keyboard.press("Space");
  await expect(button(other, "Mash, 1 of 2 · 1 of 3 checked")).toBeVisible();
  await page.reload();
  await resume(page);
  await expect(box(page, rest)).not.toBeChecked();
  // Tab reaches the tab that is chosen, and the arrows the others.
  await press(page, page.getByRole("tab", { name: "Recipe" }));
  await page.keyboard.press("ArrowRight");
  const diagram = page.getByRole("tab", { name: "Diagram" });
  await expect(diagram).toBeFocused();
  await press(page, diagram);
  await expect(diagram).toHaveAttribute("aria-selected", "true");
  await press(page, page.getByRole("article").first().locator("summary"));
  await expect(page.getByText("Small pan").first()).toBeVisible();
  await expect(box(page, melt)).toBeChecked();
  await expect(page.getByText("Plan: 100 g butter").last()).toBeVisible();
  await page.screenshot({ path: "shots/e07a/engineering.png", fullPage: true });
  await press(page, button(page, "Mash, 2 of 2 · 0 of 3 checked"));
  await expect(
    box(page, "Step 1 of Mash, 2 of 2: Melt the butter."),
  ).not.toBeChecked();
  await press(page, button(page, /^Sauce for Pasta/));
  await expect(page.getByText("Stir until smooth.")).toBeVisible();

  // The other device does not hear of it before its next check.
  await other.route("**/api/cook-sessions", (route) => route.abort());
  await press(page, button(page, "Drop this cook"));
  await press(page, button(page, "Yes, drop it"));
  await expect(page.getByText("Dropped.", { exact: true })).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await box(other, rest).focus();
  await other.keyboard.press("Space");
  await expect(other.getByText(/was already dropped/)).toBeVisible();
  await other.unroute("**/api/cook-sessions");
  await press(other, button(other, "Cooking now"));
  await expect(other.getByText(/Nothing is being cooked/)).toBeVisible();

  const after = await changes(page);
  expect(after).toEqual(revised);
  expect(after.stock).toEqual(before.stock);
  // Cooking sends nothing but previews and its own progress.
  expect([...new Set(sent)].sort()).toEqual([
    "/api/cook-sessions",
    "/api/cook-sessions/:id",
    "/api/cook-sessions/:id/abandon",
    "/api/meals/preview",
    "/api/meals/review",
  ]);
  await other.context().close();
});

onEachDevice(() => {
  test("a saved cooking plan is reviewed, cooked and abandoned by touch", async ({
    page,
  }) => {
    await register(page);
    await make(page, mash);
    await page.reload();
    await openLibrary(page, tap);
    await button(page, "Mash").tap();
    await recipeLoaded(page);
    const section = await openChoices(page, tap);
    await deeper(section, /More$/).tap();
    await section.getByRole("textbox", { name: "Exact multiplier" }).fill("2");
    await button(page, "Use this multiplier").tap();
    await expect(
      section.getByText("Nothing is saved, so Cook follows the recipe."),
    ).toBeVisible();
    await saveChoices(section, tap);
    await expect(
      page.getByRole("status").filter({ hasText: "2 batches" }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Ingredients", exact: true }),
    ).toContainText("100 g butter");
    expect(await call<object>(page, "GET", "/cook-sessions")).toMatchObject({
      cook_sessions: [],
    });
    await section.screenshot({
      path: `shots/e07a/choices-touch-${page.viewportSize()!.width}.png`,
    });
    await page.getByRole("button", { name: "Cook", exact: true }).tap();
    await page.getByRole("link", { name: "Checks and timers" }).tap();
    await expect(
      page.getByRole("heading", { name: "Cooking Mash" }),
    ).toBeVisible();

    const line = page.getByText("50 g butter").last();
    await line.tap();
    await expect(box(page, "Ingredient 1 of Mash: 50 g butter")).toBeChecked();
    await expect(page.getByText("Plan: 100 g butter").last()).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(page.viewportSize()!.width);
    await page.screenshot({
      path: `shots/e07a/touch-${page.viewportSize()!.width}.png`,
      fullPage: true,
    });
    await page.getByRole("tab", { name: "Diagram" }).tap();
    await expect(page.getByRole("article", { name: /^Melt/ })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(page.viewportSize()!.width);

    await button(page, "Drop this cook").tap();
    await button(page, "Yes, drop it").tap();
    await expect(page.getByText("Dropped.", { exact: true })).toBeVisible();
    await page.screenshot({
      path: `shots/e07a/dropped-touch-${page.viewportSize()!.width}.png`,
      fullPage: true,
    });
    await button(page, "Back to recipes").tap();
    await expect(page).toHaveURL("/recipes");
  });
});
