import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { expect, type Locator, type Page } from "@playwright/test";
import { press as byKey, focusShows } from "./cooking";
import { BUTTER, call, chain, count, line, seed, type Seeded } from "./dinners";
import {
  devMode,
  place,
  register,
  SCREENS,
  storedText,
  tabToken,
  tap,
  test,
} from "./fixtures";
import { fromMenu, openLine, recipeLoaded, settingsLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

// The recipe page as a cook in chef mode meets it.

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name });
const tab = (page: Page, name: "Recipe" | "Diagram") =>
  page.getByRole("tab", { name });
const ingredients = (page: Page) =>
  page.getByRole("region", { name: "Ingredients" });
const steps = (page: Page) => page.getByRole("region", { name: "Steps" });
const strip = (page: Page) =>
  page.getByRole("region", { name: "What is missing" });
const servings = (page: Page, words: string) =>
  expect(page.getByRole("status").filter({ hasText: words })).toBeVisible();

type Saved = Seeded & { number: number };
type Item = { id: string; name: string; amount: string | null };
const listed = async (page: Page) =>
  (await call<{ items: Item[] }>(page, "GET", "/shopping-list")).items;

const milk = (value: string) =>
  line("milk", `${value} g milk`, value, ["milk", "food:milk"]);
/** Soup for four, with 100 g butter in the first step. */
const soup = (over: object = {}) => ({
  ...chain(
    "Soup",
    [line("butter", "100 g butter", "100", BUTTER), milk("200")],
    ["Melt 100 g butter", "Stir in the milk and simmer for 10 minutes"],
  ),
  servings: 4,
  ...over,
});
const open = async (page: Page, { id }: { id: string }) => {
  await page.goto("/recipes/" + id);
  await recipeLoaded(page);
};
/** Saves the cook's plan for a recipe at a scale, as on another evening. */
async function plan(page: Page, { id }: Seeded, scale: string) {
  type Plan = { revision_id: string; version: number; selections: object };
  const url = `/recipes/${id}/cooking-plan`;
  const now = await call<Plan>(page, "GET", url);
  await call(page, "PUT", url, {
    base_revision: now.revision_id,
    version: now.version,
    scale,
    selections: now.selections,
    checked: [],
    component_choices: [],
  });
  return () => call<Plan & { scale: string }>(page, "GET", url);
}
/** Cooks a recipe once and says something about it. */
async function cooked(page: Page, made: Seeded, note: string) {
  const dish = {
    id: "dish",
    recipe_id: made.id,
    revision_id: made.revision_id,
    factor: "1",
    included: true,
    selections: {},
    component_choices: [],
  };
  const body = { multiplier: "1", dishes: [dish] };
  const { preview_digest } = await call<{ preview_digest: string }>(
    page,
    "POST",
    "/meals/preview",
    body,
  );
  const { id } = await call<{ id: string }>(page, "POST", "/cook-sessions", {
    ...body,
    preview_digest,
  });
  const at = "/cook-sessions/" + id;
  const review = await call<{ id: string }>(
    page,
    "POST",
    at + "/cook-reviews",
    {
      version: 1,
    },
  );
  await call(page, "POST", at + "/complete", {
    ...{ version: 1, review_id: review.id, deduct: false, edits: [] },
    dishes: [{ scope_id: "dish", rating: 5, note }],
  });
}

test("layout on a phone and a desktop", async ({ page }) => {
  await register(page, { chef: true });
  const made = await seed(page, soup());
  for (const [device, viewport] of Object.entries(SCREENS)) {
    await page.setViewportSize(viewport);
    await open(page, made);
    const list = (await ingredients(page).boundingBox())!;
    const text = (await steps(page).boundingBox())!;
    if (device === "desktop") {
      expect(Math.abs(list.y - text.y)).toBeLessThanOrEqual(1);
      expect(list.x + list.width).toBeLessThanOrEqual(text.x);
    } else expect(list.y + list.height).toBeLessThanOrEqual(text.y);
    // The strip comes first, then the ingredients.
    const missing = (await strip(page).boundingBox())!;
    expect(missing.y + missing.height).toBeLessThanOrEqual(list.y);
  }
});

test("a photo fills the side of the top on a desktop", async ({ page }) => {
  await page.setViewportSize(SCREENS.desktop);
  await register(page, { chef: true });
  const made = await seed(page, soup());
  const sent = await page.request.put(`/api/recipes/${made.id}/picture/photo`, {
    data: readFileSync("platform-e2e/images/rotated-photo.jpg"),
    headers: {
      Authorization: "Bearer " + (await tabToken(page)),
      "Content-Type": "image/jpeg",
      "X-Operation-Key": randomUUID(),
      "X-Picture-Version": "0",
    },
  });
  expect(sent.ok(), await sent.text()).toBeTruthy();
  await open(page, made);
  const top = page.locator("article header");
  // 16:9 beside the words, and never wider than 40rem (U05B-A46).
  for (const [width, wide, high] of [
    [768, 338, 190],
    [1280, 563, 317],
    [1920, 640, 360],
  ]) {
    await page.setViewportSize({ width, height: 844 });
    const band = (await top.boundingBox())!;
    const photo = (await top.locator("img").boundingBox())!;
    expect(photo.x + photo.width).toBeCloseTo(width, 0);
    expect(Math.abs(photo.width - wide)).toBeLessThanOrEqual(1);
    expect(Math.abs(photo.height - high)).toBeLessThanOrEqual(1);
    expect(photo.y).toBeCloseTo(band.y, 0);
    expect(band.height).toBeGreaterThanOrEqual(photo.height);
    const [title, more] = await Promise.all(
      [top.getByRole("heading"), button(page, "More actions")].map((each) =>
        each.boundingBox(),
      ),
    );
    expect(title!.x + title!.width).toBeLessThanOrEqual(photo.x);
    expect(more!.x + more!.width).toBeLessThanOrEqual(photo.x);
    await expectNoSideways(page);
  }
});

test("amounts against the real server", async ({ page }) => {
  await register(page, { chef: true });
  const made = await seed(page, {
    title: "Batter",
    servings: 4,
    ingredients: [
      { text: "1 1/2 tsp cumin" },
      { text: "2-3 eggs" },
      { text: "1 cup plus 2 tbsp milk" },
      { text: "1 cup milk or 2 cups cream" },
      { text: "2 glugs milk" },
      { text: "1 lb chicken breast, then 2 cups chicken broth" },
      { text: "1 lb chicken breast, plus 2 cups chicken broth" },
      { text: "100 g butter, plus 200 g butter" },
      { text: "1 cup milk (240 ml)" },
      { text: "1 (14 oz) can black beans" },
      { text: "salt, to taste" },
    ],
    steps: [{ text: "Beat 2 eggs for 25 minutes. Add 1/2 tsp pepper." }],
  });
  await open(page, made);
  const all = ingredients(page).getByRole("listitem");
  const words = () =>
    ingredients(page)
      .getByRole("listitem")
      .getByRole("button")
      .allInnerTexts()
      .then((texts) => texts.map((text) => text.replace(/\s+/g, " ").trim()));
  await expect(all).toHaveCount(11);
  await expect(page.getByText("not scaled")).toHaveCount(0);
  await button(page, "Fewer servings").click();
  await servings(page, "3 servings");
  await expect
    .poll(words)
    .toEqual([
      "1⅛ tsp cumin",
      "1½–2¼ eggs",
      "¾ cup plus 1½ tbsp milk",
      "¾ cup milk or 1½ cups cream",
      "2 glugs milk (not scaled)",
      "¾ lb chicken breast, then 2 cups chicken broth (not scaled)",
      "¾ lb chicken breast, plus 1½ cups chicken broth",
      "75 g butter, plus 150 g butter",
      "¾ cup milk (240 ml) (not scaled)",
      "¾ (14 oz) can black beans",
      "salt, to taste",
    ]);
  await expect(steps(page)).toContainText("Beat 1½ eggs for 25 minutes.");
  await expect(steps(page)).toContainText("Add 1/2 tsp (not scaled) pepper.");
});

test("servings change what is missing", async ({ page }) => {
  await register(page, { chef: true });
  await count(page, "food:butter", "150");
  await count(page, "food:milk", "1000");
  await open(page, await seed(page, soup()));
  await expect(strip(page)).toHaveText("You have everything");
  await expect(button(page, "Add to Shopping")).toHaveCount(0);
  for (let press = 0; press < 4; press++)
    await button(page, "More servings").click();
  await servings(page, "8 servings");
  await expect(strip(page)).toContainText("Missing butter");
  await expect(strip(page)).toContainText("You have the other one");
  const butter = ingredients(page).getByRole("listitem").first();
  await expect(butter).toContainText("200 g butter");
  await expect(butter).toContainText("Missing");
  await expect(steps(page)).toContainText("Melt 200 g butter.");
});

test("opens at the saved plan and says so", async ({ page }) => {
  await register(page, { chef: true });
  const made = await seed(page, soup());
  const saved = await plan(page, made, "2");
  // On a slow machine the page can open before the plan is there, and then keeps its servings.
  await expect(async () => {
    await open(page, made);
    await expect(page.getByText("From your cooking plan.")).toBeVisible();
  }).toPass();
  await servings(page, "8 servings");
  await expect(ingredients(page)).toContainText("200 g butter");
  await button(page, "Back to 4 servings").click();
  await servings(page, "4 servings");
  await expect(ingredients(page)).toContainText("100 g butter");
  await expect(
    page.getByText("Your cooking plan is for 8 servings"),
  ).toBeVisible();
  expect((await saved()).scale).toBe("2");
});

test("cook at the shown servings", async ({ page }) => {
  await register(page, { chef: true });
  await count(page, "food:butter", "500");
  await count(page, "food:milk", "1000");
  await open(page, await seed(page, soup()));
  for (let press = 0; press < 2; press++)
    await button(page, "More servings").click();
  await servings(page, "6 servings");
  await button(page, "Cook").click();
  await expect(page.getByRole("region", { name: "Now cooking" })).toBeVisible();
  const { cook_sessions } = await call<{
    cook_sessions: Array<{ id: string }>;
  }>(page, "GET", "/cook-sessions");
  expect(cook_sessions).toHaveLength(1);
  const started = await call<object>(
    page,
    "GET",
    "/cook-sessions/" + cook_sessions[0].id,
  );
  expect(JSON.stringify(started)).toContain('"3/2"');
});

test("changing servings saves nothing", async ({ page }) => {
  await register(page, { chef: true });
  const made = await seed(page, soup());
  const state = async () => [
    await call<Saved>(page, "GET", "/recipes/" + made.id),
    await call(page, "GET", `/recipes/${made.id}/cooking-plan`),
    await call(page, "GET", "/preferences/recipe-view?recipe_id=" + made.id),
    await listed(page),
  ];
  const before = await state();
  const writes: string[] = [];
  page.on("request", (each) => {
    if (each.method() !== "GET") writes.push(new URL(each.url()).pathname);
  });
  await open(page, made);
  await button(page, "More servings").click();
  await servings(page, "5 servings");
  await tab(page, "Diagram").click();
  await expect(page.getByRole("table")).toBeVisible();
  await tab(page, "Recipe").click();
  await button(page, "Fewer servings").click();
  await servings(page, "4 servings");
  await expect(page.getByText("Amounts are still for")).toHaveCount(0);
  // Both only read.
  const reads = ["/api/meals/preview", "/api/components/review"];
  expect(writes.filter((path) => !reads.includes(path))).toEqual([]);
  expect(await state()).toEqual(before);
});

test("a linked sauce that is not counted", async ({ page }) => {
  await register(page, { chef: true });
  const { id } = await call(page, "POST", "/catalog/foods", {
    name: "Red sauce",
    form: "",
  });
  const sauce = await seed(page, {
    title: "Red sauce",
    ingredients: [line("butter", "80 g butter", "80", BUTTER)],
    steps: [{ text: "Melt it." }],
    outputs: [
      { label: "Sauce", yield: { amount: "400", unit: "g" }, food_id: id },
    ],
  });
  const mode = { scope: "food", target: id, mode: "presence" };
  const { preview_digest } = await call<{ preview_digest: string }>(
    page,
    "POST",
    "/stock/settings/preview",
    mode,
  );
  await call(page, "POST", "/stock/settings", { ...mode, preview_digest });
  await call(page, "POST", "/stock/change", {
    food_id: id,
    action: "recalibrate",
    version: 0,
    presence: "available",
    reason: "Looked",
  });
  const pasta = await seed(page, {
    title: "Pasta",
    servings: 2,
    ingredients: [milk("100")],
    steps: [{ text: "Boil it." }],
    components: [
      {
        label: "sauce",
        recipe_id: sauce.id,
        revision_id: sauce.revision_id,
        output_id: sauce.document.outputs![0].id,
        amount: "100",
        unit: "g",
      },
    ],
  });
  await open(page, pasta);
  const links = page.getByRole("region", {
    name: "Outputs and linked recipes",
  });
  const maybe = "You may have Red sauce, but it is not counted";
  await expect(strip(page)).toContainText(maybe);
  await expect(links).toContainText(maybe);
  await expect(links.getByRole("heading")).toContainText([
    "Linked recipes",
    "100 g of sauce",
  ]);
  // Its own ingredients follow the servings, and are marked there.
  await expect(links.getByRole("listitem")).toHaveText(
    /^20 g butter\s*Not sure$/,
  );
  await button(page, "More servings").click();
  await servings(page, "3 servings");
  await expect(links.getByRole("listitem")).toHaveText(
    /^30 g butter\s*Not sure$/,
  );
  await expect(links).toContainText("150 g of sauce");
});

test("add twice, then undo", async ({ page }) => {
  await register(page, { chef: true });
  const made = await seed(page, {
    title: "Chicken",
    servings: 4,
    ingredients: [
      { text: "1 lb chicken breast, then 2 cups chicken broth" },
      line("butter", "100 g butter", "100", BUTTER),
    ],
    steps: [{ text: "Fry it." }],
  });
  await open(page, made);
  const left = "Not on the list: then 2 cups chicken broth";
  await button(page, "Add to Shopping").click();
  const said = page.locator("p").filter({ hasText: /^Added .*butter/i });
  await expect(said).toContainText(left);
  await expect(strip(page)).toContainText("On the shopping list");
  await expect(strip(page)).toContainText(left);
  await expect(
    ingredients(page).getByRole("listitem").filter({ hasText: "butter" }),
  ).toContainText("Missing");
  const once = await listed(page);
  expect(once.filter(({ name }) => /butter/i.test(name))).toHaveLength(1);
  // After a reload the page does not know, and a second press doubles nothing.
  await page.reload();
  await recipeLoaded(page);
  await button(page, "Add to Shopping").click();
  await expect(page.getByText(/^Already on the list: /)).toBeVisible();
  const amounts = (items: Item[]) =>
    items.map(({ id, name, amount }) => ({ id, name, amount }));
  expect(amounts(await listed(page))).toEqual(amounts(once));
  // Twice the servings change what is there, and Undo gives that back.
  for (let press = 0; press < 4; press++)
    await button(page, "More servings").click();
  await servings(page, "8 servings");
  await expect(button(page, "Add to Shopping")).toBeVisible();
  await button(page, "Add to Shopping").click();
  await expect(page.getByText(/Butter: now 200 g, was 100 g/)).toBeVisible();
  await button(page, "Undo").click();
  await expect(
    page.getByText("The shopping list is as it was before"),
  ).toBeVisible();
  await expect(button(page, "Add to Shopping")).toBeVisible();
  expect(amounts(await listed(page))).toEqual(amounts(once));
});

test("the last note", async ({ page }) => {
  await register(page, { chef: true });
  const made = await seed(page, soup());
  await open(page, made);
  await expect(page.getByText("Last time")).toHaveCount(0);
  await cooked(page, made, "Less salt");
  await open(page, made);
  const note = page.locator("p", { hasText: "Last time" });
  await expect(note).toHaveText("Last time “Less salt”");
  const top = (await note.boundingBox())!;
  expect(top.y).toBeLessThan((await strip(page).boundingBox())!.y);
});

test("the note stays after a save", async ({ page }) => {
  await register(page, { chef: true });
  const made = await seed(page, {
    title: "Soup",
    ingredients: [{ text: "1 cooking onion" }],
    steps: [{ text: "Fry 1 cooking onion." }],
  });
  await cooked(page, made, "Less salt");
  await open(page, made);
  await button(page, "More batches").click();
  await servings(page, "1½ batches");
  const sheet = await openLine(page, "cooking onion");
  await sheet
    .getByRole("button", { name: /^Choose Yellow onion \(fresh\)/ })
    .click();
  await sheet.getByRole("button", { name: "Save Yellow onion" }).click();
  await expect(sheet.getByText("Saved: Yellow onion")).toBeVisible();
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator("p", { hasText: "Last time" })).toHaveText(
    "Last time “Less salt”",
  );
  await expect(steps(page)).toContainText("Fry 1½ cooking onion");
});

test("two people change one recipe", async ({ page }) => {
  await register(page, { chef: true });
  const made = await seed(page, {
    title: "Soup",
    ingredients: [{ text: "1 cooking onion" }],
    steps: [{ text: "Fry it." }],
  });
  await open(page, made);
  const sheet = await openLine(page, "1 cooking onion");
  const pick = sheet.getByRole("button", {
    name: /^Choose Yellow onion \(fresh\)/,
  });
  const approve = sheet.getByRole("button", { name: "Save Yellow onion" });
  await pick.click();
  // Someone else saves the recipe meanwhile.
  await call(page, "PUT", "/recipes/" + made.id, {
    base_revision: made.revision_id,
    document: { ...made.document, title: "Better soup" },
  });
  await approve.click();
  await expect(sheet.getByRole("alert")).toContainText(
    "Someone else changed this recipe",
  );
  await expect(approve).toBeVisible();
  await expect(
    page.getByRole("heading", {
      name: "Better soup",
      level: 1,
      includeHidden: true,
    }),
  ).toBeVisible();
  // “1 cooking” is no amount that Stockpot can read, so their version asks about it too.
  await approve.click();
  await expect(sheet.getByRole("alert")).toHaveCount(0);
  await approve.click();
  await expect(sheet.getByText("Saved: Yellow onion")).toBeVisible();
  const saved = await call<Saved>(page, "GET", "/recipes/" + made.id);
  expect(saved.document.title).toBe("Better soup");
  expect(JSON.stringify(saved.document)).toContain("food:yellow-onion");
});

test("an archived recipe", async ({ page }) => {
  await register(page, { chef: true });
  const made = await seed(page, soup());
  await open(page, made);
  await fromMenu(page, "Archive");
  await page
    .getByRole("dialog", { name: "Archive this recipe?" })
    .getByRole("button", { name: "Archive" })
    .click();
  await expect(page.getByText("This recipe is archived")).toBeVisible();
  await expect(page.getByText(/^Unarchive the recipe first/)).toBeVisible();
  for (const name of [
    "Cook",
    "Fewer servings",
    "More servings",
    "Add to Shopping",
  ])
    await expect(
      page.getByRole("button", { name, exact: true }),
    ).toBeDisabled();
  await expect(ingredients(page)).toContainText("100 g butter");
  await button(page, "More actions").click();
  const item = (name: string) => page.getByRole("menuitem", { name });
  for (const name of ["Edit recipe", "Make a variant"])
    await expect(item(name)).toBeDisabled();
  await expect(item("Archive")).toHaveCount(1);
  await item("Unarchive").click();
  await expect(page.getByText("This recipe is archived")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Cook", exact: true }),
  ).toBeEnabled();
});

test("each tool opens from the menu in chef mode", async ({ page }) => {
  await register(page, { chef: true });
  const made = await seed(page, soup());
  await open(page, made);
  await expect(
    page.getByRole("group", { name: "Change what I use" }),
  ).toHaveCount(0);
  for (const [name, holds] of [
    ["Print", page.getByRole("button", { name: "Print", exact: true })],
    ["Units and measurements", page.getByLabel("Display units")],
    ["How this recipe opens", page.getByText("Your default:")],
  ] as const) {
    await fromMenu(page, name);
    const tool = page.getByRole("group", { name, exact: true });
    await expect(tool).toBeFocused();
    await expect(tool).toBeInViewport();
    await expect(holds.first()).toBeVisible();
    await tool.getByRole("button", { name: "Close" }).click();
    await expect(tool).toHaveCount(0);
    await expect(button(page, "More actions")).toBeFocused();
  }
  await fromMenu(page, "Kitchen view");
  await settingsLoaded(page);
  await expect(button(page, "More actions")).toHaveCount(0);
  await button(page, "Exit kitchen view").click();
  await expect(button(page, "More actions")).toBeFocused();
  await fromMenu(page, "Edit recipe");
  await expect(page).toHaveURL(`/recipes/${made.id}/edit`);
  await page.goBack();
  await recipeLoaded(page);
  await fromMenu(page, "History");
  await expect(page).toHaveURL(`/recipes/${made.id}/history`);
  await page.goBack();
  await recipeLoaded(page);
  // With dev mode the technical ones follow.
  await place(page, "Recipes").click();
  await devMode(page);
  await open(page, made);
  await button(page, "More actions").click();
  for (const name of ["Convert to engineering", "Edit YAML / JSON"])
    await expect(page.getByRole("menuitem", { name })).toBeVisible();
  await page.keyboard.press("Escape");
  await fromMenu(page, "Units and measurements");
  await expect(
    page.getByRole("group", { name: "Units and measurements" }),
  ).toBeFocused();
});

test("the last saved recipe after a reload", async ({ page }) => {
  await register(page, { chef: true });
  const made = await seed(page, soup());
  await plan(page, made, "1/2");
  const url = "/preferences/recipe-view";
  const view = await call<{ version: number }>(
    page,
    "GET",
    `${url}?recipe_id=${made.id}`,
  );
  await call(page, "PATCH", url, {
    version: view.version,
    format: "engineering",
  });
  await open(page, made);
  for (let visit = 0; visit < 2; visit++) {
    await servings(page, "2 servings");
    await expect(tab(page, "Diagram")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("table")).toContainText("50 g butter");
    await page.reload();
    await recipeLoaded(page);
  }
  // Looking at the other tab is not a choice of how the recipe opens.
  await tab(page, "Recipe").click();
  await page.reload();
  await recipeLoaded(page);
  await expect(tab(page, "Diagram")).toHaveAttribute("aria-selected", "true");
});

test("states are told in words", async ({ page }) => {
  await register(page, { chef: true });
  const made = await seed(page, {
    title: "Chicken",
    servings: 4,
    ingredients: [
      { text: "1 lb chicken breast, then 2 cups chicken broth" },
      { text: "2 glugs milk" },
    ],
    steps: [{ text: "Fry it." }],
  });
  await open(page, made);
  const [chicken, glugs] = await ingredients(page).getByRole("listitem").all();
  await expect(chicken).toContainText("Missing");
  await expect(chicken).toContainText("Not sure");
  await expect(glugs).toContainText("Not sure");
  await expect(strip(page)).toContainText("Missing chicken breast");
  await expect(strip(page)).toContainText(
    "Not sure about “1 lb chicken breast, then 2 cups chicken broth” and “2 glugs milk”",
  );
  await button(page, "More servings").click();
  await expect(glugs).toContainText("(not scaled)");
  expect(await storedText(page)).not.toContain("chicken");
});

test("no ID in chef mode", async ({ page }) => {
  await register(page, { chef: true });
  const made = await seed(page, soup());
  await plan(page, made, "2");
  await open(page, made);
  const technical =
    /[0-9a-f]{8}-?[0-9a-f]{4}|food:|temp:|_|\brevision\b|\bversion\b|engineering|traditional|\b[23]\/[23]\b/i;
  const words = () => page.locator("body").innerText();
  expect(await words()).not.toMatch(technical);
  await button(page, "More actions").click();
  // Escape goes to the menu once the focus is in it.
  await expect(page.locator("[role=menu]:focus-within")).toBeVisible();
  expect(await words()).not.toMatch(technical);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await fromMenu(page, "How this recipe opens");
  expect(await words()).not.toMatch(technical);
  await openLine(page, "butter");
  expect(await words()).not.toMatch(technical);
});

// What the page looks like and how it is reached, in each of its states.

const STATES = [
  "page",
  "menu",
  "ingredient",
  "refused",
  "archived",
  "question",
] as const;
async function inState(page: Page, state: (typeof STATES)[number]) {
  await register(page, { chef: true });
  const made = await seed(page, {
    ...soup({ title: "Weeknight butter soup with everything" }),
    ingredients: [
      line("butter", "100 g butter", "100", BUTTER),
      milk("200"),
      { id: "temp:x", text: "1 lb chicken breast, then 2 cups chicken broth" },
    ],
    engineering: undefined,
  });
  await cooked(page, made, "Less salt");
  if (state === "archived")
    await call(page, "POST", `/recipes/${made.id}/archive`, {
      base_revision: made.revision_id,
    });
  await open(page, made);
  if (state === "menu") {
    await button(page, "More actions").click();
    await expect(page.getByRole("menuitem").first()).toBeVisible();
  }
  if (state === "ingredient") await openLine(page, "butter");
  if (state === "question") await fromMenu(page, "Archive");
  if (state === "refused") {
    await page.route("**/api/meals/preview", (route) =>
      route.fulfill({
        status: 422,
        json: { detail: { code: "invalid_request", message: "No." } },
      }),
    );
    await button(page, "Fewer servings").click();
    await expect(
      page.getByText(
        "The amounts for 3 servings could not be worked out. They are still for 4 servings.",
      ),
    ).toBeVisible();
  }
}
const background = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const controls = (part: Page | Locator) =>
  part
    .locator("a, button, input, select, [role=tab], [role=menuitem]")
    .filter({ visible: true });

// One page for all of it, because making it takes longer than a look at it.
for (const state of STATES)
  test(`each look · ${state}`, async ({ page }) => {
    await page.setViewportSize(SCREENS.phone);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await inState(page, state);
    // What lies under an open dialog can be neither reached nor pressed.
    const over = page.locator("[role=dialog], [role=alertdialog]");
    /** What was opened is still open at another size. */
    const stillOpen = async () => {
      await expect(page.getByRole("menu")).toHaveCount(
        state === "menu" ? 1 : 0,
      );
      await expect(over).toHaveCount(
        ["ingredient", "question"].includes(state) ? 1 : 0,
      );
    };
    for (const [device, viewport] of Object.entries(SCREENS))
      await test.step(`contrast, focus, names and target sizes · ${device}`, async () => {
        await page.setViewportSize(viewport);
        await stillOpen();
        await expectReadable(page);
        await expectTouchable(page);
        const all = await controls((await over.count()) ? over : page).all();
        expect(all.length).toBeGreaterThan(0);
        for (const control of all) {
          await expect(control).toHaveAccessibleName(/\S/);
          await control.hover({ force: true });
          // Nothing moves with reduced motion.
          expect(
            await page.evaluate(() => document.getAnimations().length),
          ).toBe(0);
        }
        mkdirSync("shots/u05a/after", { recursive: true });
        const path = (scheme: string) =>
          `shots/u05a/after/${state}${scheme}-${viewport.width}.png`;
        await page.screenshot({ path: path(""), fullPage: true });
        await page.emulateMedia({ colorScheme: "dark" });
        await page.screenshot({ path: path("-dark"), fullPage: true });
        await page.emulateMedia({ colorScheme: "light" });
      });
    if (state === "page")
      await test.step("the page follows the device", async () => {
        await expect.poll(() => background(page)).toBe("rgb(255, 255, 255)");
        await page.emulateMedia({ colorScheme: "dark" });
        await expect.poll(() => background(page)).toBe("rgb(27, 18, 12)");
        await page.emulateMedia({ colorScheme: "light" });
      });
    await test.step("does not scroll sideways", async () => {
      // An open menu finds its new place a moment later.
      const fits = () =>
        expect(() => expectNoSideways(page)).toPass({ timeout: 3000 });
      for (const width of [390, 768, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        await stillOpen();
        await fits();
      }
      await page.setViewportSize(SCREENS.phone);
      await page.addStyleTag({ content: "html { font-size: 200%; }" });
      await fits();
    });
  });

/** Servings, adding, Undo, a line, the diagram and the menu, with one way of pressing. */
async function journey(page: Page, act: (control: Locator) => Promise<void>) {
  await register(page, { chef: true });
  await open(page, await seed(page, soup()));
  await act(button(page, "Fewer servings"));
  await servings(page, "3 servings");
  await expect(ingredients(page)).toContainText("75 g butter");
  await act(button(page, "Add to Shopping"));
  await expect(strip(page)).toContainText("On the shopping list");
  await act(button(page, "Undo"));
  await expect(button(page, "Add to Shopping")).toBeVisible();
  expect(await listed(page)).toEqual([]);
  const butter = ingredients(page).getByRole("button", { name: "butter" });
  await act(butter);
  const sheet = page.getByRole("dialog", { name: "100 g butter" });
  await expect(sheet).toContainText("How much for 3 servings");
  await act(sheet.getByRole("button", { name: "Close" }));
  await expect(sheet).toHaveCount(0);
  await expect(butter).toBeFocused();
}

test("by keyboard", async ({ page }) => {
  await journey(page, (control) => byKey(page, control));
  await tab(page, "Recipe").focus();
  await page.keyboard.press("ArrowRight");
  await expect(tab(page, "Diagram")).toBeFocused();
  expect(await focusShows(page)).toBe(true);
  await expect(page.getByRole("table")).toBeVisible();
  await byKey(page, button(page, "More actions"));
  // The menu takes the focus a moment after it opens. An earlier key only gets that far.
  await expect(
    page.getByRole("menuitem", { name: "Edit recipe" }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Print" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button(page, "More actions")).toBeFocused();
});

test.describe("on a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("by touch", async ({ page }) => {
    await journey(page, tap);
    await tab(page, "Diagram").tap();
    await expect(tab(page, "Diagram")).toHaveAttribute("aria-selected", "true");
    await button(page, "More actions").tap();
    await page.getByRole("menuitem", { name: "Print" }).tap();
    await expect(page.getByRole("group", { name: "Print" })).toBeFocused();
  });
});
