import { expect, type Locator, type Page } from "@playwright/test";
import { inWebKit, register, SCREENS, tap, test } from "./fixtures";
import { expectFocusShown, pressEnter } from "./keyboard";
import { frame } from "./taps";
import { said } from "./shopping";
import { dayFromNow } from "./pantry";
import { plan, supper } from "./week";

// How long a message stands, on the real clock. Run it in WebKit too, because an iPhone is one.

const PHONE = { viewport: SCREENS.phone, hasTouch: true, isMobile: true };

/** When each message came and was gone, and what the test did meanwhile, in the time of the page. */
type Seen = { came: number; gone?: number; faint: number };
declare global {
  interface Window {
    u29: { messages: Record<string, Seen>; did: Record<string, number> };
  }
}
/** Writes down in the page when messages come and go, so that a slow test changes nothing. */
const watch = (page: Page) =>
  page.evaluate(() => {
    const now = () => performance.now() / 1000;
    const messages: Record<string, Seen> = {};
    window.u29 = { messages, did: {} };
    const nodes = new Map<Element, string>();
    new MutationObserver(() => {
      for (const node of document.querySelectorAll("[data-own]"))
        if (!nodes.has(node)) {
          const said = node.querySelector("p")!.textContent!;
          // The same words can come again.
          const words = messages[said] ? `${said} ${nodes.size}` : said;
          nodes.set(node, words);
          messages[words] = { came: now(), faint: 1 };
        }
      for (const [node, words] of nodes)
        if (!node.isConnected) {
          messages[words].gone ??= now();
          nodes.delete(node);
        }
    }).observe(document.body, { childList: true, subtree: true });
    const fade = () => {
      for (const [node, words] of nodes)
        if (node.hasAttribute("data-ending-style"))
          messages[words].faint = Math.min(
            messages[words].faint,
            Number(getComputedStyle(node).opacity),
          );
      requestAnimationFrame(fade);
    };
    fade();
  });
const open = async (page: Page) => {
  await page.goto("/parts.html");
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  await watch(page);
};
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const undoOf = (page: Page, words: string) =>
  said(page, words).getByRole("button", { name: "Undo" });
const closeOf = (page: Page, words: string) =>
  said(page, words).getByRole("button", { name: "Close message" });
/** The three things that the page of parts can say, and the button for each. */
const SAYS = {
  "Soup removed": "Remove with Undo",
  Counted: "Say what Undo does",
  Saved: "Say it is saved",
};
type Words = keyof typeof SAYS;
/** Says it without a pointer or the focus, which the test moves by itself. */
const speak = async (page: Page, words: Words) => {
  await button(page, SAYS[words]).evaluate((node: HTMLElement) => node.click());
  await expect(said(page, words)).toBeVisible();
};
const did = (page: Page, what: string) =>
  page.evaluate(
    (what) => void (window.u29.did[what] = performance.now() / 1000),
    what,
  );
/** Waits until the page is this many seconds after the message came. */
const until = (page: Page, words: string, seconds: number) =>
  page.waitForFunction(
    ([words, seconds]) =>
      performance.now() / 1000 >= window.u29.messages[words].came + seconds,
    [words, seconds] as const,
    { timeout: 40_000 },
  );
/** Waits until it is gone, and returns how long it stood, or how long after something was done. */
async function stood(page: Page, words: string, after?: string) {
  await expect(said(page, words)).toHaveCount(0, { timeout: 20_000 });
  return page.evaluate(
    ([words, after]) => {
      const { messages, did } = window.u29;
      const { came, gone } = messages[words];
      return gone! - (after === undefined ? came : did[after]);
    },
    [words, after] as const,
  );
}
/** Within this many seconds, and never earlier than the time of a message. */
function expectTime(seconds: number, least = 10, most = least + 1) {
  expect(seconds).toBeGreaterThanOrEqual(least);
  expect(seconds).toBeLessThanOrEqual(most);
}
/** Playwright cannot hide a page. An iPhone may send no focus event after the return. */
const see = (page: Page, state: "hidden" | "visible") =>
  page.evaluate((state) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: state,
    });
    if (state === "hidden") window.dispatchEvent(new FocusEvent("blur"));
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
const centre = async (thing: Locator) => {
  const { x, y, width, height } = (await thing.boundingBox())!;
  return [x + width / 2, y + height / 2] as const;
};

test.describe("by touch", () => {
  test.use(PHONE);

  test("a message left alone", async ({ page }) => {
    await open(page);
    await tap(button(page, "Remove with Undo"));
    await until(page, "Soup removed", 9.5);
    await expect(said(page, "Soup removed")).toBeVisible();
    expectTime(await stood(page, "Soup removed"));
  });

  for (const typed of [false, true])
    test(`its words tapped${typed ? ", after typing in a field" : ""}`, async ({
      page,
    }) => {
      await open(page);
      if (typed) {
        const milk = page.getByRole("textbox", { name: "Milk, in cups" });
        await tap(milk);
        await milk.pressSequentially("2");
      }
      await speak(page, "Soup removed");
      await speak(page, "Saved");
      // The field is far from what is in view now.
      await page.evaluate(() => window.scrollTo(0, 0));
      for (const words of ["Soup removed", "Saved"]) {
        await until(page, words, 3);
        await tap(said(page, words).getByText(words));
      }
      await did(page, "tap");
      for (const words of ["Soup removed", "Saved"])
        expectTime(await stood(page, words));
      expect(await stood(page, "Saved", "tap")).toBeLessThanOrEqual(11);
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
    });

  test("scrolled with a finger", async ({ page }) => {
    test.skip(inWebKit(page), "Playwright can only tap there");
    await open(page);
    await page.setViewportSize({ width: 390, height: 400 });
    for (const words of Object.keys(SAYS) as Words[])
      for (let n = 0; n < 3; n++)
        await button(page, SAYS[words]).evaluate((node: HTMLElement) =>
          node.click(),
        );
    await expect(page.locator("[data-own]")).toHaveCount(9);
    await frame(page);
    const messages = page.getByRole("region", { name: "Notifications" });
    const top = () => messages.evaluate((node) => node.scrollTop);
    const before = await top();
    const debug = await page.context().newCDPSession(page);
    const finger = (
      type: "touchStart" | "touchMove" | "touchEnd",
      y?: number,
    ) =>
      debug.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: y === undefined ? [] : [{ x: 120, y }],
      });
    await finger("touchStart", 150);
    for (let y = 160; y <= 300; y += 10) await finger("touchMove", y);
    await finger("touchEnd");
    await did(page, "finger left");
    await expect.poll(top).not.toBe(before);
    await expect(page.locator("[data-own]")).toHaveCount(0, {
      timeout: 15_000,
    });
    const seen = await page.evaluate(() => window.u29);
    for (const { came, gone } of Object.values(seen.messages)) {
      expect(gone! - came).toBeGreaterThanOrEqual(10);
      expect(gone! - seen.did["finger left"]).toBeLessThanOrEqual(11);
    }
  });

  test("three messages", async ({ page }) => {
    await open(page);
    await speak(page, "Soup removed");
    await until(page, "Soup removed", 2);
    await speak(page, "Counted");
    await until(page, "Soup removed", 4);
    await speak(page, "Saved");
    for (const words of Object.keys(SAYS)) expectTime(await stood(page, words));
  });

  test("Undo on one of two", async ({ page }) => {
    await open(page);
    await tap(button(page, "Remove with Undo"));
    await tap(button(page, "Say what Undo does"));
    await until(page, "Soup removed", 3);
    await tap(undoOf(page, "Counted"));
    await expect(page.getByText("Undone 1 time")).toBeVisible();
    expectTime(await stood(page, "Soup removed"));
  });

  test("back from the background", async ({ page }) => {
    await open(page);
    await speak(page, "Soup removed");
    await until(page, "Soup removed", 4);
    await see(page, "hidden");
    await did(page, "hidden");
    await speak(page, "Saved");
    await until(page, "Soup removed", 16);
    await see(page, "visible");
    await did(page, "back");
    // At most the quarter of a second that a step takes is counted too little or too much.
    expectTime(await stood(page, "Soup removed", "back"), 5.5, 7);
    expectTime(await stood(page, "Saved", "back"), 9.5, 11);
  });

  test("a window without the focus", async ({ page }) => {
    await open(page);
    await speak(page, "Soup removed");
    await page.evaluate(() => window.dispatchEvent(new FocusEvent("blur")));
    await speak(page, "Saved");
    for (const words of ["Soup removed", "Saved"])
      expectTime(await stood(page, words));
  });

  test("Close message by touch", async ({ page }) => {
    await open(page);
    await speak(page, "Soup removed");
    await speak(page, "Saved");
    await tap(closeOf(page, "Saved"));
    expect(await stood(page, "Saved")).toBeLessThan(10);
    expectTime(await stood(page, "Soup removed"));
  });

  test("a removed dinner on Meals", async ({ page }) => {
    await register(page, { chef: true });
    const curry = await supper(page, "Curry");
    await plan(page, 1, { recipe_id: curry.id });
    await page.goto("/meals");
    const row = page
      .locator("li")
      .filter({ has: page.locator("#day-" + dayFromNow(1)) });
    await expect(row.getByRole("link", { name: "Curry" })).toBeVisible();
    await watch(page);
    await tap(page.getByRole("button", { name: /^More for Curry/ }));
    await tap(page.getByRole("menuitem", { name: "Remove" }));
    const message = said(page, "Removed Curry");
    await tap(message.getByText("Removed Curry"));
    const words = (await message.locator("p").textContent())!;
    expectTime(await stood(page, words));
    await expect(row.getByRole("link", { name: "Curry" })).toHaveCount(0);
  });

  for (const reducedMotion of ["no-preference", "reduce"] as const)
    test(`it fades, and with reduced motion it only goes · ${reducedMotion}`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion });
      await open(page);
      await speak(page, "Soup removed");
      await tap(said(page, "Soup removed").getByText("Soup removed"));
      expectTime(await stood(page, "Soup removed"));
      const faint = await page.evaluate(
        () => window.u29.messages["Soup removed"].faint,
      );
      if (reducedMotion === "reduce") expect(faint).toBe(1);
      else expect(faint).toBeLessThan(1);
    });
});

test.describe("by mouse and keyboard", () => {
  test.use({ viewport: SCREENS.desktop });

  test("a mouse holds all messages", async ({ page }) => {
    await open(page);
    await page.mouse.move(5, 5);
    await speak(page, "Soup removed");
    await until(page, "Soup removed", 2);
    await speak(page, "Counted");
    await until(page, "Soup removed", 4);
    await speak(page, "Saved");
    await until(page, "Soup removed", 6);
    await page.mouse.move(...(await centre(said(page, "Saved"))));
    await until(page, "Soup removed", 20);
    for (const words of Object.keys(SAYS))
      await expect(said(page, words)).toBeVisible();
    await page.mouse.move(5, 5);
    for (const words of Object.keys(SAYS)) {
      expectTime(await stood(page, words), 23, 25);
    }
  });

  test("a message closed under a mouse that rests", async ({ page }) => {
    await open(page);
    await speak(page, "Soup removed");
    await speak(page, "Saved");
    // The older message is above, so the place of the newer one is empty then.
    const older = closeOf(page, "Soup removed");
    await page.mouse.move(...(await centre(older)));
    await until(page, "Soup removed", 11);
    await older.click();
    await did(page, "close");
    expectTime(await stood(page, "Saved", "close"), 5, 11);
  });

  test("visible keyboard focus holds all messages", async ({ page }) => {
    await open(page);
    await speak(page, "Soup removed");
    await speak(page, "Saved");
    await page.keyboard.press("F6");
    const undo = undoOf(page, "Soup removed");
    await expect(async () => {
      await page.keyboard.press("Tab");
      await expect(undo).toBeFocused({ timeout: 100 });
    }).toPass({ timeout: 5_000 });
    await until(page, "Saved", 13);
    await expectFocusShown(undo);
    await expect(said(page, "Saved")).toBeVisible();
    await page.keyboard.press("F6");
    await did(page, "left");
    for (const words of ["Soup removed", "Saved"])
      expect(await stood(page, words, "left")).toBeLessThanOrEqual(11);
  });
});

for (const how of ["touch", "mouse", "keyboard"] as const)
  test.describe(() => {
    test.use(how === "touch" ? PHONE : { viewport: SCREENS.desktop });
    const act = {
      touch: tap,
      mouse: (control: Locator) => control.click(),
      keyboard: pressEnter,
    }[how];

    test(`Undo while a message fades, by ${how}`, async ({ page }) => {
      await open(page);
      // Long enough to press twice.
      await page.addStyleTag({
        content: "[data-ending-style] { transition-duration: 4s !important }",
      });
      await speak(page, "Counted");
      await until(page, "Counted", 10);
      await expect(page.locator("[data-ending-style]")).toHaveCount(1);
      await act(undoOf(page, "Counted"));
      await act(undoOf(page, "Counted"));
      await expect(page.getByText("Undone 1 time")).toBeVisible();
      expect(await stood(page, "Counted")).toBeGreaterThanOrEqual(10);
      await expect(page.getByText("Undone 1 time")).toBeVisible();
    });

    test(`Undo late, and Close message, by ${how}`, async ({ page }) => {
      await open(page);
      await speak(page, "Counted");
      if (how === "touch") await until(page, "Counted", 8);
      else {
        // Held for longer than its time.
        if (how === "mouse") await undoOf(page, "Counted").hover();
        else {
          await page.keyboard.press("F6");
          await expect(async () => {
            await page.keyboard.press("Tab");
            await expect(undoOf(page, "Counted")).toBeFocused({
              timeout: 100,
            });
          }).toPass({ timeout: 5_000 });
        }
        await until(page, "Counted", 12);
      }
      if (how === "keyboard") await page.keyboard.press("Enter");
      else await act(undoOf(page, "Counted"));
      await expect(page.getByText("Undone 1 time")).toBeVisible();
      await stood(page, "Counted");
      await speak(page, "Saved");
      await act(closeOf(page, "Saved"));
      expect(await stood(page, "Saved")).toBeLessThan(10);
    });
  });
