import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { button, call, press, tabTo } from "./dinners";
import {
  inWebKit,
  openLibrary,
  place,
  register,
  SCREENS,
  signOut,
  storedText,
  tap,
  test,
} from "./fixtures";
import { housemate, said } from "./shopping";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import {
  change,
  cookedUp,
  counted,
  dinner,
  historyLine,
  kept,
  level,
} from "./pantry";

type Act = (control: Locator) => Promise<void>;
const SOY = "food:soy-sauce";
const FLOUR = "food:all-purpose-flour";
const EGG = "food:egg";

const list = (page: Page) =>
  page.getByRole("list", { name: "Stock", exact: true });
const row = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name} `), expanded: false });
const opened = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name} `), expanded: true });
const setTo = (page: Page, name: string) =>
  page
    .getByRole("group", { name: /^How much there is/ })
    .getByRole("button", { name, exact: true });
const soon = (page: Page, name: string) =>
  page
    .getByRole("list", { name: "Buy soon" })
    .getByRole("listitem")
    .filter({ has: page.getByText(name, { exact: true }) });
const amount = (page: Page) => page.getByLabel("How much", { exact: true });
const search = (page: Page) => page.getByRole("searchbox");
const history = async (page: Page, food: string) =>
  (
    await call<{ changes: Array<{ action: string }> }>(
      page,
      "GET",
      "/stock/history/" + food,
    )
  ).changes
    .map(({ action }) => action)
    .filter((action) => action !== "mode");
type Item = { id: string; version: number; food: { id: string } | null };
const toBuy = async (page: Page) =>
  (await call<{ items: Item[] }>(page, "GET", "/shopping-list")).items;

/** Opens the page as someone in chef mode, after filling the kitchen. */
async function openStock(page: Page, fill: () => Promise<unknown>) {
  await register(page, { chef: true });
  await fill();
  await place(page, "Stock").click();
  await expect(list(page)).toBeAttached();
}
/** Eggs and flour that this week's dinners need more of, and what else a kitchen has. */
async function household(page: Page) {
  // A bar is full at the most there was.
  await counted(page, EGG, "10", "unit");
  await change(page, EGG, { action: "recalibrate", amount: "2", unit: "unit" });
  await counted(page, FLOUR, "1000");
  await change(page, FLOUR, { action: "recalibrate", amount: "300" });
  await level(page, "food:olive-oil", "low");
  await level(page, SOY, "half");
  await level(page, "food:bread", "half");
  await level(page, "food:salt", "full");
  await dinner(
    page,
    "Pancakes",
    1,
    [EGG, "egg", "4", "unit"],
    [FLOUR, "all-purpose flour", "450", "g"],
  );
}
/** The server does what is asked, and its answer never arrives. */
const loseReplies = (page: Page, path: string) =>
  page.route("**/api" + path, async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    await route.fetch();
    await route.abort();
  });

test("two taps correct a level, and a reload shows it", async ({ page }) => {
  await openStock(page, () => level(page, SOY, "half"));
  await expect(row(page, "Soy sauce")).toContainText("Half");
  await row(page, "Soy sauce").click();
  await setTo(page, "Full").click();
  await expect(
    page.getByText("Soy sauce was set to Full.", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await search(page).fill("soy");
  await expect(row(page, "Soy sauce")).toContainText("Full");
  expect((await kept(page, SOY)).balances[0].value).toBe("full");
});

test("Undo of a level and of an amount", async ({ page }) => {
  await openStock(page, async () => {
    await level(page, SOY, "half");
    await counted(page, FLOUR, "1000");
    await change(page, FLOUR, { action: "recalibrate", amount: "400" });
  });
  await row(page, "Soy sauce").click();
  await setTo(page, "Out").click();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(
    page.getByText("The change to Soy sauce was taken back.", { exact: true }),
  ).toBeVisible();
  await row(page, "All-purpose flour").click();
  await amount(page).fill("250");
  await button(page, "Save").click();
  await said(page, "All-purpose flour was set to 250 g.")
    .getByRole("button", { name: "Undo" })
    .click();
  await expect(
    page.getByText("The change to All-purpose flour was taken back.", {
      exact: true,
    }),
  ).toBeVisible();
  expect((await kept(page, SOY)).balances[0].value).toBe("half");
  expect((await kept(page, FLOUR)).balances[0].value).toBe("400");
});

test("a finished dinner in between", async ({ page }) => {
  let recipe = "";
  await openStock(page, async () => {
    await level(page, SOY, "half");
    recipe = await dinner(page, "Fried rice", 0, [
      SOY,
      "soy sauce",
      "20",
      "ml",
    ]);
  });
  await row(page, "Soy sauce").click();
  await cookedUp(page, recipe, SOY);
  await setTo(page, "Full").click();
  await expect(page.getByText(/Soy sauce is Out now\./)).toBeVisible();
  await expect(opened(page, "Soy sauce")).toContainText("Out");
  expect((await kept(page, SOY)).balances[0].value).toBe("out");
  await button(page, "Set to Full").click();
  await expect(
    page.getByText("Soy sauce was set to Full.", { exact: true }),
  ).toBeVisible();
  expect((await kept(page, SOY)).balances[0].value).toBe("full");
});

test("a lost reply corrects once", async ({ page }) => {
  await openStock(page, async () => {
    await counted(page, FLOUR, "1000");
    await change(page, FLOUR, { action: "recalibrate", amount: "100" });
  });
  await row(page, "All-purpose flour").click();
  await page.getByText("Exact change").click();
  await page.getByLabel("What happened").selectOption("Added");
  await page.getByLabel("Amount", { exact: true }).fill("500");
  await loseReplies(page, "/stock/change");
  await button(page, "Save change").click();
  await expect(
    page.getByText(/^It is not certain that All-purpose flour was raised/),
  ).toBeVisible();
  await expect(button(page, "Save change")).toBeDisabled();
  await page.unroute("**/api/stock/change");
  await button(page, "Try again").click();
  await expect(
    page.getByText("All-purpose flour was set to 600 g.", { exact: true }),
  ).toBeVisible();
  expect((await kept(page, FLOUR)).balances[0].value).toBe("600");
  expect(await history(page, FLOUR)).toEqual([
    "add",
    "recalibrate",
    "recalibrate",
  ]);
});

test("a lost reply and a reload correct once", async ({ page }) => {
  await openStock(page, () => level(page, SOY, "half"));
  await row(page, "Soy sauce").click();
  await loseReplies(page, "/stock/change");
  await setTo(page, "A little").click();
  await expect(page.getByText(/^It is not certain/)).toBeVisible();
  await page.unroute("**/api/stock/change");
  await page.reload();
  await expect(
    page.getByText("Soy sauce was set to A little.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Not saved yet")).toHaveCount(0);
  expect(await history(page, SOY)).toEqual(["recalibrate", "recalibrate"]);
});

test("a reply that comes after a dinner is not what there is now", async ({
  page,
}) => {
  let recipe = "";
  await openStock(page, async () => {
    await level(page, SOY, "half");
    recipe = await dinner(page, "Fried rice", 0, [
      SOY,
      "soy sauce",
      "20",
      "ml",
    ]);
  });
  await row(page, "Soy sauce").click();
  await loseReplies(page, "/stock/change");
  await setTo(page, "Full").click();
  await expect(page.getByText(/^It is not certain/)).toBeVisible();
  await cookedUp(page, recipe, SOY);
  await page.unroute("**/api/stock/change");
  await page.reload();
  // The server gives its first reply once more.
  await expect(
    page.getByText("Soy sauce was set to Full.", { exact: true }),
  ).toBeVisible();
  await expect(row(page, "Soy sauce")).toContainText("Out");
});

test("a typed amount survives leaving and a reload", async ({ page }) => {
  await openStock(page, async () => {
    await counted(page, FLOUR, "1000");
    await change(page, FLOUR, { action: "recalibrate", amount: "400" });
  });
  await row(page, "All-purpose flour").click();
  await amount(page).fill("150");
  await openLibrary(page);
  await place(page, "Stock").click();
  await expect(page.getByText("All-purpose flour: 150 g")).toBeVisible();
  await page.reload();
  await change(page, FLOUR, { action: "recalibrate", amount: "350" });
  await page.reload();
  await page.getByRole("button", { name: /at All-purpose flour$/ }).click();
  await expect(amount(page)).toHaveValue("150");
  await expect(page.getByText(/There is 350 g now\./)).toBeVisible();
  expect((await kept(page, FLOUR)).balances[0].value).toBe("350");
  await button(page, "Set to 150 g").click();
  await expect(
    page.getByText("All-purpose flour was set to 150 g.", { exact: true }),
  ).toBeVisible();
});

test("the next person sees nothing of it", async ({ page }) => {
  await openStock(page, () => counted(page, FLOUR, "150"));
  await search(page).fill("flour");
  await row(page, "All-purpose flour").click();
  let answer = () => undefined as void;
  const waits = new Promise<void>((resolve) => (answer = resolve));
  let ended = () => undefined as void;
  const isOver = new Promise<void>((resolve) => (ended = resolve));
  await page.route("**/api/stock/change", async (route) => {
    const reply = await route.fetch();
    await waits;
    await route.fulfill({ response: reply }).catch(() => undefined);
    ended();
  });
  await amount(page).fill("77.5");
  await button(page, "Save").click();
  await expect(button(page, "Saving…")).toBeVisible();
  await signOut(page);
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(await storedText(page)).not.toContain("77.5");
  await register(page, { chef: true });
  await place(page, "Stock").click();
  await expect(page.getByText("No stock yet")).toBeVisible();
  answer();
  await isOver;
  // Its answer is drawn by now, if it is drawn at all.
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  await expect(page.getByText(/77\.5|Not saved yet|flour/)).toHaveCount(0);
});

test("buy soon goes to Shopping", async ({ page }) => {
  await openStock(page, () => household(page));
  await expect(soon(page, "Egg")).toContainText("2 left, 4 needed this week");
  await expect(soon(page, "All-purpose flour")).toContainText(
    "300 g left, 450 g needed this week",
  );
  await button(page, "Add Egg").click();
  await expect(soon(page, "Egg")).toContainText("On the list");
  await button(page, "Add all to Shopping").click();
  await expect(button(page, "All on the list")).toBeDisabled();
  await expect(soon(page, "Olive oil")).toContainText("On the list");
  expect((await toBuy(page)).map(({ food }) => food?.id).sort()).toEqual(
    [EGG, FLOUR, "food:olive-oil"].sort(),
  );
  await place(page, "Shopping").click();
  await expect(page.getByText(/all-purpose flour/i).first()).toBeVisible();
  await place(page, "Stock").click();
  await expect(list(page)).toBeVisible();
  await expect(page.getByRole("list", { name: "Buy soon" })).toHaveCount(0);
});

test("two people and one Undo", async ({ page, browser }) => {
  await openStock(page, () => household(page));
  const other = await housemate(browser, page);
  await button(page, "Add all to Shopping").click();
  await expect(button(page, "All on the list")).toBeDisabled();
  const egg = (await toBuy(other)).find(({ food }) => food?.id === EGG)!;
  await call(other, "POST", "/shopping-list/tick", {
    items: [{ id: egg.id, version: egg.version }],
  });
  const oil = (await toBuy(other)).find(
    ({ food }) => food?.id === "food:olive-oil",
  )!;
  await call(other, "DELETE", "/shopping-list/items/" + oil.id, {
    version: oil.version,
  });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(
    page.getByText(
      /Egg was not taken back, because someone changed or bought it since\./,
    ),
  ).toBeVisible();
  await expect(soon(page, "Egg")).toContainText("On the list");
  await expect(button(page, "Add Olive oil")).toBeEnabled();
  expect((await toBuy(page)).map(({ food }) => food?.id)).toEqual([EGG]);
});

test("the line on a dark page", async ({ page }) => {
  await openStock(page, () => household(page));
  await expect(page.getByText(/^The dark line is what/)).toBeVisible();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.getByText(/^The light line is what/)).toBeVisible();
});

test("a food that was never in stock", async ({ page }) => {
  await openStock(page, () => level(page, SOY, "half"));
  const name = "Zhoug " + randomUUID().slice(0, 6);
  await search(page).fill(name);
  await button(page, `Add “${name}”`).click();
  const form = page.getByRole("region", { name: "Add a food" });
  await form.getByLabel("Kind of food").selectOption("Other");
  await form.getByRole("button", { name: "Add", exact: true }).click();
  const below = page.getByRole("list", { name: "Other foods" });
  await expect(below.getByRole("listitem")).toContainText(["Not tracked"]);
  await button(page, "By level").click();
  await setTo(page, "Plenty").click();
  await expect(
    page.getByText(`${name} was set to Plenty.`, { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("The foods with a name like that are below."),
  ).toBeVisible();
  await expect(below.getByRole("listitem")).toContainText(["Plenty"]);
  await page.reload();
  await button(page, /^Show \d+ more with plenty left$/).click();
  await expect(row(page, name)).toContainText("Plenty");
});

test("a correction moves nothing under a finger", async ({ page }) => {
  await page.setViewportSize(SCREENS.phone);
  await openStock(page, async () => {
    await household(page);
    for (const food of ["celery", "cheddar", "cumin", "garlic", "lime"])
      await level(page, "food:" + food, "half");
  });
  await expect(soon(page, "Egg")).toBeVisible();
  await row(page, "Cumin").click();
  // In WebKit the button opens behind the menu. Playwright would scroll to it as it presses it.
  await setTo(page, "Full").scrollIntoViewIfNeeded();
  const top = async () =>
    Math.round((await opened(page, "Cumin").boundingBox())!.y);
  const before = await top();
  const order = () => list(page).getByRole("listitem").allTextContents();
  const names = (await order()).length;
  await setTo(page, "Full").click();
  await expect(
    page.getByText("Cumin was set to Full.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Checking again…")).toHaveCount(0);
  expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
  expect((await order()).length).toBe(names);
  // Opening another one closes this, and that stays under the finger too.
  const lime = row(page, "Lime");
  await lime.evaluate((node) => node.scrollIntoView({ block: "center" }));
  const at = (await lime.boundingBox())!.y;
  await lime.click();
  const after = (await opened(page, "Lime").boundingBox())!.y;
  expect(Math.abs(after - at)).toBeLessThanOrEqual(6);
});

test("opens at the top, and late replies do not scroll it", async ({
  page,
}) => {
  await page.setViewportSize(SCREENS.phone);
  await openStock(page, async () => {
    await household(page);
    for (const food of ["celery", "cheddar", "cumin", "garlic", "lime"])
      await level(page, "food:" + food, "half");
  });
  const y = () => page.evaluate(() => Math.round(window.scrollY));
  expect(await y()).toBe(0);
  await expect(soon(page, "Egg")).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 500));
  await openLibrary(page);
  let answer = () => undefined as void;
  const waits = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/shopping-offers**", async (route) => {
    await waits;
    await route.continue();
  });
  await page.goBack();
  await expect(list(page)).toBeVisible();
  expect(await y()).toBe(0);
  await page.evaluate(() => window.scrollTo(0, 300));
  const bread = async () => (await row(page, "Lime").boundingBox())!.y;
  const before = await bread();
  answer();
  await expect(soon(page, "Egg")).toBeAttached();
  expect(Math.abs((await bread()) - before)).toBeLessThanOrEqual(1);
});

test("offline", async ({ page, context }) => {
  await openStock(page, () => household(page));
  await expect(soon(page, "Egg")).toBeVisible();
  let reads: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (/\/api\/(stock|shopping-offers)$/.test(pathname)) reads.push(pathname);
  });
  await row(page, "Soy sauce").click();
  await context.setOffline(true);
  await setTo(page, "Out").click();
  await expect(page.getByText(/^It is not certain/)).toBeVisible();
  await expect(opened(page, "Soy sauce")).toContainText("Half");
  expect(reads).toEqual([]);
  await context.setOffline(false);
  await expect(
    page.getByText("Soy sauce was set to Out.", { exact: true }),
  ).toBeVisible();
  expect((await kept(page, SOY)).balances[0].value).toBe("out");
  reads = [];
  await context.setOffline(true);
  await place(page, "Shopping").click();
  await place(page, "Stock").click();
  await expect(page.getByText("You are offline").first()).toBeVisible();
  expect(reads).toEqual([]);
  await context.setOffline(false);
  await expect(row(page, "Soy sauce")).toBeVisible();
});

test("no ID in chef mode", async ({ page }) => {
  await openStock(page, async () => {
    await household(page);
    // A cook writes its ID in the history.
    await cookedUp(
      page,
      await dinner(page, "Omelette", 0, [EGG, "egg", "1", "unit"]),
    );
  });
  await expect(soon(page, "Egg")).toBeVisible();
  await row(page, "Egg").click();
  for (const part of ["Exact change", "History", "How it is tracked"])
    await page.getByText(part, { exact: true }).click();
  await expect(historyLine(page, " · Cook")).toBeVisible();
  // The person of this test has a name that looks like an ID.
  const words = (await page.locator("main").innerText()).replace(
    /fixture_[0-9a-f-]+/g,
    "",
  );
  expect(words).not.toMatch(
    /food:|[0-9a-f]{8}-[0-9a-f]{4}|recalibrate|presence|quantity|curated|untracked|\bmode\b|version/i,
  );
});

test("readable, reachable and not sideways", async ({ page }) => {
  test.slow();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openStock(page, () => household(page));
  await expect(soon(page, "Egg")).toBeVisible();
  const check = async () => {
    for (const width of [1280, 768, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expectNoSideways(page);
      await expectTouchable(page);
      await expectReadable(page);
    }
  };
  await check();
  await row(page, "Egg").click();
  for (const part of ["Exact change", "History", "How it is tracked"])
    await page.getByText(part, { exact: true }).click();
  await expect(page.getByRole("list", { name: /^History of/ })).toBeVisible();
  await check();
  await row(page, "Soy sauce").click();
  await page.getByText("Tracking by kind of food").click();
  await search(page).fill("zz");
  await button(page, "Add “zz”").click();
  await expect(page.getByRole("region", { name: "Add a food" })).toBeVisible();
  await check();
  await search(page).fill("");
  await page.addStyleTag({ content: "html { font-size: 200% !important }" });
  await expectNoSideways(page);
});

test("nothing moves with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openStock(page, () => household(page));
  await row(page, "Soy sauce").click();
  await setTo(page, "Full").click();
  await expect(
    page.getByText("Soy sauce was set to Full.", { exact: true }),
  ).toBeVisible();
  const moving = await page.evaluate(
    () =>
      document
        .getAnimations()
        .filter(({ playState }) => playState === "running").length,
  );
  expect(moving).toBe(0);
});

/** Everything the page does, with one way to press and one to type. */
async function wholeJourney(
  page: Page,
  act: Act,
  type: (box: Locator, words: string) => Promise<void>,
) {
  await act(button(page, "Add Egg"));
  await expect(soon(page, "Egg")).toContainText("On the list");
  await act(page.getByRole("button", { name: "Undo", exact: true }));
  await expect(button(page, "Add Egg")).toBeEnabled();
  await act(row(page, "Soy sauce"));
  await act(setTo(page, "Out"));
  await expect(
    page.getByText("Soy sauce was set to Out.", { exact: true }),
  ).toBeVisible();
  await act(row(page, "Egg"));
  await type(amount(page), "7");
  await act(button(page, "Save"));
  await expect(
    page.getByText("Egg was set to 7.", { exact: true }),
  ).toBeVisible();
  // “Save” takes no press any more, so the focus is on the food.
  await expect(opened(page, "Egg")).toBeFocused();
  await act(page.locator("summary").filter({ hasText: "Exact change" }));
  await type(page.getByLabel("Amount", { exact: true }), "9");
  await act(button(page, "Save change"));
  await expect(
    page.getByText("Egg was set to 9.", { exact: true }),
  ).toBeVisible();
  const name = "Zhoug " + randomUUID().slice(0, 6);
  await type(search(page), name);
  await act(button(page, `Add “${name}”`));
  const form = page.getByRole("region", { name: "Add a food" });
  await form.getByLabel("Kind of food").selectOption("Other");
  await act(form.getByRole("button", { name: "Add", exact: true }));
  await act(button(page, "By amount"));
  await expect(amount(page)).toBeVisible();
}

test("by keyboard", async ({ page }) => {
  await openStock(page, () => household(page));
  await expect(soon(page, "Egg")).toBeVisible();
  await wholeJourney(
    page,
    (control) => press(page, control),
    async (box, words) => {
      await tabTo(page, box);
      await page.keyboard.type(words);
    },
  );
});

test.describe("on a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("nothing hides behind what is cooking", async ({ page }) => {
    await openStock(page, async () => {
      await household(page);
      for (const title of ["Rice", "Beans", "Curry"])
        await call(page, "POST", "/cook-sessions", {
          recipe_id: await dinner(page, title, 1, [EGG, "egg", "1", "unit"]),
          scale: "1",
        });
    });
    const cooking = page.getByRole("region", { name: "Cooking now" });
    await expect(
      cooking.locator(":scope > ul").getByRole("listitem"),
    ).toHaveCount(3);
    await row(page, "Soy sauce").tap();
    await setTo(page, "Full").tap();
    await expect(
      page.getByText("Soy sauce was set to Full.", { exact: true }),
    ).toBeVisible();
    const above = async (part: Locator) => {
      const [at, bar] = [await part.boundingBox(), await cooking.boundingBox()];
      expect(at!.y + at!.height).toBeLessThanOrEqual(bar!.y + 1);
      expect(at!.y).toBeGreaterThanOrEqual(0);
    };
    await expect(() => above(button(page, "Undo"))).toPass();
    // Each control that gets the focus comes into view above it.
    const main = page.getByRole("main");
    const seen = new Set<string>();
    // WebKit scrolls only the line with the cursor into view, not the whole box (R01D-G5).
    if (inWebKit(page)) await page.evaluate(() => scrollTo(0, 0));
    await search(page).focus();
    for (let i = 0; i < 80; i++) {
      const focused = main.locator(":focus");
      if (!(await focused.count())) break;
      seen.add(await focused.evaluate((node) => node.outerHTML));
      await expect(() => above(focused)).toPass();
      await page.keyboard.press("Tab");
    }
    expect(seen.size).toBeGreaterThan(15);
    // And so does the end of the page.
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    const last = page.getByRole("link", { name: "All foods the app knows" });
    await expect(() => above(last)).toPass();
  });

  test("by touch at 390 px", async ({ page }) => {
    await openStock(page, () => household(page));
    await expect(soon(page, "Egg")).toBeVisible();
    await wholeJourney(page, tap, async (box, words) => {
      await box.tap();
      await box.fill(words);
    });
  });
});
