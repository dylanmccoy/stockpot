import { expect, type Locator, type Page, type Route } from "@playwright/test";
import { call, press, twoDevices } from "./cooking";
import { tabTo } from "./dinners";
import { DEVICES, register, SCREENS, tap, test } from "./fixtures";
import { imported } from "./imports";
import { expectFocusShown } from "./keyboard";
import { fromMenu, openChoices, recipeLoaded, saveChoices } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import { counted, level } from "./pantry";
import { savedPasta } from "./pasta";
import { housemate } from "./shopping";
import { plan } from "./week";

// What could mislead a cook (U21). Pasta serves 4 and takes “100 g butter or olive oil”, “2 eggs”
// and “1 tbsp parsley (optional)”. See pasta.ts.

const button = (part: Page | Locator, name: string | RegExp) =>
  part.getByRole("button", { name });
const chip = (page: Page, food: string) =>
  page.getByRole("button", { name: food, exact: true });
const KEEPS = "This cook keeps its choices. Amounts can be changed at Finish";
const ONLY_BUTTER =
  "This cook uses butter, as the recipe is written, and not your saved choices.";
const NOT_ALL = "This cook does not use all of your saved choices.";
const UNREAD =
  "What this cook uses is not loaded yet, so the amounts here can differ.";
const large = (page: Page) =>
  page.evaluate(() =>
    document.documentElement.style.setProperty("font-size", "200%"),
  );

/** Someone in chef mode with everything for Pasta in stock. */
async function kitchen(page: Page) {
  await register(page, { chef: true });
  return stocked(page);
}
/** The same for someone who is signed in. */
async function stocked(page: Page) {
  await counted(page, "food:butter", "500");
  await counted(page, "food:olive-oil", "500");
  await counted(page, "food:egg", "6", "unit");
  await level(page, "food:parsley", "full");
  return savedPasta(page, { linked: false });
}
const open = async (page: Page, { id }: { id: string }) => {
  await page.goto("/recipes/" + id);
  await recipeLoaded(page);
};
/** Saves olive oil instead of butter for the recipe on the page. */
async function saveOil(page: Page) {
  const section = await openChoices(page);
  await openFat(section);
  await section.getByRole("radio", { name: /^olive oil/ }).click();
  await saveChoices(section);
}
async function openFat(section: Locator) {
  const fat = button(section, /^(butter|olive oil|ghee) /);
  if ((await fat.getAttribute("aria-expanded")) !== "true") await fat.click();
}
/** What the page of the recipe says beside its servings about a cook. */
const about = (page: Page) =>
  page.getByRole("status").filter({ hasText: KEEPS });
type Session = { id: string };
const cooks = async (page: Page) =>
  (await call<{ cook_sessions: Session[] }>(page, "GET", "/cook-sessions"))
    .cook_sessions;

/** Holds each request there without an answer until `release`, which lets the later ones through too. */
async function hold(page: Page, path: string, method: string) {
  const held: Route[] = [];
  let holding = true;
  await page.route(path, (route) => {
    if (!holding || route.request().method() !== method)
      return route.fallback();
    held.push(route);
  });
  return {
    held,
    release: async () => {
      holding = false;
      // The page may have given one up.
      for (const route of held) await route.fallback().catch(() => undefined);
    },
  };
}

const FACES = ["Clean plates", "It was fine", "Not again"];
const STILL = "Still being worked out";
const note = (page: Page) => page.getByLabel(/^Note for next time/);
const row = (page: Page) =>
  page.locator("summary").filter({ hasText: "run out?" });
const done = (page: Page) => button(page, /^Done$/);
/** The finish page of a cook of Pasta, whose review waits and whose clock stands still. */
async function finishing(page: Page, text: "100%" | "200%" = "100%") {
  await page.setViewportSize(SCREENS.phone);
  const made = await kitchen(page);
  const { id } = await call(page, "POST", "/cook-sessions", {
    ...{ recipe_id: made.id, scale: "1" },
  });
  const review = await hold(page, "**/cook-reviews", "POST");
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.goto(`/cooking/${id}/finish`);
  if (text === "200%") {
    await large(page);
    // Tall enough for every control to be on the screen.
    await page.setViewportSize({ width: 390, height: 3000 });
  }
  await expect(button(page, /^Clean plates/)).toBeVisible();
  await expect.poll(() => review.held.length).toBe(1);
  return review;
}
/** Where each control of the page is that can be pressed, by its name. */
const places = (page: Page) =>
  page
    .getByRole("main")
    .locator("a[href], button, input, summary")
    .evaluateAll((controls) =>
      Object.fromEntries(
        controls
          .filter(
            (control) =>
              control.checkVisibility() &&
              !control.closest("fieldset:disabled") &&
              !control.matches("[aria-disabled=true], :disabled"),
          )
          .map((control) => {
            const { x, y, width, height } = control.getBoundingClientRect();
            const label = (control as HTMLInputElement).labels?.[0];
            const name =
              control.getAttribute("aria-label") ||
              (control as HTMLElement).innerText ||
              label?.innerText ||
              control.tagName;
            return [name, { x, y, width, height }];
          }),
      ),
    );
type Place = { x: number; y: number; width: number; height: number };
const over = (a: Place, b: Place) =>
  a.x < b.x + b.width - 1 &&
  b.x < a.x + a.width - 1 &&
  a.y < b.y + b.height - 1 &&
  b.y < a.y + a.height - 1;

test("a review after 1 second moves no control", async ({ page }) => {
  const { release } = await finishing(page);
  await page.clock.runFor(1000);
  const before = await places(page);
  expect(Object.keys(before)).toHaveLength(FACES.length);
  await expect(page.getByRole("main")).toContainText(
    "Working out what leaves stock…",
  );
  await release();
  await expect(chip(page, "Parsley")).toBeVisible();
  await expect(note(page)).toBeVisible();
  expect(await places(page)).toMatchObject(before);
});

for (const text of ["100%", "200%"] as const)
  test(`a review after 5 seconds puts no food under a finger, with ${text} text`, async ({
    page,
  }) => {
    const { release } = await finishing(page, text);
    await page.clock.runFor(5000);
    await expect(done(page)).toHaveAccessibleDescription(/until it is known/);
    const summary = row(page);
    await expect(summary).toContainText(STILL, { useInnerText: true });
    await summary.click();
    // A press has to be over before the page draws a reply.
    await page.clock.runFor(1000);
    await expect(summary.locator("..")).not.toHaveAttribute("open");
    const before = await places(page);
    const { height } = (await summary.boundingBox())!;
    await release();
    await expect(summary).toContainText("Tap to choose", {
      useInnerText: true,
    });
    const after = await places(page);
    expect((await summary.boundingBox())!.height).toBe(height);
    expect(Object.keys(before).some((name) => /^Note/.test(name))).toBe(true);
    const own = (name: string) => FACES.some((face) => name.startsWith(face));
    for (const [name, place] of Object.entries(before))
      if (own(name) || /^(Fewer|More) leftovers|^Note/.test(name))
        expect(after[name], name).toEqual(place);
    // Done can be pressed only where nothing else was.
    for (const [name, place] of Object.entries(before))
      if (after.Done) expect(over(after.Done, place), name).toBe(false);

    // Taps that were aimed before the review came.
    for (const [name, { x, y, width, height }] of Object.entries(before))
      if (own(name) || name.startsWith("Note"))
        await page.mouse.click(x + width / 2, y + height / 2);
    await expect(note(page)).toBeFocused();
    await expect(page.getByRole("main")).not.toContainText(/ran out/);
    await expect(summary.locator("..")).not.toHaveAttribute("open");

    await summary.click();
    await expect(chip(page, "Parsley")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await chip(page, "Parsley").click();
    await expect(chip(page, "Parsley")).toHaveAttribute("aria-pressed", "true");
  });

test("words that come with a late review put no Done under a finger", async ({
  page,
}) => {
  const first = await finishing(page);
  await first.release();
  await chip(page, "Parsley").click();
  await page.clock.runFor(1000);
  await expect(chip(page, "Parsley")).toHaveAttribute("aria-pressed", "true");
  await level(page, "food:parsley", "low");
  const review = await hold(page, "**/cook-reviews", "POST");
  await page.reload();
  await expect.poll(() => review.held.length).toBe(1);
  await page.clock.runFor(5000);
  // Low enough for Back to the cook to be on the screen.
  await page.setViewportSize({ width: 390, height: 1200 });
  const { "Back to the cook": back } = await places(page);
  await review.release();
  await expect(page.getByRole("alert")).toContainText(
    "The stock of Parsley changed",
  );
  await page.mouse.click(back!.x + back!.width / 2, back!.y + 4);
  await page.clock.runFor(500);
  await expect(done(page)).toHaveAccessibleDescription(/has just moved/);
  await page.clock.runFor(1000);
  await expect(done(page)).toBeEnabled();
  expect(await cooks(page)).toHaveLength(1);
});

test("a tap that is on its way when the review arrives", async ({ page }) => {
  const { release } = await finishing(page);
  await page.clock.runFor(5000);
  await note(page).scrollIntoViewIfNeeded();
  await note(page).hover();
  await page.mouse.down();
  const answered = page.waitForResponse("**/cook-reviews");
  await release();
  await (await answered).finished();
  await page.mouse.up();
  await page.clock.runFor(1000);
  await expect(row(page)).toContainText("Tap to choose", {
    useInnerText: true,
  });
  await expect(note(page)).toBeFocused();
  await expect(row(page).locator("..")).not.toHaveAttribute("open");
});

test("Cook in Meals beside saved oil", async ({ page, browser }) => {
  const other = await twoDevices(browser, page);
  const made = await stocked(page);
  await open(page, made);
  await saveOil(page);
  await plan(page, 0, { recipe_id: made.id, scale: "1" });
  await page.goto("/meals");
  await button(page, /^Cook Pasta/).click();
  await expect(page).toHaveURL(/\/recipes\//);
  await expect(about(page)).toContainText(ONLY_BUTTER);
  await page.reload();
  await expect(about(page)).toContainText(ONLY_BUTTER);
  await open(other, made);
  await expect(about(other)).toContainText(ONLY_BUTTER);
  await other.context().close();
});

test("a cook that uses the saved choices says nothing", async ({ page }) => {
  const made = await kitchen(page);
  await open(page, made);
  await saveOil(page);
  await button(page, /^Cook$/).click();
  await expect(about(page)).toBeVisible();
  await expect(page.getByRole("main")).toContainText("100 g olive oil");
  await expect(page.getByText(/saved choices/)).toHaveCount(0);
  await expect(page.getByText(UNREAD)).toHaveCount(0);
});

test("the cook of Sam beside the choices of Alice", async ({
  page,
  browser,
}) => {
  const made = await kitchen(page);
  await open(page, made);
  await saveOil(page);
  const sam = await housemate(browser, page);
  await open(sam, made);
  const section = await openChoices(sam);
  await openFat(section);
  await section.getByRole("radio", { name: "Something else" }).click();
  await section.getByLabel("What you use instead of butter").fill("ghee");
  await saveChoices(section);
  await button(sam, /^Cook$/).click();
  await expect(about(sam)).toBeVisible();
  await expect(sam.getByRole("main")).toContainText("100 g ghee");
  await expect(sam.getByText(/saved choices/)).toHaveCount(0);
  await open(page, made);
  await expect(about(page)).toContainText(NOT_ALL);
  await expect(about(page)).not.toContainText("as the recipe is written");
  await sam.context().close();
});

/** “Change picture” with a drawing that is not saved. */
async function unsavedDrawing(page: Page) {
  const made = await kitchen(page);
  await open(page, made);
  const there = page.url();
  const sheet = page.getByRole("dialog", { name: "Change picture" });
  const asks = page.getByRole("dialog", { name: "Close without saving?" });
  await fromMenu(page, "Change picture");
  await button(sheet, "Pick a drawing").click();
  await sheet.getByLabel("Dish").selectOption("salad");
  await button(sheet, "Lime").click();
  return { there, sheet, asks };
}

test("one Escape closes one sheet", async ({ page }) => {
  const { there, sheet, asks } = await unsavedDrawing(page);
  const writes: string[] = [];
  page.on("request", (sent) => {
    if (sent.method() !== "GET") writes.push(sent.method() + " " + sent.url());
  });
  await page.keyboard.press("Escape");
  await expect(asks).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(asks).toHaveCount(0);
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await button(asks, "Close without saving").click();
  await expect(sheet).toHaveCount(0);
  expect(page.url()).toBe(there);
  expect(writes).toEqual([]);
});

test("one close request closes one sheet", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Only Chromium has a CloseWatcher");
  const { there, sheet, asks } = await unsavedDrawing(page);
  // The page does not hear this Escape, so the browser itself asks to close, as Back on Android does.
  await page.evaluate(() =>
    window.addEventListener(
      "keydown",
      (event) => event.key === "Escape" && event.stopImmediatePropagation(),
      true,
    ),
  );
  await page.keyboard.press("Escape");
  await expect(asks).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(asks).toHaveCount(0);
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await button(asks, "Close without saving").click();
  await expect(sheet).toHaveCount(0);
  expect(page.url()).toBe(there);
});

test("the read of the cook hangs", async ({ page }) => {
  await page.clock.install();
  const made = await kitchen(page);
  await call(page, "POST", "/cook-sessions", {
    ...{ recipe_id: made.id, scale: "5/4" },
  });
  const [{ id }] = await cooks(page);
  const { held, release } = await hold(
    page,
    "**/api/cook-sessions/" + id,
    "GET",
  );
  await page.goto("/recipes/" + made.id);
  await expect.poll(() => held.length).toBe(1);
  await page.clock.fastForward(2000);
  await recipeLoaded(page);
  await expect(page.getByText(UNREAD)).toBeVisible();
  await page.clock.fastForward(10_000);
  await page.clock.fastForward(5000);
  await expect.poll(() => held.length).toBeGreaterThan(1);
  await expect(page.getByText(UNREAD)).toBeVisible();
  await release();
  await expect(page.getByText(UNREAD)).toHaveCount(0);
  await expect(page.getByRole("main")).toContainText("5 servings");
  await expect(page.getByRole("main")).toContainText("125 g butter");
});

const COOL = "Cool on a rack, then brush with melted butter.";
const GLAZE = "Whisk the sugar with lemon juice until smooth.";
/** Bread whose page lists steps that its data lacks. */
const bread = (...more: string[]) => {
  const steps = ["Mix the flour and salt.", "Bake for 30 minutes."];
  const data = JSON.stringify({
    ...{ "@context": "https://schema.org", "@type": "Recipe", name: "Bread" },
    recipeIngredient: ["2 cups flour", "1 tsp salt"],
    recipeInstructions: steps.map((text) => ({ "@type": "HowToStep", text })),
  });
  const list = (lines: string[]) =>
    lines.map((text) => `<li>${text}</li>`).join("");
  return (
    `<html><script type="application/ld+json">${data}</script><h1>Bread</h1>` +
    `<h2>Ingredients</h2><ul>${list(["2 cups flour", "1 tsp salt"])}</ul>` +
    `<h2>Directions</h2><ol>${list(steps)}</ol>` +
    (more.length ? `<h3>To finish</h3><ol>${list(more)}</ol>` : "") +
    "</html>"
  );
};

test("the check names what was left out", async ({ page }) => {
  await register(page, { chef: true });
  const { id } = await imported(page, bread(COOL, GLAZE));
  await page.goto("/imports/" + id);
  const check = page.getByRole("group", {
    name: /^Something on the page is not in this recipe/,
  });
  await expect(check.getByRole("listitem")).toHaveText([COOL, GLAZE]);
});

const MANY = [
  ...[COOL, GLAZE],
  "Brush the top with an egg before you bake it.",
  "Slice the bread once it has cooled for an hour.",
  "Freeze what is left in a bag for a month.",
  "Toast a slice from the freezer for four minutes.",
  "Serve it warm with " + "butter and ".repeat(12) + "jam.",
];
const leftOut = (page: Page) =>
  page.getByRole("group", { name: /^Something on the page/ });
/** The finish page of a cook whose review comes when `release` is called, after the wait is over. */
async function late(page: Page) {
  const made = await kitchen(page);
  const { id } = await call(page, "POST", "/cook-sessions", {
    ...{ recipe_id: made.id, scale: "1" },
  });
  const { release } = await hold(page, "**/cook-reviews", "POST");
  await page.goto(`/cooking/${id}/finish`);
  await expect(row(page)).toBeVisible();
  return release;
}

/** From the faces to a food behind the row, and the lines that a check has behind a press. */
async function journey(page: Page, act: (control: Locator) => Promise<void>) {
  const release = await late(page);
  await act(button(page, /^Clean plates/));
  await release();
  await expect(row(page)).toContainText("Tap to choose", {
    useInnerText: true,
  });
  await act(row(page));
  await act(chip(page, "Parsley"));
  await expect(row(page)).toContainText("1 chosen", { useInnerText: true });
  await act(done(page));
  await expect(page).toHaveURL("/meals");
  const { id } = await imported(page, bread(...MANY));
  await page.goto("/imports/" + id);
  await act(leftOut(page).locator("summary"));
  await expect(leftOut(page).getByRole("listitem").last()).toBeVisible();
}
test("by keyboard", async ({ page }) => {
  await journey(page, async (control) => {
    if ((await control.evaluate((node) => node.tagName)) !== "SUMMARY")
      return press(page, control);
    await tabTo(page, control);
    await expectFocusShown(control);
    await page.keyboard.press("Enter");
  });
});
test.describe("touch", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("by touch at 390 px", ({ page }) => journey(page, tap));
});

test("every size, light and dark, without motion", async ({ page }) => {
  test.slow();
  await page.emulateMedia({ reducedMotion: "reduce" });
  const check = async () => {
    for (const size of Object.values(DEVICES)) {
      await page.setViewportSize(size);
      await expectNoSideways(page);
    }
    await page.setViewportSize(SCREENS.phone);
    await expectTouchable(page);
    await expectReadable(page);
    for (const control of await page
      .getByRole("main")
      .locator("button, input, summary, a[href]")
      .filter({ visible: true })
      .all())
      await expect(control).toHaveAccessibleName(/\S/);
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    const text = await page.addStyleTag({
      content: "html { font-size: 200%; }",
    });
    await expectNoSideways(page);
    await text.evaluate((node: Element) => node.remove());
    // Chef mode shows no ID.
    await expect(page.getByRole("main")).not.toContainText(
      /[0-9a-f]{16}|temp:|food:|[a-z]_[a-z]/,
    );
  };
  const release = await late(page);
  await check();
  await release();
  await expect(row(page)).toContainText("Tap to choose", {
    useInnerText: true,
  });
  await row(page).click();
  await check();

  const { id } = await imported(page, bread(...MANY));
  await page.goto("/imports/" + id);
  await leftOut(page).locator("summary").click();
  await check();
  await page.reload();
  await expect(leftOut(page).getByRole("listitem").first()).toHaveText(COOL);

  const [{ id: cooked }] = await cooks(page);
  const { release: read } = await hold(
    page,
    "**/api/cook-sessions/" + cooked,
    "GET",
  );
  await page.goto("/");
  await page.getByRole("link", { name: "Pasta", exact: true }).click();
  await expect(page.getByText(UNREAD)).toBeVisible();
  await check();
  await read();
});
