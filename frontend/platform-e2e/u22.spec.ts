import { expect, type Locator, type Page } from "@playwright/test";
import { cook } from "./cooking";
import { curry, makeRecipe } from "./curry";
import { call, chain, butter, seed } from "./dinners";
import { openLibrary, place, register, SCREENS, tap, test } from "./fixtures";
import { fromMenu, openLine, recipeLoaded } from "./loaded";

// The app on an iPhone (U22). These run in Chromium and in WebKit, the engine of Safari.
// See “In WebKit” in docs/platform/testing.md.

const button = (part: Page | Locator, name: string | RegExp) =>
  part.getByRole("button", { name, exact: typeof name === "string" });
const popup = (page: Page, name: string | RegExp) =>
  page.getByRole("dialog", { name });

/** The library, then a long recipe that is scrolled down. Its address comes back. */
async function reading(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await register(page, { chef: true });
  await makeRecipe(page, curry());
  await openLibrary(page);
  await page.getByRole("link", { name: "Weeknight chicken curry" }).click();
  await recipeLoaded(page);
  await page.evaluate(() => window.scrollTo(0, 400));
  return page.url();
}
/** Where the page is, and how many popups the history and the screen have. */
const standing = (page: Page) =>
  page.evaluate(() => ({
    address: window.location.href,
    scroll: Math.round(window.scrollY),
    entry: !!(window.history.state as { over?: boolean } | null)?.over,
    // A message has that role too.
    popups: document.querySelectorAll("[role=dialog][data-ui] h2").length,
  }));
/** Waits until the history has caught up with what is open. */
const settled = (page: Page, popups: number) =>
  expect
    .poll(async () => {
      const now = await standing(page);
      return [now.popups, now.entry];
    })
    .toEqual([popups, popups > 0]);
/** Two presses in a row, faster than a hand. */
const both = (page: Page, first: Locator, second: Locator, apart: number) =>
  Promise.all([first.elementHandle(), second.elementHandle()]).then((pair) =>
    page.evaluate(
      async ([one, other, apart]) => {
        (one as HTMLElement).click();
        if (apart) await new Promise((over) => setTimeout(over, apart));
        (other as HTMLElement).click();
      },
      [...pair, apart] as const,
    ),
  );
const CLOVES = "3 cloves garlic, minced";
const ONION = "1 yellow onion, diced";
const inPage = (page: Page, words: string) =>
  page.locator("main button").filter({ hasText: words }).first();

/** A photo that is chosen and not saved, in “Change picture”. */
async function unsavedPhoto(page: Page) {
  await fromMenu(page, "Change picture");
  const sheet = popup(page, "Change picture");
  await sheet.locator("input[type=file]:not([capture])").setInputFiles({
    ...{ name: "soup.jpg", mimeType: "image/jpeg" },
    buffer: await photo(page, 1600, 1200),
  });
  await expect(sheet.getByRole("application")).toBeVisible();
  return sheet;
}
/** A JPEG that the browser draws: coloured stripes, so that nothing is empty. */
const photo = async (page: Page, width: number, height: number) =>
  Buffer.from(
    await page.evaluate(
      ([width, height]) => {
        const canvas = document.createElement("canvas");
        Object.assign(canvas, { width, height });
        const pen = canvas.getContext("2d")!;
        ["#a33", "#3a3", "#33a", "#aa3"].forEach((color, i) => {
          pen.fillStyle = color;
          pen.fillRect((width / 4) * i, 0, width / 4, height);
        });
        return canvas.toDataURL("image/jpeg", 0.9).split(",")[1];
      },
      [width, height],
    ),
    "base64",
  );

test.describe("Back", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true });

  test("Back closes what is on top", async ({ page }) => {
    const address = await reading(page);
    const writes: string[] = [];
    page.on("request", (sent) => {
      // Reading a line asks with a body, and saves nothing.
      if (!["GET", "POST"].includes(sent.method())) writes.push(sent.url());
    });
    for (const line of [CLOVES, ONION]) {
      const before = await standing(page);
      await openLine(page, line);
      await settled(page, 1);
      await page.goBack();
      await settled(page, 0);
      expect(await standing(page)).toEqual(before);
      await expect(inPage(page, line)).toBeFocused();
    }
    // One that was closed in another way leaves nothing behind.
    await openLine(page, CLOVES);
    await page.keyboard.press("Escape");
    await settled(page, 0);
    await page.goBack();
    await expect(page).toHaveURL(/\/recipes$/);
    expect(writes).toEqual([]);
    await page.goForward();
    await expect(page).toHaveURL(address);
    // Forward finds the entry of what was closed, and stays here.
    await recipeLoaded(page);
    await page.evaluate(() => window.history.forward());
    await settled(page, 0);
    await page.goBack();
    await expect(page).toHaveURL(/\/recipes$/);
  });

  test("a link out of a sheet", async ({ page }) => {
    const address = await reading(page);
    const stock = place(page, "Stock");
    // Pressed while the sheet is open, right after it closed, and while its entry goes.
    for (const [closes, apart] of [
      [false, 0],
      [true, 0],
      [true, 4],
      [true, 40],
    ] as const) {
      const sheet = await openLine(page, CLOVES);
      await settled(page, 1);
      await both(
        page,
        closes ? button(sheet, "Close") : sheet,
        page.locator("a[href='/stock']"),
        apart,
      );
      await expect(stock).toHaveAttribute("aria-current", "page");
      await settled(page, 0);
      await page.goBack();
      await expect(page).toHaveURL(address);
      await recipeLoaded(page);
      await settled(page, 0);
      await page.goBack();
      await expect(page).toHaveURL(/\/recipes$/);
      await expect(button(page, "New recipe")).toBeVisible();
      await page.goForward();
      await recipeLoaded(page);
    }
  });

  test("one sheet after another", async ({ page }) => {
    const address = await reading(page);
    const { scroll } = await standing(page);
    for (const apart of [0, 2, 4, 8, 16, 40]) {
      const sheet = await openLine(page, CLOVES);
      await settled(page, 1);
      await both(page, button(sheet, "Close"), inPage(page, ONION), apart);
      await expect(popup(page, ONION)).toBeVisible();
      await expect(popup(page, CLOVES)).toHaveCount(0);
      await settled(page, 1);
      expect((await standing(page)).scroll).toBe(scroll);
      await page.goBack();
      await settled(page, 0);
      expect(await standing(page)).toMatchObject({ address, scroll });
    }
    await page.goBack();
    await expect(page).toHaveURL(/\/recipes$/);
  });

  test("the reader's place outlives the entry of a sheet", async ({ page }) => {
    await reading(page);
    await openLine(page, CLOVES);
    await settled(page, 1);
    // The page corrects its scroll while the sheet is open, and closing must not undo that.
    await page.evaluate(() => window.scrollTo(0, 450));
    await page.goBack();
    await settled(page, 0);
    expect((await standing(page)).scroll).toBe(450);
    await openLine(page, CLOVES);
    await settled(page, 1);
    await page.evaluate(() => window.scrollTo(0, 500));
    await page.keyboard.press("Escape");
    await settled(page, 0);
    expect((await standing(page)).scroll).toBe(500);
  });

  test("Back twice with an unsaved photo", async ({ page }) => {
    const address = await reading(page);
    const sheet = await unsavedPhoto(page);
    const asks = popup(page, "Close without saving?");
    const { scroll } = await standing(page);
    await page.goBack();
    await expect(asks).toBeVisible();
    await settled(page, 2);
    await page.goBack();
    await expect(asks).toHaveCount(0);
    await settled(page, 1);
    // As fast as two swipes can be. The first opens the question, and the second takes it away.
    await page.evaluate(async () => {
      window.history.back();
      await new Promise((over) => setTimeout(over, 50));
      window.history.back();
    });
    await expect(asks).toHaveCount(0);
    await settled(page, 1);
    await expect(sheet.getByRole("application")).toBeVisible();
    expect(await standing(page)).toMatchObject({ address, scroll });
    await page.goBack();
    await button(asks, "Close without saving").click();
    await settled(page, 0);
    await page.goBack();
    await expect(page).toHaveURL(/\/recipes$/);
  });

  test("a busy sheet takes the next Back", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await register(page, { chef: true });
    const made = await withOldList(page);
    await page.goto("/recipes/" + made.id);
    await recipeLoaded(page);
    await fromMenu(page, "History");
    const address = page.url();
    // This question has a button of its own, and does not close while it works.
    let answer = () => undefined as void;
    const held = new Promise<void>((over) => (answer = over));
    await page.route("**/groceries/*", async (route) => {
      await held;
      await route.fallback();
    });
    await button(page, /^Remove the old list/).click();
    const asks = popup(page, "Remove this old grocery list?");
    await button(asks, "Remove the old list").click();
    await expect(button(asks, "Removing…")).toBeVisible();
    for (let i = 0; i < 2; i++) {
      await page.goBack();
      await settled(page, 1);
      await expect(page).toHaveURL(address);
    }
    answer();
    await settled(page, 0);
    await expect(page.getByText("In the way")).toHaveCount(0);

    // Then the recipe goes, with both of its pages.
    await button(page, "Close message").click();
    await page.getByLabel("I know that this cannot be undone").check();
    await button(page, "Remove for good").click();
    await expect(page.getByText("“Lemon cake” was removed")).toBeVisible();
    await expect(page).toHaveURL(/\/recipes$/);
    await expect(button(page, "New recipe")).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("main")).not.toContainText("Lemon cake");
    expect(page.url()).not.toContain(made.id);
  });

  test("Back after a reload", async ({ page }) => {
    const address = await reading(page);
    await openLine(page, CLOVES);
    await settled(page, 1);
    await page.reload();
    await recipeLoaded(page);
    await page.goBack();
    await expect(page).toHaveURL(/\/recipes$/);

    // A sheet that opens again by itself takes the first Back.
    await page.goForward();
    await expect(page).toHaveURL(address);
    await recipeLoaded(page);
    await place(page, "Meals").click();
    await button(page, "Add to today").click();
    const sheet = popup(page, "Add to today");
    await sheet.getByText("Weeknight chicken curry").click();
    await settled(page, 1);
    await page.reload();
    await expect(sheet).toBeVisible();
    await settled(page, 1);
    await page.goBack();
    await settled(page, 0);
    await expect(page).toHaveURL(/\/meals$/);
    await page.goBack();
    await expect(page).toHaveURL(address);
  });

  test("Back with a menu open", async ({ page }) => {
    await reading(page);
    await button(page, "More actions").click();
    await expect(page.getByRole("menuitem", { name: "Print" })).toBeVisible();
    expect((await standing(page)).entry).toBe(false);
    await page.goBack();
    await expect(page).toHaveURL(/\/recipes$/);
  });

  test("Back by touch", async ({ page }) => {
    const address = await reading(page);
    await cook(page, [chain("Rice", [butter("10")], ["Boil"])]);
    await page.goto(address);
    await recipeLoaded(page);
    const sheet = await openLine(page, CLOVES, tap);
    await tap(button(sheet, "Close"));
    await settled(page, 0);
    await openLine(page, CLOVES, tap);
    await page.goBack();
    await settled(page, 0);
    await expect(page).toHaveURL(address);
  });
});

/** A cake in the archive, with an old grocery list, as `u06b.spec.ts` has it. */
async function withOldList(page: Page) {
  const made = await seed(
    page,
    chain("Lemon cake", [butter("200")], ["Beat the butter"]),
  );
  const path = `/recipes/${made.id}/cooking-plan`;
  type Plan = { version: number; selections: object };
  const plan = await call<Plan>(page, "GET", path);
  const { version } = await call<Plan>(page, "PUT", path, {
    ...{ base_revision: made.revision_id, version: plan.version, scale: "2" },
    ...{ selections: plan.selections, checked: [], component_choices: [] },
  });
  await call(page, "POST", path + "/groceries", { version });
  await call(page, "DELETE", path, { version });
  await call(page, "POST", `/recipes/${made.id}/archive`, {
    base_revision: made.revision_id,
  });
  return made;
}
