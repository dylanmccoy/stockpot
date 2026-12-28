import {
  expect,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";
import { call } from "./dinners";
import { DEVICES, place, register, test } from "./fixtures";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import { change, kept, openPart } from "./pantry";
import { listed, openShopping, tick, typed } from "./shopping";
import { frame, middle, ownClock, tapAt, under } from "./taps";

// R01C2-G6. “Take back” of a purchase and “Undo” of a change to the stock, pressed again at the same
// place, never take back another one too.

test.use({ viewport: DEVICES.phone, hasTouch: true, isMobile: true });

const GAPS = [150, 300, 450, 600, 800, 2000];
const NAMES = ["5 lemons", "4 onions", "3 limes", "2 apples"];
/** The middle of a button that stands where the page has room above and below it. */
const placeOf = async (control: Locator) => {
  await control.evaluate((node) => node.scrollIntoView({ block: "center" }));
  return middle(control);
};
/**
 * Remembers where the row of a button is. The result checks that it has not moved on the screen. The
 * page scrolls by whole pixels and a row can be half of one higher, so several changes can add up to
 * a pixel or two. The smallest thing that comes and goes above the row is a line of 14 px.
 */
async function held(control: Locator) {
  const row = await control.evaluateHandle((node) => node.closest("li")!);
  const top = () => row.evaluate((node) => node.getBoundingClientRect().top);
  const before = await top();
  return () =>
    expect.poll(async () => Math.abs((await top()) - before)).toBeLessThan(4);
}
const back = (page: Page, name?: string) =>
  page.getByRole("button", { name: new RegExp("^Take back " + (name ?? "")) });
const inPlace = (page: Page) => page.getByText("Taken back", { exact: true });

const OTHERS = ["salt", "milk", "candles", "rice", "cream"];
/** Safari keeps nothing in place by itself, and the household uses iPhones. */
const asOnAnIPhone = (page: Page) =>
  page.addInitScript(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync("* { overflow-anchor: none !important }");
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  });
/** Four purchases of one thing each, the first of them bought last, below a list of others. */
async function bought(page: Page, others = OTHERS) {
  await ownClock(page);
  await asOnAnIPhone(page);
  await register(page, { chef: true });
  for (const name of [...NAMES].reverse()) {
    const [{ id, version }] = await typed(page, name);
    await call(page, "POST", "/shopping-list/receive", {
      items: [{ id, version }],
    });
  }
  if (others.length) await typed(page, ...others);
  await openShopping(page);
  await page.getByText("Bought lately").tap();
  await expect(back(page)).toHaveCount(NAMES.length);
}
const left = async (page: Page) =>
  (await listed(page)).bought_items.map(({ name }) => name);
/**
 * Taps, waits until all that this changes is drawn, and taps there again as long after it as said.
 * Only the first tap takes something back.
 */
async function twice(page: Page, name: string, start: number, ms: number) {
  const asked: string[] = [];
  const count = (request: Request) => {
    if (/received-purchases/.test(request.url())) asked.push(request.url());
  };
  page.on("request", count);
  const at = await placeOf(back(page, name));
  const inItsPlace = await held(back(page, name));
  await tapAt(page, start, at);
  await expect(back(page, name)).toHaveCount(0);
  await expect(tick(page, name)).toBeVisible();
  await frame(page);
  await inItsPlace();
  await tapAt(page, start + ms, at);
  await frame(page);
  expect(asked).toHaveLength(1);
  page.off("request", count);
  return at;
}

for (const ms of GAPS)
  test(`two taps on Take back, ${ms} ms apart`, async ({ page }) => {
    await bought(page);
    await twice(page, NAMES[1], 100_000, ms);
    await expect(inPlace(page)).toHaveCount(1);
    // The last one, where the page ends. The message would cover it.
    await page.getByRole("button", { name: "Close message" }).tap();
    await twice(page, NAMES[3], 200_000, ms);
    await expect(inPlace(page)).toHaveCount(2);
    // One that is meant.
    await tapAt(page, 300_000, await placeOf(back(page, NAMES[2])));
    await expect(back(page)).toHaveCount(1);
    expect(await left(page)).toEqual([NAMES[0]]);
  });

for (const ms of [300, 800])
  test(`from “Nothing to buy”, ${ms} ms apart`, async ({ page }) => {
    await bought(page, []);
    await expect(page.getByText("Nothing to buy")).toBeVisible();
    await twice(page, NAMES[0], 100_000, ms);
    await expect(inPlace(page)).toHaveCount(1);
    await twice(page, NAMES[1], 200_000, ms);
    expect(await left(page)).toEqual([NAMES[2], NAMES[3]]);
  });

test("what others add meanwhile moves no Take back under the finger", async ({
  page,
}) => {
  await bought(page);
  const at = await twice(page, NAMES[1], 100_000, 400);
  const inItsPlace = await held(inPlace(page));
  await typed(page, "eggs", "flour", "butter");
  await expect(tick(page, "butter")).toBeVisible();
  await frame(page);
  await inItsPlace();
  await tapAt(page, 102_000, at);
  await frame(page);
  expect(await under(page, at)).toBeNull();
  await tapAt(page, 200_000, await placeOf(back(page, NAMES[0])));
  await expect(inPlace(page)).toHaveCount(2);
  expect(await left(page)).toEqual([NAMES[2], NAMES[3]]);
});

test("a list that cannot be read moves no Take back under the finger", async ({
  page,
}) => {
  await bought(page);
  const at = await placeOf(back(page, NAMES[1]));
  const inItsPlace = await held(back(page, NAMES[1]));
  const list = "**/api/shopping-list";
  const note = page.getByText("This may not be the latest list");
  await page.route(list, (route) => route.fulfill({ status: 500 }));
  await expect(note).toBeVisible();
  await inItsPlace();
  await tapAt(page, 100_000, at);
  await expect(inPlace(page)).toHaveCount(1);
  await tapAt(page, 103_000, at);
  await page.unroute(list);
  await expect(note).toHaveCount(0);
  await expect(tick(page, NAMES[1])).toBeVisible();
  await inItsPlace();
  await tapAt(page, 106_000, at);
  await page.route(list, (route) => route.fulfill({ status: 500 }));
  await expect(note).toBeVisible();
  await inItsPlace();
  await tapAt(page, 109_000, at);
  await page.unroute(list);
  await tapAt(page, 200_000, await placeOf(back(page, NAMES[0])));
  await expect(inPlace(page)).toHaveCount(2);
  expect(await left(page)).toEqual([NAMES[2], NAMES[3]]);
});

test("a purchase whose answer came after a reload keeps its place", async ({
  page,
}) => {
  await bought(page);
  const undo = "**/received-purchases/*/undo";
  // Each read of the list that works sends the undo again, and one sent during the reload got past the
  // block. So the list does not answer either until the page is new.
  const list = "**/api/shopping-list";
  for (const each of [undo, list])
    await page.route(each, (route) => route.abort());
  await back(page, NAMES[1]).tap();
  await expect(page.getByText(/last change .* is not saved yet/)).toBeVisible();
  await page.reload();
  await page.unroute(list);
  await page.getByText("Bought lately").tap();
  await expect(back(page, NAMES[1])).toBeVisible();
  await page.unroute(undo);
  await expect(inPlace(page)).toHaveCount(1);
  await expect(back(page)).toHaveCount(3);
});

for (const text of [100, 200])
  test(`how it looks with text at ${text}%`, async ({ page }) => {
    await bought(page);
    await page.addStyleTag({ content: `:root { font-size: ${text}% }` });
    const row = page.getByRole("listitem").filter({ has: back(page) });
    const tall = async () => (await row.nth(1).boundingBox())!.height;
    const before = await tall();
    await back(page, NAMES[1]).tap();
    await expect(inPlace(page)).toBeVisible();
    const kept = page.getByRole("listitem").filter({ has: inPlace(page) });
    expect((await kept.boundingBox())!.height).toBeCloseTo(before, 0);
    await expectNoSideways(page);
    await expectTouchable(page);
    await expectReadable(page);
    await page.screenshot({ path: `shots/r01c2g6-${text}.png` });
    // It is gone once the section was closed.
    await page.getByText("Bought lately").tap();
    await page.getByText("Bought lately").tap();
    await expect(back(page)).toHaveCount(3);
    await expect(inPlace(page)).toHaveCount(0);
  });

const undos = (page: Page) =>
  page
    .getByRole("list", { name: "History of Egg" })
    .getByRole("button", { name: /^Undo/ });
const eggs = async (page: Page) =>
  Number((await kept(page, "food:egg")).balances[0].value);
const add = (page: Page, amount: string) =>
  change(page, "food:egg", { action: "add", amount, unit: "unit" });
/** The history of eggs that were bought four times, 8 of them last. Tells which changes it asks to undo. */
async function eggHistory(page: Page) {
  await ownClock(page);
  await asOnAnIPhone(page);
  await register(page, { chef: true });
  for (const amount of ["1", "2", "4", "8"]) await add(page, amount);
  await place(page, "Stock").tap();
  await page.getByRole("searchbox").fill("egg");
  await page
    .getByRole("list", { name: "Stock" })
    .getByRole("button", { name: /^Egg / })
    .tap();
  await openPart(page, "History", (control) => control.tap());
  await expect(undos(page)).toHaveCount(4);
  const asked: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /stock\/change$/.test(request.url()))
      asked.push(request.postDataJSON().reverse_id);
  });
  return asked;
}

for (const ms of GAPS)
  test(`two taps on Undo of a change to the stock, ${ms} ms apart`, async ({
    page,
  }) => {
    const asked = await eggHistory(page);
    let start = 100_000;
    // The second, the last, the second again and the newest.
    for (const [nth, left] of [
      [1, 11],
      [2, 10],
      [1, 8],
      [0, 0],
    ]) {
      const count = await undos(page).count();
      const at = await placeOf(undos(page).nth(nth));
      const inItsPlace = await held(undos(page).nth(nth));
      await tapAt(page, start, at);
      await expect(undos(page)).toHaveCount(count - 1);
      await frame(page);
      await inItsPlace();
      await tapAt(page, start + ms, at);
      await frame(page);
      expect(asked).toHaveLength(5 - count);
      expect(await eggs(page)).toBe(left);
      start += 100_000;
    }
    // It says all that happened, the newest first.
    const rows = page
      .getByRole("list", { name: "History of Egg" })
      .getByRole("listitem");
    await expect(rows).toHaveText([
      ...[1, 2, 3, 4].map(() => /^Undone/),
      ...[1, 2, 3, 4].map(() => /^Added.* · Taken back$/),
    ]);
  });

test("what others add to the stock moves no other Undo under the finger", async ({
  context,
  page,
}) => {
  const asked = await eggHistory(page);
  const at = await placeOf(undos(page).nth(2));
  const inItsPlace = await held(undos(page).nth(2));
  // This page has not heard of it, so the first tap is refused.
  await add(page, "16");
  await tapAt(page, 100_000, at);
  await expect(undos(page)).toHaveCount(5);
  await frame(page);
  await inItsPlace();
  await tapAt(page, 102_000, at);
  await expect(undos(page)).toHaveCount(4);
  expect(await eggs(page)).toBe(29);
  await add(page, "32");
  await context.setOffline(true);
  await context.setOffline(false);
  await expect(undos(page)).toHaveCount(5);
  await frame(page);
  await inItsPlace();
  await tapAt(page, 104_000, at);
  await frame(page);
  expect(await eggs(page)).toBe(61);
  expect(asked).toHaveLength(2);
  expect(new Set(asked).size).toBe(1);
});

test("stock that is read late moves no other Undo under the finger", async ({
  page,
}) => {
  const asked = await eggHistory(page);
  const egg = page
    .getByRole("list", { name: "Stock" })
    .getByRole("button", { name: /^Egg / });
  // The food is in sight too. It gets the focus once the button has gone, and it says more, on one
  // line more, once the stock is read.
  await egg.evaluate((node) => node.scrollIntoView({ block: "start" }));
  const at = await middle(undos(page).nth(1));
  const inItsPlace = await held(undos(page).nth(1));
  let read = () => undefined as void;
  const late = new Promise<void>((done) => (read = done));
  await page.route("**/api/stock?view=all", async (route) => {
    await late;
    await route.continue();
  });
  await tapAt(page, 100_000, at);
  await expect(undos(page)).toHaveCount(3);
  await expect(egg).toBeFocused();
  await inItsPlace();
  const { height } = (await egg.boundingBox())!;
  read();
  await expect
    .poll(async () => (await egg.boundingBox())!.height)
    .toBeGreaterThan(height);
  await frame(page);
  await inItsPlace();
  await tapAt(page, 102_000, at);
  await frame(page);
  expect(asked).toHaveLength(1);
  expect(await eggs(page)).toBe(11);
});

test("an answer that got lost moves no other Undo under the finger", async ({
  context,
  page,
}) => {
  const asked = await eggHistory(page);
  const at = await placeOf(undos(page).nth(1));
  const inItsPlace = await held(undos(page).nth(1));
  await page.route("**/api/stock/change", (route) => route.abort());
  await tapAt(page, 100_000, at);
  const box = page.getByText(/^It is not certain that Egg/);
  await expect(box).toBeVisible();
  await inItsPlace();
  await page.unroute("**/api/stock/change");
  // It is sent again by itself.
  await context.setOffline(true);
  await context.setOffline(false);
  await expect(box).toHaveCount(0);
  await expect(undos(page)).toHaveCount(3);
  await frame(page);
  await inItsPlace();
  await tapAt(page, 102_000, at);
  await frame(page);
  expect(new Set(asked).size).toBe(1);
  expect(await eggs(page)).toBe(11);
});
