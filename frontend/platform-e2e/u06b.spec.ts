import { expect, type Locator, type Page } from "@playwright/test";
import {
  butter,
  button,
  call,
  chain,
  line,
  press,
  seed,
  type Seeded,
} from "./dinners";
import { register, tap, test } from "./fixtures";
import { fromMenu, openLine, recipeLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import { housemate } from "./shopping";

// Kitchen view, print and the history of a recipe, as a cook in chef mode meets them.

const cake = {
  ...chain(
    "Lemon cake",
    [butter("200"), line("salt", "1 g salt", "1", ["salt", null])],
    ["Beat the butter", "Bake at 180 °C"],
  ),
  servings: 4,
};
const historyOf = (made: Seeded) => `/recipes/${made.id}/history`;
const versions = async (page: Page, made: Seeded) =>
  (
    await call<{ revisions: Array<{ number: number; reason: string }> }>(
      page,
      "GET",
      historyOf(made),
    )
  ).revisions;
/** A cake without a diagram, whose second version has more salt and serves more. */
async function salted(page: Page) {
  const first = await seed(page, { ...cake, engineering: null });
  const [fat, salt] = first.document.ingredients as object[];
  return call(page, "PUT", "/recipes/" + first.id, {
    ...{ base_revision: first.revision_id, reason: "More salt" },
    document: {
      ...{ ...first.document, servings: 6 },
      ingredients: [fat, { ...salt, text: "2 g salt", interpretation: null }],
    },
  });
}
/** A cake in the archive, with an old grocery list. */
async function shelved(page: Page) {
  const made = await seed(page, cake);
  const path = `/recipes/${made.id}/cooking-plan`;
  const plan = await call<{ version: number; selections: object }>(
    page,
    "GET",
    path,
  );
  const { version } = await call<{ version: number }>(page, "PUT", path, {
    ...{ base_revision: made.revision_id, version: plan.version, scale: "2" },
    ...{ selections: plan.selections, checked: [], component_choices: [] },
  });
  await call(page, "POST", path + "/groceries", { version });
  await call(page, "DELETE", path, { version });
  await archive(page, made);
  return made;
}
const archive = (page: Page, made: Seeded) =>
  call(page, "POST", `/recipes/${made.id}/archive`, {
    base_revision: made.revision_id,
  });
async function openHistory(page: Page, made: Seeded) {
  await page.goto(historyOf(made));
  await expect(
    page.getByRole("heading", { name: "Versions", exact: true }),
  ).toBeVisible();
}
const removal = (page: Page) =>
  page.getByRole("region", { name: "Remove for good" });
const settled = (page: Page) =>
  expect(removal(page).getByText("What goes")).toBeVisible();

/** Compares, brings version 1 back and copies it, in one way of pressing. */
async function throughHistory(
  page: Page,
  activate: (control: Locator) => Promise<void>,
) {
  const made = await salted(page);
  await openHistory(page, made);
  const newest = page.getByRole("listitem").filter({ hasText: "Version 2" });
  await expect(newest).toContainText("The recipe now");
  await expect(newest).toContainText("Servings: from 4 to 6");
  await expect(newest).toContainText("“1 g salt” became “2 g salt”");
  await activate(button(page, "Compare"));
  await expect(
    page.getByRole("region", { name: "What changed" }),
  ).toContainText("“1 g salt” became “2 g salt”");

  await activate(button(page, "Bring back version 1"));
  const why = page.getByLabel("Why (optional)");
  await expect(why).toBeVisible();
  await why.fill("Less salt");
  await activate(button(page, "Bring back"));
  await expect(page.getByText("Version 1 is back")).toBeVisible();
  await recipeLoaded(page);
  await expect(page.getByRole("button", { name: "1 g salt" })).toBeVisible();
  expect(
    (await versions(page, made)).map(({ number, reason }) => [number, reason]),
  ).toEqual([
    [3, "Less salt"],
    [2, "More salt"],
    [1, null],
  ]);

  await openHistory(page, made);
  await activate(button(page, "Make a variant from version 2"));
  await page.getByLabel("Its name").fill("Salty cake");
  await activate(button(page, "Make a variant"));
  await expect(page.getByRole("heading", { name: "Salty cake" })).toBeVisible();
  await expect(page.getByRole("button", { name: "2 g salt" })).toBeVisible();
  expect(await versions(page, made)).toHaveLength(3);
}

/** Removes the old list and then the recipe, in one way of pressing. */
async function removed(
  page: Page,
  activate: (control: Locator) => Promise<void>,
) {
  await activate(page.getByRole("button", { name: /^Remove the old list/ }));
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Shopping stays as it is");
  await activate(dialog.getByRole("button", { name: "Remove the old list" }));
  await expect(removal(page).getByText("In the way")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Remove for good" }),
  ).toBeFocused();
  await page.getByLabel("I know that this cannot be undone").check();
  await activate(button(page, "Remove for good"));
  await expect(page.getByText("“Lemon cake” was removed")).toBeVisible();
}

/** A recipe from a web page that changed since. The household changed its salt as well. */
async function salty(page: Page) {
  const draft = await call<{ id: string; draft_id: string }>(
    page,
    "POST",
    "/imports/url",
    { url: "https://recipes.example/conflict?version=1" },
  );
  const { recipe_id } = await call<{ recipe_id: string }>(
    page,
    "POST",
    `/imports/${draft.id}/approve`,
    { draft_id: draft.draft_id },
  );
  const made = await call(page, "GET", "/recipes/" + recipe_id);
  const [salt] = made.document.ingredients as object[];
  await call(page, "PUT", "/recipes/" + recipe_id, {
    ...{ base_revision: made.revision_id, reason: "Household salt" },
    document: {
      ...made.document,
      ingredients: [{ ...salt, text: "Sea salt", interpretation: null }],
    },
  });
  return recipe_id;
}

test("by keyboard", async ({ page }) => {
  await register(page, { chef: true });
  await throughHistory(page, (control) => press(page, control));
});

test.describe("by touch at 390 px", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("by touch at 390 px", async ({ page }) => {
    await register(page, { chef: true });
    await throughHistory(page, tap);
  });
  test("removing by touch at 390 px", async ({ page }) => {
    await register(page, { chef: true });
    await openHistory(page, await shelved(page));
    await removed(page, tap);
  });
  test("the web page by touch at 390 px", async ({ page }) => {
    await register(page, { chef: true });
    const id = await salty(page);
    await page.goto("/recipes/" + id);
    await recipeLoaded(page);
    await fromMenu(page, "Check the web page again");
    await tap(button(page, "Check the web page"));
    const form = page.getByRole("form", { name: "Changes from the web page" });
    await expect(form).toContainText("Kosher salt");
    for (const word of [id, "{", "ingredient_", "incoming"])
      await expect(page.locator("main")).not.toContainText(word);
    await expectReadable(page);
    for (const width of [1280, 768, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expectTouchable(page);
      await expectNoSideways(page);
    }
    await tap(form.getByText("Keep yours").first());
    await tap(button(page, "Apply the changes"));
    await expect(
      page.getByText("The changes are in your recipe, as a new version."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Sea salt" })).toBeVisible();
    await expect(page.getByText("Simmer gently")).toBeVisible();
  });
});

test("an old list is in the way", async ({ page, browser }) => {
  await register(page, { chef: true });
  const made = await shelved(page);
  const bob = await housemate(browser, page);
  await openHistory(bob, made);
  await expect(removal(bob)).toContainText(
    "1 old grocery list of someone else",
  );
  await expect(removal(bob)).toContainText("on this page");
  await expect(
    bob.getByRole("button", { name: /^Remove the old/ }),
  ).toHaveCount(0);
  await bob.context().close();

  await openHistory(page, made);
  await removed(page, (control) => press(page, control));
});

test("removing a recipe for good", async ({ page }) => {
  await register(page, { chef: true });
  const made = await salted(page);
  await archive(page, made);
  await openHistory(page, made);
  await settled(page);
  await expect(removal(page)).toContainText("The recipe with its 2 versions");
  const remove = button(page, "Remove for good");
  await expect(remove).toBeDisabled();
  await page.getByLabel("I know that this cannot be undone").check();
  await press(page, remove);
  await expect(page.getByText("“Lemon cake” was removed")).toBeVisible();
  await expect(page).toHaveURL(/\/recipes$/);
});

test("looking changes nothing", async ({ page }) => {
  await register(page, { chef: true });
  const made = await salted(page);
  await archive(page, made);
  const saves: string[] = [];
  page.on("request", (request) => {
    const read = /\/(purge\/preview|cooking-plan\/preview)$/;
    if (request.method() !== "GET" && !read.test(request.url()))
      saves.push(request.method() + " " + request.url());
  });
  await openHistory(page, made);
  await settled(page);
  await button(page, "Compare").click();
  await expect(
    page.getByRole("region", { name: "What changed" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Lemon cake" }).click();
  await recipeLoaded(page);
  await fromMenu(page, "Print");
  await expect(page.getByLabel("Print format")).toBeVisible();
  expect(saves).toEqual([]);
  expect(await versions(page, made)).toHaveLength(2);
});

/** What the page looks like now, but for the choice of the theme itself. */
const colours = async (page: Page) => {
  // WebKit notices late that a sheet covers the line under the mouse, and its color then fades.
  await page.mouse.move(0, 0);
  return page.evaluate(async () => {
    // A color that still fades to its new value would be measured halfway.
    for (let all; (all = document.getAnimations()).length;)
      await Promise.all(all.map((each) => each.finished.catch(() => {})));
    return [document.body, ...document.body.querySelectorAll("*")]
      .filter(
        (node) =>
          node.checkVisibility() &&
          !node.closest('[role="status"]') &&
          !/^(Same as device|Light|Dark)$/.test(
            node.closest("[aria-pressed]")?.textContent ?? "",
          ),
      )
      .map((node) => {
        const { color, backgroundColor, borderTopColor } =
          getComputedStyle(node);
        return [node.tagName, color, backgroundColor, borderTopColor].join(" ");
      });
  });
};
const BODY = {
  Dark: "rgb(27, 18, 12)",
  Light: "rgb(255, 255, 255)",
};
async function inKitchen(page: Page, made: Seeded, { cooking = false } = {}) {
  await page.goto("/recipes/" + made.id);
  await recipeLoaded(page);
  const now = page.getByRole("region", { name: "Now cooking" });
  if (cooking) {
    await button(page, "Cook").click();
    await expect(now).toContainText("Beat the butter");
  }
  await fromMenu(page, "Kitchen view");
  await page.getByText("Kitchen settings").click();
}
for (const [choice, device] of [
  ["Dark", "light"],
  ["Light", "dark"],
] as const)
  test(`the other theme than the device: ${choice}`, async ({ page }) => {
    await register(page, { chef: true });
    await inKitchen(page, await seed(page, cake), { cooking: true });
    /** The recipe that is cooked now, its diagram and the sheet of an ingredient. */
    const everything = async () => {
      const found = [await colours(page)];
      await page.getByRole("tab", { name: "Diagram" }).click();
      found.push(await colours(page));
      await page.getByRole("tab", { name: "Recipe" }).click();
      const sheet = await openLine(page, "200 g butter");
      found.push(await colours(page));
      await page.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);
      return found;
    };
    await page.emulateMedia({
      colorScheme: choice === "Dark" ? "dark" : "light",
    });
    const body = page.locator("body");
    await expect(body).toHaveCSS("background-color", BODY[choice]);
    const wanted = await everything();
    await page.emulateMedia({ colorScheme: device });
    await button(page, choice).click();
    await expect(page.getByText("Settings saved.")).toBeVisible();
    await expect(body).toHaveCSS("background-color", BODY[choice]);
    expect(await everything()).toEqual(wanted);
  });

test("saved kitchen settings", async ({ page }) => {
  await register(page, { chef: true });
  const made = await seed(page, cake);
  await inKitchen(page, made);
  for (const name of ["Dark", "200%"]) {
    await button(page, name).click();
    await expect(page.getByText("Settings saved.")).toBeVisible();
  }
  await button(page, "Monochrome").click();
  await expect(page.locator("body")).not.toHaveCSS("filter", "none");
  await expect(page.getByText("Settings saved.")).toBeVisible();
  await page.reload();
  await recipeLoaded(page);
  await expect(page.locator("body")).toHaveCSS("background-color", BODY.Light);
  await fromMenu(page, "Kitchen view");
  await expect(page.locator("body")).toHaveCSS("background-color", BODY.Dark);
  await page.getByText("Kitchen settings").click();
  await expect(button(page, "200%")).toHaveAttribute("aria-pressed", "true");
  await button(page, "Exit kitchen view").click();
  await expect(page.locator("body")).toHaveCSS("background-color", BODY.Light);
  await expect(page.locator("body")).toHaveCSS("filter", "none");
  await expect(page.locator("html")).toHaveCSS("font-size", "16px");
});

test("paper stays light", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await register(page, { chef: true });
  await inKitchen(page, await seed(page, cake));
  await button(page, "Dark").click();
  await expect(page.locator("body")).toHaveCSS("background-color", BODY.Dark);
  await page.evaluate(() => dispatchEvent(new Event("beforeprint")));
  await page.emulateMedia({ media: "print", colorScheme: "dark" });
  await expect(page.locator("body")).toHaveCSS("background-color", BODY.Light);
  const title = page.locator("[data-print-sheet] h1");
  await expect(title).toHaveCSS("color", "rgb(0, 0, 0)");
});

test("readable, reachable and not sideways", async ({ page }) => {
  await register(page, { chef: true });
  const made = await shelved(page);
  const look = async () => {
    await expectReadable(page);
    for (const width of [390, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await expectTouchable(page);
      await expectNoSideways(page);
    }
    await page.setViewportSize({ width: 390, height: 844 });
  };
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openHistory(page, made);
  await settled(page);
  await look();
  await page.getByRole("button", { name: /^Remove the old list/ }).click();
  await look();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await button(page, "Unarchive").click();
  await button(page, "Make a variant from version 1").click();
  await look();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.addStyleTag({ content: "html { font-size: 200%; }" });
  await expectNoSideways(page);

  await inKitchen(page, made);
  await look();
  await button(page, "200%").click();
  await expect(page.locator("html")).toHaveCSS("font-size", "32px");
  await expectNoSideways(page);
  await button(page, "100%").click();
  await button(page, "Exit kitchen view").click();
  await fromMenu(page, "Print");
  await expect(page.getByLabel("Print format")).toBeVisible();
  await look();
});

test("no ID in chef mode", async ({ page }) => {
  await register(page, { chef: true });
  const made = await shelved(page);
  const { revision_id } = made;
  await openHistory(page, made);
  await settled(page);
  const said = page.locator("main");
  for (const word of [made.id, revision_id, "food:", "_count", "{", "+00:00"])
    await expect(said).not.toContainText(word);
});
