import { expect, type Locator, type Page } from "@playwright/test";
import { button, call, press, tabTo } from "./dinners";
import { place, register, signOut, storedText, tap, test } from "./fixtures";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import { counted, dayFromNow } from "./pantry";
import { expectStill, movesOf, placesSeen, watchPlaces } from "./places";
import { said } from "./shopping";
import { plan, planned, RICE, supper } from "./week";

// Undo of a planned meal and of a finished cook, on the screen of an iPhone. Run it in WebKit too.

test.use({
  viewport: { width: 402, height: 874 },
  hasTouch: true,
  isMobile: true,
});

const PLANS = /\/api\/planned-meals(\/[^/?]+)?$/;
/** The name of the day this many days from now. */
const dayName = (days: number) => {
  const day = new Date();
  day.setDate(day.getDate() + days);
  return day.toLocaleDateString("en-US", { weekday: "long" });
};
const heading = (page: Page, days: number) =>
  page.locator("#day-" + dayFromNow(days));
const rowOf = (page: Page, days: number) =>
  page.locator("li").filter({ has: heading(page, days) });
const titles = (page: Page, days: number) =>
  rowOf(page, days).getByRole("list").getByRole("link");
const undo = (page: Page, words: string | RegExp) =>
  said(page, words).getByRole("button", { name: "Undo" });
const more = (page: Page, title: string) =>
  button(page, new RegExp("^More for " + title));
const entry = (page: Page, name: string | RegExp) =>
  page.getByRole("menuitem", { name });
const topOf = async (thing: Locator) => (await thing.boundingBox())!.y;

/** A week with a lunch and a dinner on each day but `open`, which has only Curry for dinner. */
async function fullWeek(page: Page, open: number, { planned = true } = {}) {
  await register(page, { chef: true });
  await counted(page, RICE[0], "2000");
  const [curry, rice, soup] = [
    await supper(page, "Curry", { minutes: 20, needs: [RICE] }),
    await supper(page, "Rice", { minutes: 15, needs: [RICE] }),
    await supper(page, "Soup"),
  ];
  for (let day = 0; day < 7; day++)
    if (day !== open) {
      await plan(page, day, { recipe_id: soup.id, slot: "lunch" });
      await plan(page, day, { recipe_id: rice.id });
    } else if (planned) await plan(page, day, { recipe_id: curry.id });
  await page.goto("/meals");
  await expect(rowOf(page, 6).getByRole("link").first()).toBeVisible();
  await expect(page.locator("main")).toContainText("You have everything");
  return { curry, rice, soup };
}
async function remove(page: Page, title: string, act = tap) {
  await act(more(page, title));
  await act(entry(page, "Remove"));
  await expect(said(page, "Removed " + title)).toBeVisible();
}
/** Scrolls until the top of this day is so far down the screen. */
const scrollTo = (page: Page, days: number, top: number) =>
  rowOf(page, days).evaluate((node, top) => {
    window.scrollBy({
      top: node.getBoundingClientRect().top - top,
      behavior: "instant",
    });
    return new Promise((drawn) =>
      requestAnimationFrame(() => requestAnimationFrame(drawn)),
    );
  }, top);
/** Keeps the replies to what is written to the plans back until it is called. The server has done it by then. */
async function hold(page: Page, where = PLANS) {
  let go = () => undefined as void;
  const free = new Promise<void>((resolve) => (go = resolve));
  await page.route(where, async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    const response = await route.fetch();
    await free;
    await route.fulfill({ response });
  });
  return go;
}
/** The page has read the week a few times by now. */
const reads = async (page: Page, times = 3) => {
  for (let i = 0; i < times; i++)
    await page.waitForResponse(/\/api\/planned-meals\?/);
};

/** What is done first, and by its message taken back. `to` is the last day that it touches. */
const ACTS: Array<{
  name: string;
  words: RegExp;
  saving?: string;
  isOff?: boolean;
  to?: 1;
  act: (page: Page, day: number) => Promise<void>;
}> = [
  {
    name: "a removed dinner",
    words: /^Removed Curry/,
    act: (page) => remove(page, "Curry"),
  },
  {
    name: "an added dinner",
    words: /^Planned Curry/,
    saving: "Taking it off…",
    isOff: true,
    act: (page, day) =>
      tap(button(page, `Pick for me, ${day ? dayName(day) : "today"}`)),
  },
  {
    name: "a dinner that moved to the next day",
    words: /Curry/,
    to: 1,
    act: async (page, day) => {
      await tap(more(page, "Curry"));
      await tap(entry(page, /^Change day/));
      const sheet = page.getByRole("dialog", { name: /^Change/ });
      await sheet.getByLabel("Day").fill(dayFromNow(day + 1));
      await tap(sheet.getByRole("button", { name: "Save" }));
      await expect(sheet).toHaveCount(0);
      await expect(titles(page, day + 1)).toHaveCount(3);
    },
  },
  {
    name: "another dish",
    words: /to Soup/,
    act: async (page) => {
      await tap(more(page, "Curry"));
      await tap(entry(page, "Change dish"));
      const sheet = page.getByRole("dialog", { name: /^Another dish/ });
      await tap(sheet.getByRole("button", { name: /^Soup/ }));
      await tap(sheet.getByRole("button", { name: "Change dish" }));
      await expect(sheet).toHaveCount(0);
    },
  },
];
for (const { name, words, saving = "Saving…", isOff, to = 0, act } of ACTS)
  for (const where of ["above", "in", "today, in", "below"] as const)
    test(`Undo of ${name}, ${where} the view`, async ({ page }) => {
      const day = { above: 0, in: 3, "today, in": 0, below: 5 }[where];
      await fullWeek(page, day, { planned: !isOff });
      await act(page, day);
      await expect(said(page, words)).toBeVisible();
      await reads(page);
      // Above, the first day after it is cut by the edge of the screen.
      if (where === "above") await scrollTo(page, day + to + 1, -40);
      else await scrollTo(page, day, where === "below" ? 850 : 250);

      const go = await hold(page);
      await watchPlaces(page, "week");
      await tap(undo(page, words));
      const state = rowOf(page, day).getByText(saving);
      await expect(state).toBeAttached();
      await reads(page);
      await expect(state).toBeAttached();
      await expect(titles(page, day)).toHaveText(["Curry"]);
      go();
      await expect(state).toHaveCount(0);
      await reads(page);
      const places = await placesSeen(page);

      await expect(titles(page, day)).toHaveText(isOff ? [] : ["Curry"]);
      const names = Object.keys(places);
      expect(names.filter((name) => name.endsWith(" again"))).toEqual([]);
      if (where === "above" || where === "below") return expectStill(places);
      const isOn = (from: number, to: number) => (name: string) =>
        name >= dayFromNow(from) && name < dayFromNow(to + 1);
      if (day) expectStill(places, names.filter(isOn(0, day - 1)));
      expect(movesOf(places, dayFromNow(day))).toEqual([]);
      const below = names.filter(isOn(day + to + 1, 7));
      expect(below).not.toEqual([]);
      // All of them at once, by the same.
      const [first, ...others] = below.map((name) => movesOf(places, name));
      expect(first.length).toBeLessThanOrEqual(1);
      for (const moves of others) {
        expect(moves).toHaveLength(first.length);
        expect(Math.abs((moves[0] ?? 0) - (first[0] ?? 0))).toBeLessThan(1.1);
      }
      if (to) expect(movesOf(places, dayFromNow(day + 1))).toHaveLength(1);
    });

test("the menu of the same plan was pressed last", async ({ page }) => {
  const { curry } = await fullWeek(page, 0);
  await plan(page, 3, { recipe_id: curry.id });
  await expect(titles(page, 3)).toHaveText(["Soup", "Rice", "Curry"]);
  await scrollTo(page, 3, 300);
  await tap(rowOf(page, 3).getByRole("button", { name: /^More for Curry/ }));
  await tap(entry(page, "One place earlier"));
  await expect(titles(page, 3)).toHaveText(["Soup", "Curry", "Rice"]);
  await reads(page);
  // A tap on a control that still moves can scroll the page, by Playwright.
  await scrollTo(page, 3, 300);
  const go = await hold(page);
  await watchPlaces(page, "week");
  await tap(undo(page, /^Moved Curry/));
  await expect(titles(page, 3)).toHaveText(["Soup", "Rice", "Curry"]);
  await expect(rowOf(page, 3).getByText("Saving…")).toBeVisible();
  await reads(page);
  go();
  await expect(rowOf(page, 3).getByText("Saving…")).toHaveCount(0);
  await reads(page);
  const places = await placesSeen(page);
  // Only the two that change places move, and each once.
  const [curryRow, riceRow] = ["Curry", "Rice"].map(
    (title) => `${dayFromNow(3)} ${title}`,
  );
  expect(movesOf(places, curryRow)).toHaveLength(1);
  expect(movesOf(places, riceRow)).toHaveLength(1);
  expectStill(
    places,
    Object.keys(places).filter((name) => ![curryRow, riceRow].includes(name)),
  );
});

test("a refused Undo returns in place", async ({ page }) => {
  await fullWeek(page, 3);
  await scrollTo(page, 3, 250);
  await remove(page, "Curry");
  await page.route(PLANS, (route) =>
    route.fulfill({
      status: 404,
      json: { detail: { code: "not_found", message: "No such recipe" } },
    }),
  );
  const pick = button(page, "Pick for me, " + dayName(3));
  const places = [heading(page, 0), heading(page, 3), pick];
  const before = await Promise.all(places.map(topOf));
  await tap(undo(page, /^Removed Curry/));
  await expect(rowOf(page, 3).getByRole("alert")).toHaveText(
    "Curry is no longer there.",
  );
  await expect(titles(page, 3)).toHaveCount(0);
  const [first, day, below] = await Promise.all(places.map(topOf));
  expect(Math.abs(first - before[0])).toBeLessThanOrEqual(1);
  expect(Math.abs(day - before[1])).toBeLessThanOrEqual(1);
  // The reason stands above it.
  expect(below).toBeGreaterThan(before[2]);
  await press(page, rowOf(page, 3).getByRole("button", { name: "Close" }));
  await expect(rowOf(page, 3).getByRole("alert")).toHaveCount(0);
  expect(Math.abs((await topOf(pick)) - before[2])).toBeLessThanOrEqual(1);
});

/** Undo without an answer, then once more. By keyboard or by touch. */
async function journey(page: Page, act: (control: Locator) => Promise<void>) {
  // The server has it, and the page never hears of it.
  let fails = true;
  await fullWeek(page, 1);
  await remove(page, "Curry", async (control) => {
    if ((await control.getAttribute("role")) !== "menuitem" || act === tap)
      return act(control);
    await expect(async () => {
      await page.keyboard.press("ArrowDown");
      await expect(control).toBeFocused({ timeout: 100 });
    }).toPass();
    await page.keyboard.press("Enter");
  });
  await page.route(PLANS, async (route) => {
    if (route.request().method() !== "POST" || !fails) return route.fallback();
    await route.fetch();
    await route.fulfill({ status: 503, json: { detail: "Too busy" } });
  });
  const message = undo(page, /^Removed Curry/);
  // By keyboard the focus goes there first, which can scroll.
  if (act !== tap) await tabTo(page, message);
  await watchPlaces(page, "week");
  await act(message);
  const row = rowOf(page, 1);
  await expect(row).toContainText("Not saved yet");
  await expect(row).toContainText("Undo for Curry: not saved yet");
  await expect(titles(page, 1)).toHaveText(["Curry"]);
  if (act !== tap) await expect(heading(page, 1)).toBeFocused();
  const places = await placesSeen(page);
  expectStill(
    places,
    Object.keys(places).filter((name) => act !== tap || name < dayFromNow(1)),
  );
  // It is sent again by itself, once.
  const sent = page.waitForResponse(
    (reply) => PLANS.test(reply.url()) && reply.request().method() === "POST",
  );
  await page.reload();
  await sent;
  await expect(row).toContainText("Undo for Curry: not saved yet");
  await expect(titles(page, 1)).toHaveText(["Curry"]);
  fails = false;
  await act(row.getByRole("button", { name: "Try again" }));
  await expect(row).not.toContainText(/saving|not saved/i);
  await expect(more(page, "Curry")).toBeEnabled();
  await reads(page);
  await expect(titles(page, 1)).toHaveText(["Curry"]);
  const made = (await planned(page)).filter(({ title }) => title === "Curry");
  expect(made).toHaveLength(1);
  // Nothing is left to send, and a reload shows the same.
  await page.reload();
  await expect(titles(page, 1)).toHaveText(["Curry"]);
  await expect(row).not.toContainText(/saving|not saved/i);

  await finishedCook(page);
  await act(undo(page, /^Saved/));
  await expect(page).toHaveURL(/finish$/);
  await expect(button(page, "Done")).toBeEnabled();
  const kept = await main(page);
  await page.reload();
  await expect(button(page, "Done")).toBeEnabled();
  expect(await main(page)).toBe(kept);
}
const main = (page: Page) => page.locator("main").innerText();
test("by touch at 402 px, without an answer and with a reload", ({ page }) =>
  journey(page, tap));
test("by keyboard, without an answer and with a reload", ({ page }) =>
  journey(page, (control) => press(page, control)));

const COOK = /\/api\/cook-sessions\/[^/]+$/;
const RECORD = /\/api\/cook-records\/meals\/[^/]+$/;
const REVIEW = /\/cook-reviews$/;
const UNDO = /\/api\/cook-records\/meals\/[^/]+\/undo$/;
/** Makes each such request take this long. */
const slow = (page: Page, where: RegExp, ms: number) =>
  page.route(where, async (route) => {
    await new Promise((over) => setTimeout(over, ms));
    await route.continue().catch(() => undefined);
  });
/** Finishes a cook of Curry, and stays on Meals with its message. */
async function finishedCook(page: Page) {
  const { recipes } = await call<{
    recipes: Array<{ id: string; title: string }>;
  }>(page, "GET", "/recipe-cards");
  const cook = await call<{ id: string }>(page, "POST", "/cook-sessions", {
    recipe_id: recipes.find(({ title }) => title === "Curry")!.id,
    scale: "1",
  });
  await page.goto(`/cooking/${cook.id}/finish`);
  await expect(button(page, "Done")).toBeEnabled();
  await tap(button(page, "Done"));
  await expect(page).toHaveURL("/meals");
}
async function finished(page: Page) {
  await register(page, { chef: true });
  await counted(page, RICE[0], "2000");
  await supper(page, "Curry", { minutes: 20, needs: [RICE] });
  await finishedCook(page);
}
const waiting = (page: Page) => said(page, "Taking it back…");
const title = (page: Page) => page.getByRole("heading", { level: 1 });

for (const from of ["Meals", "a recipe"])
  test(`Undo of a cook from ${from}, with a slow answer`, async ({ page }) => {
    await finished(page);
    if (from === "a recipe") {
      await tap(place(page, "Recipes"));
      await tap(page.getByRole("link", { name: "Curry" }));
      await expect(title(page)).toHaveText("Curry");
    }
    const go = await hold(page, UNDO);
    await page.evaluate(() => {
      window.addEventListener(
        "click",
        () => {
          const pressed = performance.now();
          const look = () => {
            if (!/Taking it back…/.test(document.body.innerText))
              return requestAnimationFrame(look);
            Object.assign(window, { tookMs: performance.now() - pressed });
          };
          look();
        },
        { capture: true, once: true },
      );
    });
    await tap(undo(page, /^Saved/));
    await expect(waiting(page)).toBeVisible();
    const took = () => (window as unknown as { tookMs?: number }).tookMs;
    await expect.poll(() => page.evaluate(took)).toBeDefined();
    expect(await page.evaluate(took)).toBeLessThan(100);
    await expect(
      waiting(page).getByRole("button", { name: "Undo" }),
    ).toHaveCount(0);
    await tap(place(page, "Stock"));
    await expect(title(page)).toHaveText("Stock");
    await expect(waiting(page)).toBeVisible();
    go();
    await expect(page).toHaveURL(/finish$/);
    await expect(title(page)).toHaveText("How was the curry?");
    await expect(waiting(page)).toHaveCount(0);
  });

for (const [name, where] of [
  ["the cook", COOK],
  ["the record", RECORD],
  ["the review", REVIEW],
] as const)
  for (const seconds of [1, 3])
    test(`the finish page loads without moving, ${name} ${seconds} s late`, async ({
      page,
    }) => {
      await finished(page);
      await slow(page, where, seconds * 1000);
      // From the first frame of the page on.
      await page.evaluate(() => {
        const names = new Set<string>();
        const look = () => {
          if (location.pathname.endsWith("/finish"))
            names.add(document.querySelector("h1")?.textContent ?? "");
          requestAnimationFrame(look);
        };
        look();
        Object.assign(window, { titlesSeen: () => [...names] });
      });
      await tap(undo(page, /^Saved/));
      await expect(page).toHaveURL(/finish$/);
      await watchPlaces(page, "page");
      if (where !== REVIEW) {
        const words = page.getByText("Loading this cook…");
        await expect(words).toBeVisible();
        const end = await words
          .locator("..")
          .evaluate((node) => node.getBoundingClientRect().bottom);
        expect(end).toBeGreaterThanOrEqual(874);
      }
      await expect(button(page, "Done")).toBeEnabled({ timeout: 10_000 });
      // What moved takes a second to be pressed again.
      await expect(page.getByText("One moment")).toHaveCount(0);
      expectStill(await placesSeen(page));
      const titlesSeen = () =>
        (window as unknown as { titlesSeen: () => string[] }).titlesSeen();
      expect(await page.evaluate(titlesSeen)).toEqual(["How was the curry?"]);

      await page.reload();
      await watchPlaces(page, "page");
      const face = button(page, "Clean plates for Curry");
      // The question and the faces come in one step.
      const together = await page.evaluate(async () => {
        for (;;) {
          const asks = /^How was/.test(document.querySelector("h1")!.innerText);
          const faces = !!document.querySelector("[aria-pressed]");
          if (asks || faces) return asks && faces;
          await new Promise(requestAnimationFrame);
        }
      });
      expect(together).toBe(true);
      await expect(face).toBeVisible();
      await expect(button(page, "Done")).toBeEnabled({ timeout: 10_000 });
      expectStill(await placesSeen(page));
    });

test("the next person sees nothing of an Undo", async ({ page }) => {
  await fullWeek(page, 1);
  await finishedCook(page);
  await remove(page, "Curry");
  const go = await hold(
    page,
    /\/api\/(planned-meals|cook-records\/meals\/.*)$/,
  );
  await tap(undo(page, /^Removed Curry/));
  await tap(undo(page, /^Saved/));
  await expect(waiting(page)).toBeVisible();
  await expect(rowOf(page, 1)).toContainText("Saving…");
  await signOut(page, tap);
  await expect(page.getByLabel("Username")).toBeVisible();
  await expect(page.getByText("Taking it back…")).toHaveCount(0);
  expect(await storedText(page)).toBe("{}{}");
  await register(page, { chef: true });
  go();
  await page.goto("/meals");
  await expect(rowOf(page, 1)).toBeVisible();
  await expect(page.getByText(/Curry|Taking it|Saving/)).toHaveCount(0);
  await expect(page).toHaveURL("/meals");
});

for (const colorScheme of ["light", "dark"] as const)
  test.describe(colorScheme, () => {
    test.use({ colorScheme });
    test("readable, reachable and not sideways", async ({ page }) => {
      const looksRight = async () => {
        await expectReadable(page);
        await expectTouchable(page);
        await expectNoSideways(page);
        const big = await page.addStyleTag({
          content: "html { font-size: 200%; }",
        });
        await expectNoSideways(page);
        await big.evaluate((node) => (node as Element).remove());
      };
      await fullWeek(page, 0);
      await finishedCook(page);
      await remove(page, "Curry");
      let status = 502;
      const go = await hold(page);
      await tap(undo(page, /^Removed Curry/));
      await expect(rowOf(page, 0)).toContainText("Saving…");
      await looksRight();
      go();
      await expect(rowOf(page, 0)).not.toContainText("Saving…");
      await page.unroute(PLANS);
      await remove(page, "Curry");
      await page.route(PLANS, (route) =>
        route.fulfill({
          status,
          json: { detail: { code: "not_found", message: "Gone" } },
        }),
      );
      await tap(undo(page, /^Removed Curry/));
      await expect(rowOf(page, 0)).toContainText("Not saved yet");
      await looksRight();
      status = 404;
      await tap(button(page, "Try again"));
      await expect(rowOf(page, 0)).toContainText("Curry is no longer there.");
      await looksRight();
      await tap(rowOf(page, 0).getByRole("button", { name: "Close" }));
      await expect(rowOf(page, 0)).not.toContainText("no longer there");

      const back = await hold(page, UNDO);
      await slow(page, COOK, 4000);
      await tap(undo(page, /^Saved/));
      await expect(waiting(page)).toBeVisible();
      await looksRight();
      back();
      await expect(page.getByText("Loading this cook…")).toBeVisible();
      await looksRight();
    });
  });
