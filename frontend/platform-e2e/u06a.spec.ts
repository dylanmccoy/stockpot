import { mkdirSync } from "node:fs";
import {
  expect,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import { press as byKey, focusShows } from "./cooking";
import { BUTTER, call, chain, count, line, seed, type Seeded } from "./dinners";
import { devMode, place, register, SCREENS, tap, test } from "./fixtures";
import {
  deeper,
  expectRevision,
  fromMenu,
  openLine,
  recipeLoaded,
} from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

// The sheet of one ingredient as a cook in chef mode meets it.

const ONION = "200 g cooking onion";
const soup = (...lines: Array<string | object>) => ({
  title: "Soup",
  servings: 4,
  ingredients: (lines.length ? lines : [ONION]).map((each) =>
    typeof each === "string" ? { text: each } : each,
  ),
  steps: [{ text: "Fry it." }],
});
const open = async (page: Page, { id }: { id: string }) => {
  await page.goto("/recipes/" + id);
  await recipeLoaded(page);
};
/** Someone new in chef mode, on the page of a recipe that was just made. */
async function start(page: Page, document: object = soup()) {
  await register(page, { chef: true });
  const made = await seed(page, document);
  await open(page, made);
  return made;
}
type Saved = Seeded & { number: number };
const latest = (page: Page, { id }: Seeded) =>
  call<Saved>(page, "GET", "/recipes/" + id);

const button = (part: Page | Locator, name: string | RegExp) =>
  part.getByRole("button", { name });
const food = (sheet: Locator, name: string, text = ONION) =>
  button(sheet, new RegExp(`^Choose ${name}( \\(fresh\\))? for ${text}$`));
const chosen = (sheet: Locator, name: string) =>
  sheet.getByRole("link", { name, exact: true });
const strip = (page: Page) =>
  page.getByRole("region", { name: "What is missing" });
/** Every request that saves something or asks the AI. */
function writes(page: Page) {
  const sent: string[] = [];
  page.on("request", (call) => {
    const { pathname } = new URL(call.url());
    if (call.method() !== "GET" && !/measurements$|preview$/.test(pathname))
      sent.push(call.method() + " " + pathname);
  });
  return sent;
}

test("two presses save a food", async ({ page }) => {
  const made = await start(page);
  await page
    .getByRole("region", { name: "Ingredients" })
    .getByRole("button", { name: ONION })
    .click();
  const sheet = page.getByRole("dialog", { name: ONION });
  await food(sheet, "Yellow onion").click();
  await expect(sheet.getByText("Saved: Yellow onion")).toBeVisible();
  await expect(chosen(sheet, "Yellow onion")).toHaveAttribute(
    "href",
    "/foods/food%3Ayellow-onion",
  );
  expect((await latest(page, made)).number).toBe(2);
  await page.reload();
  await recipeLoaded(page);
  await openLine(page, ONION);
  await expect(chosen(sheet, "Yellow onion")).toBeVisible();
});

test("a chosen food is counted without a reload", async ({ page }) => {
  await register(page, { chef: true });
  await count(page, "food:yellow-onion", "500");
  const made = await seed(page, soup());
  await open(page, made);
  await button(page, "More servings").click();
  await expect(page.getByText("5 servings").first()).toBeVisible();
  await expect(strip(page)).toContainText("Not sure");
  const sheet = await openLine(page, "cooking onion");
  await food(sheet, "Yellow onion").click();
  await expect(sheet.getByText("Saved: Yellow onion")).toBeVisible();
  await expect(
    sheet.getByRole("region", { name: "In your kitchen" }),
  ).toContainText("Yellow onion: 500 g");
  await button(sheet, "Close").click();
  await expect(strip(page)).toContainText("You have everything");
  await expect(page.getByText("5 servings").first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Ingredients" })).toContainText(
    "250 g cooking onion",
  );
});

test("a line left open at import", async ({ page }) => {
  const made = await start(page, soup({ text: ONION, unresolved: true }));
  const sheet = await openLine(page, ONION);
  await expect(sheet).toContainText("Nobody was sure about this line");
  await food(sheet, "Yellow onion").click();
  const question = sheet.getByRole("group", { name: "Save Yellow onion?" });
  await expect(question).toContainText("the line is right");
  expect((await latest(page, made)).number).toBe(1);
  await button(question, "Save Yellow onion").click();
  await expect(sheet.getByText("Saved: Yellow onion")).toBeVisible();
  await expect(sheet).not.toContainText("Nobody was sure");
});

test("another food for a line", async ({ page }) => {
  const made = await start(page);
  const sheet = await openLine(page, ONION);
  await food(sheet, "Yellow onion").click();
  await button(sheet, /^Change food/).click();
  for (const name of ["Yellow onion", "White onion", "Red onion", "Onion"])
    await expect(food(sheet, name)).toBeVisible();
  await food(sheet, "Red onion").click();
  await expect(sheet.getByText("Saved: Red onion")).toBeVisible();
  await expect(chosen(sheet, "Red onion")).toBeVisible();
  expect((await latest(page, made)).number).toBe(3);
});

test("a chosen food stays when the amount is edited", async ({ page }) => {
  const made = await start(page);
  const sheet = await openLine(page, ONION);
  await food(sheet, "Yellow onion").click();
  await expect(sheet.getByText("Saved: Yellow onion")).toBeVisible();
  await button(sheet, "Review ingredient").click();
  await page.getByLabel("Ingredient 1").fill("250 g cooking onion");
  await button(page, "Save recipe").click();
  // The editor has an "Ingredients" list with this line too, so the page has to be back first.
  await recipeLoaded(page);
  const now = await openLine(page, "250 g cooking onion");
  await expect(chosen(now, "Yellow onion")).toBeVisible();
  await expect(now.getByText("250 g · about 8.82 oz")).toBeVisible();
  expect((await latest(page, made)).number).toBe(3);
});

test("a food chosen while the recipe cooks", async ({ page }) => {
  await register(page, { chef: true });
  const made = await seed(page, soup());
  const cook = await call<{ id: string }>(page, "POST", "/cook-sessions", {
    recipe_id: made.id,
    scale: "2",
  });
  const pinned = () =>
    call<{ snapshot: object }>(page, "GET", "/cook-sessions/" + cook.id);
  const { snapshot } = await pinned();
  await open(page, made);
  const sheet = await openLine(page, ONION);
  await expect(sheet).toContainText(
    "so a food you choose here is for the next time",
  );
  await food(sheet, "Yellow onion").click();
  await expect(sheet.getByText("Saved: Yellow onion")).toBeVisible();
  await expect(sheet).toContainText(
    "so a food you choose here is for the next time",
  );
  expect((await latest(page, made)).number).toBe(2);
  expect((await pinned()).snapshot).toEqual(snapshot);
  await button(sheet, "Close").click();
  await expect(
    page.getByText(/^This recipe changed after cooking started/),
  ).toBeVisible();
  // The page keeps the servings of the cook.
  await expect(
    page.getByRole("status").filter({ hasText: /^8 servings$/ }),
  ).toBeVisible();
  // Nobody had read the line before, so only now it follows them.
  await expect(button(page, /^400 g/)).toBeVisible();
});

test("a line with two foods", async ({ page }) => {
  const text = "1 cup cooking onion or 2 cups zaatar";
  await start(page, soup(text));
  const sheet = await openLine(page, text);
  await expect(
    sheet.getByRole("heading", { name: "cooking onion", exact: true }),
  ).toBeVisible();
  await expect(
    sheet.getByRole("heading", { name: "zaatar", exact: true }),
  ).toBeVisible();
  await food(sheet, "Yellow onion", text).click();
  await expect(sheet.getByText("Saved: Yellow onion")).toBeVisible();
  await expect(chosen(sheet, "Yellow onion")).toBeVisible();
  await expect(button(sheet, "Search all foods for zaatar")).toBeVisible();
});

test("Undo, and Undo after someone else's change", async ({ page }) => {
  const made = await start(page);
  const sheet = await openLine(page, ONION);
  await food(sheet, "Yellow onion").click();
  await button(sheet, "Undo").click();
  await expect(sheet.getByText(/^Undone/)).toBeVisible();
  await expect(food(sheet, "Yellow onion")).toBeVisible();
  expect((await latest(page, made)).document).toEqual(made.document);
  await page.reload();
  await recipeLoaded(page);
  await openLine(page, ONION);
  await food(sheet, "Yellow onion").click();
  await expect(sheet.getByText("Saved: Yellow onion")).toBeVisible();
  const now = await latest(page, made);
  await call(page, "PUT", "/recipes/" + made.id, {
    base_revision: now.revision_id,
    document: { ...now.document, title: "Better soup" },
  });
  await button(sheet, "Undo").click();
  await expect(sheet.getByText(/so Undo changed nothing/)).toBeVisible();
  await expect(chosen(sheet, "Yellow onion")).toBeVisible();
  expect((await latest(page, made)).document.title).toBe("Better soup");
});

/** The same person on a second device. */
async function secondDevice(browser: Browser, page: Page, at: string) {
  const state = await page.evaluate(() => ({ ...sessionStorage }));
  const kept = await page.context().storageState();
  const other = await browser.newContext({ storageState: kept });
  await other.addInitScript((all) => {
    for (const [name, value] of Object.entries(all))
      sessionStorage.setItem(name, value as string);
  }, state);
  const second = await other.newPage();
  await second.goto(new URL(at, page.url()).href);
  await recipeLoaded(second);
  return second;
}

test("two people change one recipe", async ({ page, browser }) => {
  const made = await start(page, soup(ONION, "1 cup milk"));
  const second = await secondDevice(browser, page, "/recipes/" + made.id);
  const sheet = await openLine(page, ONION);
  const its = await openLine(second, ONION);
  await expect(food(sheet, "Red onion")).toBeVisible();
  // Another line first: the food stays chosen and goes into the other version.
  await call(page, "PUT", "/recipes/" + made.id, {
    base_revision: made.revision_id,
    document: { ...made.document, title: "Better soup" },
  });
  await food(sheet, "Red onion").click();
  await expect(sheet.getByRole("alert")).toContainText("nothing was saved");
  await button(sheet, "Save Red onion").click();
  await expect(sheet.getByText("Saved: Red onion")).toBeVisible();
  const saved = await latest(page, made);
  expect(saved.document.title).toBe("Better soup");
  expect(saved.number).toBe(3);
  // The same line: the other device is told so and saves nothing.
  await food(its, "White onion").click();
  await expect(
    its.getByText(/^Someone changed this ingredient in the meantime/),
  ).toBeVisible();
  await expect(chosen(its, "Red onion")).toBeVisible();
  expect((await latest(page, made)).number).toBe(3);
  await second.context().close();
});

test("a lost reply", async ({ page }) => {
  const made = await start(page);
  const bodies: Array<{ operation_id: string }> = [];
  await page.route("**/line-food", async (route) => {
    bodies.push(route.request().postDataJSON());
    if (bodies.length > 1) return route.continue();
    await route.fetch();
    await route.abort();
  });
  const sheet = await openLine(page, ONION);
  await food(sheet, "Yellow onion").click();
  await expect(sheet.getByRole("alert")).toContainText("may be saved already");
  await button(sheet, "Save Yellow onion").click();
  await expect(sheet.getByText("Saved: Yellow onion")).toBeVisible();
  expect(bodies[1]).toEqual(bodies[0]);
  expect((await latest(page, made)).number).toBe(2);
});

test("a ranking stays and saves nothing", async ({ page }) => {
  const text = "200 g onion, HOLD";
  const made = await start(page, soup(text));
  const sent = writes(page);
  const sheet = await openLine(page, text);
  await expect(sheet.getByText(/^Ranking sends this line/)).toBeVisible();
  expect(sent).toEqual([]);
  await button(sheet, "Rank with local AI: " + text).click();
  const waits = sheet.getByText("The local AI is looking at it.");
  await expect(waits).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await recipeLoaded(page);
  await openLine(page, text);
  await expect(waits).toBeVisible();
  await button(sheet, "Keep unresolved: " + text).click();
  await expect(waits).toHaveCount(0);
  await expect(food(sheet, "Red onion", text)).toBeEnabled();
  expect((await latest(page, made)).number).toBe(1);
});

test("kitchen view and an archived recipe", async ({ page }) => {
  const made = await start(page, soup(ONION, "1 cup milk"));
  await fromMenu(page, "Kitchen view");
  let sheet = await openLine(page, "1 cup milk");
  await expect(sheet.getByText("1 cup · about 237 ml")).toBeVisible();
  await button(sheet, "Close").click();
  sheet = await openLine(page, ONION);
  const saves = /^(Choose|Change|Save|Undo|Rank|Search|Review)/;
  await expect(sheet.getByText("No food is chosen yet.")).toBeVisible();
  await expect(button(sheet, saves)).toHaveCount(0);
  await button(sheet, "Close").click();
  await button(page, "Exit kitchen view").click();
  await call(page, "POST", `/recipes/${made.id}/archive`, {
    base_revision: made.revision_id,
  });
  await page.reload();
  await recipeLoaded(page);
  sheet = await openLine(page, ONION);
  await expect(sheet.getByText(/^Unarchive the recipe first/)).toBeVisible();
  await expect(button(sheet, "Review ingredient")).toBeDisabled();
  await expect(button(sheet, /^(Choose|Change|Rank|Search)/)).toHaveCount(0);
});

test("units for the servings on the page", async ({ page }) => {
  await start(page, soup(ONION, "1 cup milk", "2 eggs"));
  const onion = await openLine(page, ONION);
  await expect(
    onion.getByText(/^Other units come with its food/),
  ).toBeVisible();
  await food(onion, "Yellow onion").click();
  await expect(onion.getByText("200 g · about 7.05 oz")).toBeVisible();
  await button(onion, "Close").click();
  for (let press = 0; press < 4; press++)
    await button(page, "More servings").click();
  await expect(page.getByText("8 servings").first()).toBeVisible();
  for (const [text, amounts] of [
    ["cooking onion", "400 g · about 14.1 oz"],
    ["milk", "2 cups · about 473 ml"],
    ["eggs", "4"],
  ]) {
    const sheet = await openLine(page, text);
    await expect(sheet.getByText(amounts, { exact: true })).toBeVisible();
    await button(sheet, "Close").click();
    await expect(sheet).toHaveCount(0);
  }
  const sheet = await openLine(page, "milk");
  await sheet.getByLabel("Unit for milk").selectOption("US tbsp");
  await expect(sheet.getByText("32 US tbsp", { exact: true })).toBeVisible();
});

test("an amount that the diagram fixes", async ({ page }) => {
  const document = chain(
    "Soup",
    [line("butter", "100 g butter", "100", BUTTER)],
    ["Melt it"],
  );
  const [action] = (
    document as unknown as {
      engineering: { actions: Array<{ inputs: object[] }> };
    }
  ).engineering.actions;
  Object.assign(action.inputs[0], { scale_mode: "fixed" });
  await start(page, { ...document, servings: 4 });
  for (let press = 0; press < 4; press++)
    await button(page, "More servings").click();
  await expect(page.getByText("8 servings").first()).toBeVisible();
  const sheet = await openLine(page, "100 g butter");
  await expect(sheet.getByText("100 g · about 3.53 oz")).toBeVisible();
});

test("one level deeper", async ({ page }) => {
  await start(page);
  const sheet = await openLine(page, ONION);
  const parts = [
    "How it was worked out",
    "What a save keeps",
    "Check of the wording",
    "Estimates in this household",
  ];
  for (const name of parts)
    await expect(sheet.getByRole("region", { name })).toHaveCount(0);
  await deeper(sheet, /More$/).click();
  for (const name of parts)
    await expect(sheet.getByRole("region", { name })).toBeVisible();
  await expect(sheet.getByLabel("Trust estimated deductions")).toBeVisible();
});

test("units from the menu in both modes", async ({ page }) => {
  const made = await start(page);
  const tool = page.getByRole("group", { name: "Units and measurements" });
  for (const mode of ["chef", "dev"]) {
    if (mode === "dev") {
      await place(page, "Recipes").click();
      await devMode(page);
      await open(page, made);
      await expectRevision(page, 1);
    }
    await expect(page.getByLabel("Display units")).toHaveCount(0);
    await fromMenu(page, "Units and measurements");
    await expect(tool).toBeFocused();
    await expect(page.getByLabel("Display units")).toBeVisible();
    await button(tool, "Close").click();
    await expect(tool).toHaveCount(0);
    await expect(button(page, "More actions")).toBeFocused();
  }
});

test("looking changes nothing", async ({ page }) => {
  const made = await start(page, soup(ONION, "1 cup milk"));
  const sent = writes(page);
  let sheet = await openLine(page, "1 cup milk");
  await sheet.getByLabel("Unit for milk").selectOption("ml");
  await expect(sheet.getByText("about 237 ml", { exact: true })).toBeVisible();
  await button(sheet, "Close").click();
  sheet = await openLine(page, ONION);
  await button(sheet, "Search all foods for cooking onion").click();
  await expect(sheet.getByText("Choose a matching food")).toBeVisible();
  await deeper(sheet, /More$/).click();
  await expect(sheet.getByLabel("Trust estimated deductions")).toBeVisible();
  await button(sheet, "Close").click();
  expect(sent).toEqual([]);
  expect((await latest(page, made)).number).toBe(1);
});

test("no ID in chef mode", async ({ page }) => {
  await start(page, soup("1 cooking onion"));
  const sheet = await openLine(page, "1 cooking onion");
  await deeper(sheet, /More$/).click();
  await expect(sheet.getByLabel("Trust estimated deductions")).toBeVisible();
  await expect(food(sheet, "Yellow onion", "1 cooking onion")).toBeVisible();
  const internal =
    /[0-9a-f]{8}-[0-9a-f]{4}|[0-9a-f]{16}|food:|temp:|_|revision|proposal/i;
  await expect(sheet).not.toContainText(internal);
  await food(sheet, "Yellow onion", "1 cooking onion").click();
  await expect(button(sheet, "Save Yellow onion")).toBeVisible();
  await expect(sheet).not.toContainText(internal);
});

/** Choosing, answering a question, Undo and “More”, with one way of pressing. */
async function journey(page: Page, act: (control: Locator) => Promise<void>) {
  const text = "1 cooking onion";
  await start(page, soup(text));
  await act(
    page
      .getByRole("region", { name: "Ingredients" })
      .getByRole("button", { name: text }),
  );
  const sheet = page.getByRole("dialog", { name: text });
  await act(food(sheet, "Yellow onion", text));
  await act(button(sheet, "Save Yellow onion"));
  await expect(sheet.getByText("Saved: Yellow onion")).toBeVisible();
  await expect(sheet.locator(":focus")).toHaveCount(1);
  await act(button(sheet, "Undo"));
  await expect(sheet.getByText(/^Undone/)).toBeVisible();
  await expect(sheet.locator(":focus")).toHaveCount(1);
  await expect(food(sheet, "Yellow onion", text)).toBeVisible();
  await act(deeper(sheet, /More$/));
  await expect(sheet.getByLabel("Trust estimated deductions")).toBeVisible();
}

test("by keyboard", async ({ page }) => {
  await journey(page, async (control) => {
    await byKey(page, control);
    expect(await focusShows(page)).toBe(true);
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });

  test("by touch at 390 px", ({ page }) => journey(page, tap));
});

const FLOUR = "2 cups flour, sifted twice";
/** Each way that the sheet and the units can look, for the checks below and the pictures. */
const STATES = {
  "1-open": async (page: Page) => {
    await openLine(page, ONION);
  },
  "2-question": async (page: Page) => {
    const text = "1 cooking onion";
    const sheet = await openLine(page, text);
    await food(sheet, "Yellow onion", text).click();
    await expect(button(sheet, "Save Yellow onion")).toBeVisible();
  },
  "3-saved": async (page: Page) => {
    const sheet = await openLine(page, ONION);
    await food(sheet, "Yellow onion").click();
    await expect(chosen(sheet, "Yellow onion")).toBeVisible();
    await expect(sheet.getByText("200 g · about 7.05 oz")).toBeVisible();
    // The sheet hides the page behind it from a screen reader.
    await expect(
      page.getByRole("region", {
        name: "What is missing",
        includeHidden: true,
      }),
    ).toContainText("yellow onion");
  },
  "4-more": async (page: Page) => {
    const sheet = await openLine(page, FLOUR);
    await deeper(sheet, /More$/).click();
    await expect(sheet.getByLabel("Trust estimated deductions")).toBeVisible();
    await expect(button(sheet, /^Review with local AI/)).toBeVisible();
    await deeper(sheet, /More$/).evaluate((node) => node.scrollIntoView());
  },
  "5-whole-recipe": async (page: Page) => {
    await fromMenu(page, "Units and measurements");
    await button(page, "Update measurements").click();
    await expect(page.getByLabel(/^Unit for/).first()).toBeVisible();
    await deeper(page, "More settings").click();
    await deeper(page, "Food measurement evidence").click();
    await expect(page.getByText("Nothing is recorded yet.")).toBeVisible();
  },
};
const settled = async (page: Page) => {
  await expect(page.getByText(/^(Loading|Looking up|Working out)/)).toHaveCount(
    0,
  );
};

// One page for all of it, because making it takes longer than a look at it.
for (const [state, show] of Object.entries(STATES))
  test(`each look · ${state}`, async ({ page }) => {
    await page.setViewportSize(SCREENS.phone);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await start(page, soup(ONION, "1 cooking onion", "1 cup milk", FLOUR));
    await show(page);
    await settled(page);
    const whole = state === "5-whole-recipe";
    const sheet = page.getByRole("dialog");
    for (const [device, viewport] of Object.entries(SCREENS))
      await test.step(`readable, reachable and not sideways · ${device}`, async () => {
        await page.setViewportSize(viewport);
        // What was opened is still open at another size.
        await expect(sheet).toHaveCount(whole ? 0 : 1);
        await expectReadable(page);
        await expectTouchable(page);
        const controls = await (whole ? page.locator("main") : sheet)
          .locator("a, button, input, select, summary")
          .filter({ visible: true })
          .all();
        expect(controls.length).toBeGreaterThan(0);
        for (const control of controls.slice(0, 40))
          await expect(control).toHaveAccessibleName(/\S/);
        // Nothing moves with reduced motion.
        expect(await page.evaluate(() => document.getAnimations().length)).toBe(
          0,
        );
        mkdirSync("shots/u06a/after", { recursive: true });
        for (const scheme of ["dark", "light"] as const) {
          await page.emulateMedia({ colorScheme: scheme });
          await page.screenshot({
            path: `shots/u06a/after/${state}-${viewport.width}-${scheme}.png`,
            fullPage: whole,
          });
        }
      });
    await test.step("does not scroll sideways", async () => {
      /** Neither the page nor the sheet over it. */
      const fits = () =>
        expect(async () => {
          await expectNoSideways(page);
          const over = await page
            .locator("[role=dialog]")
            .evaluateAll((all) =>
              all.filter((each) => each.scrollWidth > each.clientWidth),
            );
          expect(over).toHaveLength(0);
        }).toPass({ timeout: 3000 });
      for (const width of [390, 768, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        await fits();
      }
      await page.setViewportSize(SCREENS.phone);
      await page.addStyleTag({ content: "html { font-size: 200%; }" });
      await fits();
    });
  });
