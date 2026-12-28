import { expect, type Locator, type Page } from "@playwright/test";
import { scrollTo } from "./cards";
import { button, call, press, seed, tabTo, type Seeded } from "./dinners";
import {
  DEVICES,
  openLibrary,
  register,
  SCREENS,
  storedText,
  tap,
  test,
} from "./fixtures";
import { expectFocusShown, pressEnter } from "./keyboard";
import { fromMenu, recipeLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

type Press = (control: Locator) => Promise<void>;
const click: Press = (control) => control.click();

const shot = (page: Page, name: string) =>
  page.screenshot({ path: `shots/u25-${name}.png` });
const list = (page: Page) =>
  page.getByRole("list", { name: "Recipes", exact: true });
const recipe = (page: Page, name: string) =>
  list(page).getByRole("link", { name, exact: true });
const search = (page: Page) => page.getByRole("searchbox");
const away = (page: Page, name: string) => button(page, "Take away " + name);
/** The sheet of the list, on picking or on changing. */
const picker = (page: Page) =>
  page.getByRole("dialog", { name: "Recipes with the tag…" });
const editor = (page: Page) =>
  page.getByRole("dialog", { name: "Rename or delete tags" });
/** The sheet of a recipe. */
const sheet = (page: Page) =>
  page.getByRole("dialog", { name: "Tags", exact: true });
const inside = (box: Locator, name: string) =>
  box.getByRole("button", { name, exact: true });
/** What the recipe page shows. */
const onPage = (page: Page) =>
  page.getByRole("list", { name: "Tags", exact: true }).getByRole("listitem");

const tag = (page: Page, { id }: Seeded, name: string) =>
  call(page, "POST", `/recipes/${id}/tags`, { name });
const plain = (title: string) => ({
  title,
  ingredients: [{ text: "2 onions" }, { text: "1 cup rice" }],
  steps: [{ text: "Cook it slowly." }],
});

/** Four recipes: with two tags, with one, with another one, and without. */
async function kitchen(page: Page) {
  await register(page, { chef: true });
  const pilaf = await seed(page, { ...plain("Pilaf"), total_minutes: 20 });
  const soup = await seed(page, plain("Onion soup"));
  const cake = await seed(page, plain("Cake"));
  await seed(page, plain("Toast"));
  await tag(page, pilaf, "Weeknight");
  await tag(page, pilaf, "Quick");
  await tag(page, soup, "Weeknight");
  await tag(page, cake, "Festive");
  await openLibrary(page);
  await expect(button(page, "All 4")).toBeVisible();
  return { pilaf, soup, cake };
}
async function pick(page: Page, name: string, act = click) {
  await act(button(page, "Tags…"));
  await act(inside(picker(page), name));
  await expect(picker(page)).toHaveCount(0);
}
async function edit(page: Page, act = click) {
  await act(button(page, "Tags…"));
  await act(inside(picker(page), "Rename or delete tags"));
  await expect(editor(page)).toBeVisible();
}
async function openRecipe(page: Page, { id }: Seeded) {
  await page.goto("/recipes/" + id);
  await recipeLoaded(page);
}

test("tags, foods, search and chips together", async ({ page }) => {
  await kitchen(page);
  const asked: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (/^\/api\/(recipe|tags)/.test(pathname)) asked.push(pathname);
  });
  await pick(page, "Weeknight");
  await expect(button(page, "All 2")).toBeVisible();
  await expect(button(page, "30 min or less 1")).toBeVisible();
  await pick(page, "Quick");
  await expect(button(page, "All 1")).toBeVisible();
  await expect(recipe(page, "Pilaf")).toBeVisible();
  await away(page, "Quick").click();
  await expect(button(page, "All 2")).toBeVisible();
  expect(asked).toEqual(["/api/tags", "/api/tags"]);
  // Found by its steps, so the second list follows too.
  await search(page).fill("slowly");
  await expect(button(page, "All 2")).toBeVisible();
  await search(page).fill("toast");
  await expect(
    page.getByText("No recipe with the tag “Weeknight” matches."),
  ).toBeVisible();
  await button(page, "Clear this tag").click();
  await expect(recipe(page, "Toast")).toBeVisible();
  await expect(search(page)).toHaveValue("toast");
  await expect(button(page, "Tags…")).toBeFocused();
});

test("a tag of only an archived recipe, and a reload", async ({ page }) => {
  const { cake } = await kitchen(page);
  await call(page, "POST", `/recipes/${cake.id}/archive`, {
    base_revision: cake.revision_id,
  });
  await openRecipe(page, cake);
  await expect(onPage(page)).toHaveText(["Festive"]);
  await expect(button(page, /^(Add|Change) tags$/)).toHaveCount(0);
  await expect(page.getByText(/change it or its tags/)).toBeVisible();
  await openLibrary(page);
  await pick(page, "Festive");
  await expect(
    page.getByText(
      "No recipe in this list has the tag “Festive”, but an archived one does.",
    ),
  ).toBeVisible();
  expect(await storedText(page)).not.toContain("Festive");
  await page.reload();
  await expect(button(page, "All 3")).toBeVisible();
  await expect(away(page, "Festive")).toHaveCount(0);
});

test("the tags come with the recipe, and never on paper or in kitchen view", async ({
  page,
}) => {
  const { pilaf } = await kitchen(page);
  let open = () => undefined as void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  // Everything else that the page asks for comes later.
  await page.route("**/api/recipe-summaries/**", async (route) => {
    await opened;
    await route.continue();
  });
  await page.goto("/recipes/" + pilaf.id);
  await expect(onPage(page)).toHaveText(["Quick", "Weeknight"]);
  await expect(button(page, "Change tags")).toBeAttached();
  open();
  await recipeLoaded(page);
  await page.emulateMedia({ media: "print" });
  await expect(onPage(page).first()).toBeHidden();
  await page.emulateMedia({ media: "screen" });
  await expect(onPage(page).first()).toBeVisible();
  await fromMenu(page, "Kitchen view");
  await expect(button(page, "Exit kitchen view")).toBeVisible();
  await expect(onPage(page)).toHaveCount(0);
});

test("words that were not added", async ({ page }) => {
  const { soup, pilaf } = await kitchen(page);
  await openRecipe(page, soup);
  await page.route("**/api/recipes/*/tags", (route) => route.abort());
  await button(page, "Change tags").click();
  await sheet(page).getByLabel("New tag").fill("Rainy day");
  await inside(sheet(page), "Add").click();
  await expect(
    sheet(page).getByText("The server gave no answer."),
  ).toBeVisible();
  await inside(sheet(page), "Close").click();
  await expect(page.getByText("“Rainy day” is not added yet.")).toBeVisible();
  await page.unroute("**/api/recipes/*/tags");
  await page.reload();
  await expect(page.getByText("“Rainy day” is not added yet.")).toBeVisible();
  await button(page, "Change tags").click();
  await inside(sheet(page), "Add").click();
  await expect(sheet(page).getByText("“Rainy day” was added.")).toBeVisible();
  await inside(sheet(page), "Close").click();
  await expect(page.getByText(/is not added yet/)).toHaveCount(0);
  await expect(onPage(page)).toHaveText(["Rainy day", "Weeknight"]);
  // Nothing of it is on another recipe.
  await openRecipe(page, pilaf);
  await button(page, "Change tags").click();
  await expect(sheet(page).getByLabel("New tag")).toHaveValue("");
});

test("an edit that is open elsewhere still saves", async ({ page }) => {
  const { soup } = await kitchen(page);
  await openRecipe(page, soup);
  await button(page, "Change tags").click();
  await inside(sheet(page), "Add Festive").click();
  await expect(sheet(page).getByText("“Festive” was added.")).toBeVisible();
  const { document } = await call<{ document: object }>(
    page,
    "GET",
    "/recipes/" + soup.id,
  );
  // It still starts from the revision of before the tag.
  await call(page, "PUT", "/recipes/" + soup.id, {
    base_revision: soup.revision_id,
    document: { ...document, title: "Better soup" },
  });
  await openRecipe(page, soup);
  await expect(onPage(page)).toHaveText(["Festive", "Weeknight"]);
});

test("a tag that another device changed", async ({ page }) => {
  const { pilaf, cake } = await kitchen(page);
  const { tags } = await call<{
    tags: Array<{ id: string; name: string; version: number }>;
  }>(page, "GET", "/tags");
  const [festive] = tags;
  await edit(page);
  await inside(editor(page), "Rename Festive").click();
  await editor(page).getByRole("textbox").fill("Birthday");
  await inside(editor(page), "Delete Weeknight").click();
  await call(page, "PATCH", "/tags/" + festive.id, {
    version: festive.version,
    name: "Party",
  });
  const question = page.getByRole("dialog", { name: "Delete “Weeknight”?" });
  await expect(
    question.getByText("2 recipes have this tag, archived ones included."),
  ).toBeVisible();
  await tag(page, cake, "Weeknight");
  await inside(question, "Delete it").click();
  await expect(question.getByText(/^3 recipes have this tag/)).toBeVisible();
  await inside(question, "Keep it").click();
  await inside(editor(page), "Save").click();
  await expect(
    editor(page).getByText("It is “Party” now. Press Save again"),
  ).toBeVisible();
  await expect(editor(page).getByRole("textbox")).toHaveValue("Birthday");
  await inside(editor(page), "Save").click();
  await expect(
    editor(page).getByText("“Party” is “Birthday” now."),
  ).toBeVisible();
  await openRecipe(page, pilaf);
  await expect(onPage(page)).toHaveText(["Quick", "Weeknight"]);
});

test.describe("every size, light and dark", () => {
  // One test for each width, as all of them take a minute on the runner.
  for (const [device, { width, height }] of Object.entries(DEVICES))
    for (const size of width === 390 ? [100, 200] : [100])
      test(`${device} at ${size}%`, async ({ page }) => {
        const { pilaf } = await kitchen(page);
        await page.setViewportSize({ width, height });
        const looks = async (name: string, readable = true) => {
          if (readable) await expectReadable(page);
          for (const colorScheme of ["light", "dark"] as const) {
            await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
            // A picture halfway through a fade shows colors that nobody sees.
            await page.evaluate(() =>
              Promise.all(
                document
                  .getAnimations()
                  .map(({ finished }) => finished.catch(() => undefined)),
              ),
            );
            await expectNoSideways(page);
            await expectTouchable(page);
            const large = size > 100 ? "-large" : "";
            await shot(page, `after-${name}-${width}${large}-${colorScheme}`);
          }
        };
        const grow = () =>
          page.evaluate(
            (size) => (document.documentElement.style.fontSize = size + "%"),
            size,
          );
        await grow();
        await button(page, "Tags…").click();
        await expect(inside(picker(page), "Quick")).toBeVisible();
        await looks("picker");
        await inside(picker(page), "Weeknight").click();
        await expect(button(page, "All 2")).toBeVisible();
        await looks("list");
        await edit(page);
        await inside(editor(page), "Rename Festive").click();
        await editor(page).getByRole("textbox").fill("Birthday");
        await looks("rename");
        await inside(editor(page), "Delete Quick").click();
        await expect(
          page.getByRole("dialog", { name: "Delete “Quick”?" }),
        ).toBeVisible();
        // Axe cannot tell the colors of the sheet under a question. Its own look is that of every one.
        await looks("delete", false);
        await openRecipe(page, pilaf);
        await grow();
        await looks("recipe");
        await button(page, "Change tags").click();
        await expect(inside(sheet(page), "Add Festive")).toBeVisible();
        await looks("sheet");
      });
});

test("twenty tags and long names fit a phone", async ({ page }) => {
  const { soup } = await kitchen(page);
  const long = "Grandmotherssundaydinnerthatneverendsatsix";
  for (let i = 0; i < 18; i++) await tag(page, soup, "Tag number " + i);
  await tag(page, soup, long.slice(0, 40));
  await page.setViewportSize(SCREENS.phone);
  await openRecipe(page, soup);
  const looks = async (name: string) => {
    for (const size of ["200%", ""]) {
      await page.evaluate(
        (size) => (document.documentElement.style.fontSize = size),
        size,
      );
      await expectNoSideways(page);
      await expectReadable(page);
    }
    await expectTouchable(page);
    await shot(page, name + "-390");
  };
  await looks("twenty");
  await button(page, "Change tags").click();
  await expect(
    sheet(page).getByText("That is 20 tags. Take one off before you add"),
  ).toBeVisible();
  await looks("twenty-sheet");
  await inside(sheet(page), "Close").click();
  await openLibrary(page);
  await pick(page, long.slice(0, 40));
  await looks("twenty-list");
  await edit(page);
  await looks("twenty-rename");
});

test("by keyboard", async ({ page }) => {
  const { cake } = await kitchen(page);
  const tags = button(page, "Tags…");
  await press(page, tags);
  await tabTo(page, inside(picker(page), "Weeknight"));
  await pressEnter(inside(picker(page), "Weeknight"));
  await expect(tags).toBeFocused();
  await expectFocusShown(tags);
  await expect(button(page, "All 2")).toBeVisible();
  await press(page, away(page, "Weeknight"));
  await expect(tags).toBeFocused();
  await press(page, tags);
  const change = inside(picker(page), "Rename or delete tags");
  await tabTo(page, change);
  await pressEnter(change);
  await expect(editor(page)).toBeVisible();
  await tabTo(page, inside(editor(page), "Rename Quick"));
  await page.keyboard.press("Enter");
  const box = editor(page).getByRole("textbox");
  await expect(box).toBeFocused();
  await page.keyboard.press("Control+A");
  await page.keyboard.type("weeknight");
  await page.keyboard.press("Enter");
  const joining = page.getByRole("dialog", { name: "Make them one tag?" });
  await tabTo(page, inside(joining, "Make them one"));
  await page.keyboard.press("Enter");
  await expect(
    editor(page).getByText("“Quick” is part of “Weeknight” now."),
  ).toBeVisible();
  await expect(page.locator("body")).not.toBeFocused();
  await tabTo(page, inside(editor(page), "Delete Weeknight"));
  await page.keyboard.press("Enter");
  const deleting = page.getByRole("dialog", { name: "Delete “Weeknight”?" });
  await tabTo(page, inside(deleting, "Delete it"));
  await page.keyboard.press("Enter");
  await expect(
    editor(page).getByText("“Weeknight” was deleted."),
  ).toBeVisible();
  await expect(page.locator("body")).not.toBeFocused();
  await page.keyboard.press("Escape");
  await expect(tags).toBeFocused();

  await openRecipe(page, cake);
  await press(page, button(page, "Change tags"));
  await tabTo(page, sheet(page).getByLabel("New tag"));
  await page.keyboard.type("Baking");
  await page.keyboard.press("Enter");
  await expect(sheet(page).getByText("“Baking” was added.")).toBeVisible();
  await tabTo(page, inside(sheet(page), "Take off Festive"));
  await page.keyboard.press("Enter");
  await expect(sheet(page).getByText("“Festive” was taken off.")).toBeVisible();
  await expect(inside(sheet(page), "Add")).toBeFocused();
  await expectFocusShown(inside(sheet(page), "Add"));
  await page.keyboard.press("Escape");
  await expect(button(page, "Change tags")).toBeFocused();
});

for (const width of [390, 402])
  test.describe(`by touch at ${width} px`, () => {
    test.use({
      viewport: { width, height: width === 402 ? 874 : 844 },
      hasTouch: true,
      isMobile: true,
    });

    test("tags a recipe", async ({ page }) => {
      const { soup } = await kitchen(page);
      await recipe(page, "Onion soup").tap();
      await recipeLoaded(page);
      await button(page, "Change tags").tap();
      const box = sheet(page).getByLabel("New tag");
      await expect(box).toHaveJSProperty("type", "text");
      await box.tap();
      await page.keyboard.type("Rainy day");
      await shot(page, `touch-typing-${width}`);
      await page.keyboard.press("Enter");
      await expect(
        sheet(page).getByText("“Rainy day” was added."),
      ).toBeVisible();
      await inside(sheet(page), "Add Festive").tap();
      await expect(sheet(page).getByText("“Festive” was added.")).toBeVisible();
      await shot(page, `touch-sheet-${width}`);
      await inside(sheet(page), "Take off Weeknight").tap();
      await expect(
        sheet(page).getByText("“Weeknight” was taken off."),
      ).toBeVisible();
      await inside(sheet(page), "Close").tap();
      await expect(onPage(page)).toHaveText(["Festive", "Rainy day"]);
      await openRecipe(page, soup);
      await expect(onPage(page)).toHaveText(["Festive", "Rainy day"]);
    });

    test("picks two, opens a recipe and comes back", async ({ page }) => {
      // A card under the pointer lifts, which is not what is measured.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await kitchen(page);
      for (let i = 0; i < 16; i++) {
        const made = await seed(
          page,
          plain("Rice bowl " + String(i).padStart(2, "0")),
        );
        await tag(page, made, "Weeknight");
        await tag(page, made, "Quick");
      }
      await openLibrary(page, tap);
      await pick(page, "Weeknight", tap);
      await expect(button(page, "All 18")).toBeVisible();
      await pick(page, "Quick", tap);
      await expect(button(page, "All 17")).toBeVisible();
      const middle = recipe(page, "Rice bowl 10");
      await scrollTo(page, middle);
      await middle.evaluate((link) => link.scrollIntoView({ block: "center" }));
      const top = async () => Math.round((await middle.boundingBox())!.y);
      let before = NaN;
      await expect(async () => {
        const last = before;
        before = await top();
        expect(before).toBe(last);
      }).toPass();
      await middle.tap();
      await recipeLoaded(page);
      await page.goBack();
      await expect(middle).toBeVisible();
      await expect
        .poll(async () => Math.abs((await top()) - before))
        .toBeLessThan(3);
      await expect(button(page, "All 17")).toBeAttached();
      await away(page, "Quick").tap();
      await expect(button(page, "All 18")).toBeVisible();
    });

    test("renames a tag, joins two and deletes one", async ({ page }) => {
      await kitchen(page);
      await pick(page, "Quick", tap);
      await edit(page, tap);
      await inside(editor(page), "Rename Festive").tap();
      const box = editor(page).getByRole("textbox");
      await box.fill("Birthday");
      await page.keyboard.press("Enter");
      await expect(
        editor(page).getByText("“Festive” is “Birthday” now."),
      ).toBeVisible();
      await inside(editor(page), "Rename Quick").tap();
      await box.fill("WEEKNIGHT");
      await inside(editor(page), "Save").tap();
      await inside(
        page.getByRole("dialog", { name: "Make them one tag?" }),
        "Make them one",
      ).tap();
      await expect(
        editor(page).getByText("“Quick” is part of “Weeknight” now."),
      ).toBeVisible();
      await inside(editor(page), "Close").tap();
      await expect(away(page, "Weeknight")).toBeVisible();
      await expect(button(page, "All 2")).toBeVisible();
      await edit(page, tap);
      await inside(editor(page), "Delete Weeknight").tap();
      await inside(
        page.getByRole("dialog", { name: "Delete “Weeknight”?" }),
        "Delete it",
      ).tap();
      await expect(
        editor(page).getByText("“Weeknight” was deleted."),
      ).toBeVisible();
      await inside(editor(page), "Close").tap();
      await expect(button(page, "All 4")).toBeVisible();
      await expect(away(page, "Weeknight")).toHaveCount(0);
    });
  });
