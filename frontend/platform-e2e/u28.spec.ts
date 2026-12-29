import { mkdirSync } from "node:fs";
import { expect, type Locator, type Page } from "@playwright/test";
import { addresses, GROUPS } from "./addresses";
import { cook } from "./cooking";
import { curry, makeRecipe } from "./curry";
import { butter, call, chain } from "./dinners";
import { inWebKit, openMore, register, SCREENS, tap, test } from "./fixtures";
import { imported, recipePage } from "./imports";
import { expectFocusShown, pressEnter } from "./keyboard";
import { fromMenu, openLine, recipeLoaded, settingsLoaded } from "./loaded";
import { expectNoSideways, expectTouchable } from "./looks";
import { makePdfs } from "./paper";
import { frame } from "./taps";

// The edges of an iPhone (U28). WebKit has no insets here, so a test sets the variables of the
// theme that read them. “the insets of the device” sets real ones, in Chromium. These run in
// Chromium and in WebKit, the engine of Safari.

type Edges = { top: number; right: number; bottom: number; left: number };
const NONE: Edges = { top: 0, right: 0, bottom: 0, left: 0 };
const UPRIGHT = { ...SCREENS.phone, edges: { ...NONE, top: 59, bottom: 34 } };
const TURNED = {
  ...{ width: 844, height: 390 },
  edges: { top: 0, right: 59, bottom: 21, left: 59 },
};
/** The phone as it is held, for the page that is open and each one after it. */
async function hold(page: Page, phone: typeof UPRIGHT) {
  const { edges, width, height } = phone;
  await page.setViewportSize({ width, height });
  const put = (edges: Edges) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(
      `:root { ${Object.entries(edges)
        .map(([side, px]) => `--spacing-edge-${side}: ${px}px;`)
        .join(" ")} }`,
    );
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  };
  await page.addInitScript(put, edges);
  await page.evaluate(put, edges);
}

const button = (part: Page | Locator, name: string | RegExp) =>
  part.getByRole("button", { name, exact: typeof name === "string" });
const popup = (page: Page, name: string | RegExp) =>
  page.getByRole("dialog", { name });
const menu = (page: Page) => page.getByRole("navigation", { name: "Pages" });
const timers = (page: Page) =>
  page.getByRole("region", { name: "Cooking now" });
const message = (page: Page) => page.locator("[data-own]").first();
const box = async (part: Locator) => {
  const { x, y, width, height } = (await part.boundingBox())!;
  return { left: x, top: y, right: x + width, bottom: y + height };
};
const CLOVES = "3 cloves garlic, minced";

/** It is clear of every inset, and a finger at its edges reaches it. */
async function expectClear(page: Page, control: Locator, phone = UPRIGHT) {
  const { edges, width, height } = phone;
  const looked = async () => {
    // Each time, because a sheet grows once its last words are in.
    await control.scrollIntoViewIfNeeded();
    const { left, top, right, bottom } = await box(control);
    return [
      top >= edges.top - 0.5 || `top ${top}`,
      left >= edges.left - 0.5 || `left ${left}`,
      right <= width - edges.right + 0.5 || `right ${right}`,
      bottom <= height - edges.bottom + 0.5 || `bottom ${bottom}`,
      ...(await control.evaluate((node) => {
        const { left, right, top, bottom } = node.getBoundingClientRect();
        return [top + 1.5, (top + bottom) / 2, bottom - 1.5].map((y) => {
          const hit = document.elementFromPoint((left + right) / 2, y);
          return node.contains(hit) || `covered at ${y} by ${hit?.outerHTML}`;
        });
      })),
    ];
  };
  await expect
    .poll(async () => (await looked()).filter((each) => each !== true))
    .toEqual([]);
}
/** What of the page can be seen under an inset: words, controls and pictures. */
const under = (page: Page, sides: Array<keyof Edges>, phone: typeof UPRIGHT) =>
  page.evaluate(
    ({ sides, edges, width, height }) => {
      const words = [...document.querySelectorAll<HTMLElement>("body *")]
        .filter((node) => node.checkVisibility({ visibilityProperty: true }))
        .flatMap((node) => {
          if (node.matches("button, input, select, textarea, img, svg"))
            return [{ node, box: node.getBoundingClientRect(), words: false }];
          return [...node.childNodes]
            .filter((each) => each.nodeType === 3 && each.textContent?.trim())
            .flatMap((each) => {
              const range = document.createRange();
              range.selectNodeContents(each);
              return [...range.getClientRects()].map((box) => ({
                node,
                box,
                words: true,
              }));
            });
        });
      return words.flatMap(({ node, box, words }) => {
        let { left, right, top, bottom } = box;
        // What a box that scrolls cuts off is not seen.
        for (
          let around = words ? node : node.parentElement;
          around && around !== document.body;
          around = around.parentElement
        ) {
          if (getComputedStyle(around).overflowX === "visible") continue;
          const edge = around.getBoundingClientRect();
          left = Math.max(left, edge.left);
          right = Math.min(right, edge.right);
          top = Math.max(top, edge.top);
          bottom = Math.min(bottom, edge.bottom);
        }
        // Words for a screen reader alone are 1 px.
        if (right - left < 2 || bottom - top < 2) return [];
        const at = { top, left, right: width - right, bottom: height - bottom };
        return sides
          .filter((side) => at[side] < edges[side] - 0.5)
          .map((side) => `${side} ${at[side]} · ${node.textContent}`);
      });
    },
    { sides, ...phone },
  );

/** The color of the screen at one place. */
async function colorAt(page: Page, x: number, y: number) {
  const shot = await page.screenshot({
    clip: { x, y, width: 1, height: 1 },
    scale: "css",
  });
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = "data:image/png;base64," + data;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const pen = canvas.getContext("2d")!;
    pen.drawImage(image, 0, 0);
    return [...pen.getImageData(0, 0, 1, 1).data.slice(0, 3)].join();
  }, shot.toString("base64"));
}
/** The color of this box goes on from its end to the edge of the screen. */
async function expectToEdge(page: Page, part: Locator, phone = UPRIGHT) {
  const colorOf = () =>
    part.evaluate((node) =>
      /\d+, \d+, \d+/
        .exec(getComputedStyle(node).backgroundColor)![0]
        .replaceAll(" ", ""),
    );
  const { left, right } = await box(part);
  for (const x of [left + 3, (left + right) / 2, right - 3])
    for (const up of [1, phone.edges.bottom / 2, phone.edges.bottom - 1])
      // Kitchen view changes its theme a moment after the device does.
      await expect(async () =>
        expect(
          await colorAt(page, Math.floor(x), Math.floor(phone.height - up)),
          `${up} px above the edge`,
        ).toBe(await colorOf()),
      ).toPass({ timeout: 5_000 });
}

/** A recipe of a new cook, open on its page. */
async function reading(page: Page, phone = UPRIGHT) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await register(page, { chef: true });
  await hold(page, phone);
  const { id } = await makeRecipe(page, curry());
  await page.goto("/recipes/" + id);
  await recipeLoaded(page);
  return id;
}
async function kitchen(page: Page) {
  await fromMenu(page, "Kitchen view", tap);
  await settingsLoaded(page);
}
const somethingCooks = (page: Page) =>
  cook(page, [chain("Rice", [butter("10")], ["Boil"])]);
/** A question in its own window, about something with a name this long. */
async function question(page: Page, letters = 6, press = tap) {
  const name = "Food 8 ".repeat(Math.ceil(letters / 7)).trim();
  const learned = (n: number) => ({
    ...{ subject: `food:${n}`, subject_name: n === 8 ? name : `Food ${n}` },
    ...{ value: `food:${n}`, value_name: `Food ${n}`, origin: "manual" },
    ...{ reason: "", confidence: 0, candidate: null },
    counts: { deliberate: 0, passive: 0 },
  });
  await page.route("**/api/learning/**", (route) =>
    route.fulfill({
      json: {
        ...{ capability: "food.choice", scope: "personal" },
        ...{ enabled: true, active_version: 1 },
        versions: [{ version: 1, rule: {} }],
        preferences: Array.from({ length: 9 }, (_, n) => learned(n)),
      },
    }),
  );
  await page.goto("/settings");
  await press(page.getByRole("link", { name: "Open what the app learned" }));
  await press(button(page, "Reset " + name));
  const asked = page
    .locator("[role=dialog][data-ui]")
    .filter({ visible: true });
  await expect(button(asked, "Reset")).toBeVisible();
  return asked;
}
/** Archives the recipe, which says so with an Undo for ten seconds. */
async function archived(page: Page, id: string) {
  await page.goto("/recipes/" + id);
  await recipeLoaded(page);
  await fromMenu(page, "Archive", tap);
  await tap(button(popup(page, "Archive this recipe?"), "Archive"));
  await expect(message(page)).toContainText("Recipe archived");
}

test.describe("an upright phone, by touch", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });

  test("the bottom", async ({ page }) => {
    const id = await reading(page);
    for (const place of await menu(page).getByRole("link").all())
      await expectClear(page, place);
    const sheet = await openLine(page, CLOVES, tap);
    await expectClear(page, button(sheet, "Review ingredient"));
    await tap(button(sheet, "Close"));

    const asked = await question(page);
    await expectClear(page, button(asked, "Reset"));
    await tap(button(asked, "Close"));

    await archived(page, id);
    await expectClear(page, button(message(page), "Close message"));
  });

  test("the bar of what cooks", async ({ page }) => {
    const id = await reading(page);
    await somethingCooks(page);
    await page.goto("/recipes/" + id);
    await recipeLoaded(page);
    await kitchen(page);
    await expect(menu(page)).toHaveCount(0);
    await expectClear(
      page,
      timers(page)
        .getByRole("link")
        .or(timers(page).getByRole("button"))
        .last(),
    );
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await expectToEdge(page, timers(page));
    }
  });

  test("the top", async ({ page }) => {
    const id = await reading(page);
    await expectClear(page, page.getByRole("link", { name: "Stockpot" }));
    await expectClear(page, page.getByRole("link", { name: "Settings" }));
    expect(await under(page, ["top"], UPRIGHT)).toEqual([]);
    // As high as a sheet can be.
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    const sheet = await openLine(page, CLOVES, tap);
    await expectClear(page, button(sheet, "Close"));

    await archived(page, id);
    // With a sheet open it goes to the top.
    await openLine(page, CLOVES, tap);
    await expect
      .poll(async () => (await box(message(page))).top)
      .toBe(UPRIGHT.edges.top + 12);
  });

  test("the insets of the device", async ({ page }) => {
    await reading(page, { ...UPRIGHT, edges: NONE });
    // Without it an iPhone keeps the page inside its edges, and says that they are 0.
    await expect(page.locator("meta[name=viewport]")).toHaveAttribute(
      "content",
      /viewport-fit=cover/,
    );
    if (inWebKit(page)) return;
    const device = await page.context().newPage();
    await device.setViewportSize(SCREENS.phone);
    await (
      await page.context().newCDPSession(device)
    ).send("Emulation.setSafeAreaInsetsOverride", {
      insets: { top: 59, right: 11, bottom: 34, left: 7 },
    });
    await device.goto(page.url());
    await expect(menu(device)).toBeVisible();
    const last = menu(device).getByRole("link").last();
    await expect
      .poll(async () => SCREENS.phone.height - (await box(last)).bottom)
      .toBe(38);
    expect(
      (await box(device.getByRole("link", { name: "Stockpot" }))).top,
    ).toBe(63);
    const { left, right } = await box(menu(device));
    expect([left, SCREENS.phone.width - right]).toEqual([7, 11]);
  });

  test("a message counts the room once", async ({ page }) => {
    const id = await reading(page);
    const gap = async () =>
      (await box(menu(page))).top - (await box(message(page))).bottom;
    await archived(page, id);
    await expect.poll(gap).toBe(12);
    await hold(page, { ...UPRIGHT, edges: NONE });
    await expect.poll(gap).toBe(12);
    await hold(page, UPRIGHT);
    await expect.poll(gap).toBe(12);
  });

  test("a message in kitchen view", async ({ page }) => {
    const id = await reading(page);
    await archived(page, id);
    await kitchen(page);
    await expect
      .poll(async () => UPRIGHT.height - (await box(message(page))).bottom)
      .toBe(46);
  });

  test("a message that stays until the answer", async ({ page }) => {
    const recipe_id = await reading(page);
    const { id } = await call<{ id: string }>(page, "POST", "/cook-sessions", {
      ...{ recipe_id, scale: "1" },
    });
    await page.goto(`/cooking/${id}/finish`);
    await tap(button(page, "Done"));
    await expect(message(page)).toContainText("Saved");
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route("**/api/cook-records/meals/*/undo", async (route) => {
      await held;
      await route.continue();
    });
    await tap(button(message(page), "Undo"));
    const waits = page
      .locator("[data-own]")
      .filter({ hasText: "Taking it back…" });
    await expect
      .poll(async () => (await box(menu(page))).top - (await box(waits)).bottom)
      .toBe(12);
    // Without loading the page again, which would end it.
    await tap(menu(page).getByRole("link", { name: "Recipes" }));
    await tap(page.locator(`main a[href="/recipes/${recipe_id}"]`).first());
    await recipeLoaded(page);
    await openLine(page, CLOVES, tap);
    // Over a sheet it is at the top, below the clock.
    await expect.poll(async () => (await box(waits)).top).toBe(71);
    await expectClear(page, button(waits, "Close message"));
    answer();
    await expect(waits).toHaveCount(0);
  });

  test("color to the edge", async ({ page }) => {
    await reading(page);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await expectToEdge(page, menu(page));
      const sheet = await openLine(page, CLOVES, tap);
      await expectToEdge(page, sheet);
      await tap(button(sheet, "Close"));
      await expect(sheet).toHaveCount(0);
    }
  });

  test("menus and Change picture", async ({ page }) => {
    await reading(page);
    // At the very end of the room that is left.
    await button(page, "More actions").evaluate((node) =>
      window.scrollBy(0, node.getBoundingClientRect().top - 200),
    );
    await tap(button(page, "More actions"));
    for (const item of await page.getByRole("menuitem").all())
      await expectClear(page, item);
    await tap(page.getByRole("menuitem", { name: "Change picture" }));
    const sheet = popup(page, "Change picture");
    await sheet.locator("input[type=file]:not([capture])").setInputFiles({
      ...{ name: "soup.png", mimeType: "image/png" },
      buffer: await page.screenshot(),
    });
    await expectClear(page, button(sheet, "Save photo"));
    await expectToEdge(page, button(sheet, "Save photo").locator("../.."));
    await sheet.evaluate((node) => (node.scrollTop = node.scrollHeight));
    await expectClear(page, button(sheet, "Save photo"));
  });

  test("a menu that is open while the phone turns", async ({ page }) => {
    await reading(page, TURNED);
    await tap(button(page, "More actions"));
    await hold(page, UPRIGHT);
    await expect
      .poll(async () => (await box(page.getByRole("menu"))).bottom)
      .toBeLessThanOrEqual(UPRIGHT.height - UPRIGHT.edges.bottom);
  });

  test("a question that fills the screen", async ({ page }) => {
    await reading(page);
    const asked = await question(page, 3000);
    const { top, bottom } = await box(asked);
    expect(top).toBeGreaterThanOrEqual(UPRIGHT.edges.top);
    expect(bottom).toBeLessThanOrEqual(UPRIGHT.height - UPRIGHT.edges.bottom);
    await expectClear(page, button(asked, "Close"));
    await expectClear(page, button(asked, "Reset"));
  });

  test("bars that stick to the top", async ({ page }) => {
    const id = await reading(page);
    const leave = button(page, "Exit kitchen view");
    const down = (y: number) => page.evaluate((y) => window.scrollTo(0, y), y);
    await kitchen(page);
    await expectClear(page, leave);
    const first = (await box(leave)).top;
    // What follows starts below the bar, as without an inset.
    expect(
      (await box(page.getByText("Keep screen awake"))).top,
    ).toBeGreaterThan((await box(leave)).bottom);
    await down(500);
    await expectClear(page, leave);
    expect((await box(leave)).top).toBe(first);

    await page.goto(`/recipes/${id}/edit`);
    const save = button(page, "Save recipe");
    await expect(save).toBeVisible();
    const head = page.locator("main header");
    const room = async () => (await box(save)).top - (await box(head)).bottom;
    expect(await room()).toBe(8);
    // Halfway, where a part of the header still shows.
    const { bottom } = await box(head);
    for (const left of [100, 40, 10]) {
      await down(bottom - left);
      await expectClear(page, save);
      // Above the bar is the header or plain page, and no field.
      expect(
        await page.evaluate(
          (top) =>
            [2, top / 2, top - 2].map((y) =>
              document.elementFromPoint(195, y)?.closest("form"),
            ),
          UPRIGHT.edges.top,
        ),
      ).toEqual([null, null, null]);
    }
    await down(1500);
    await expectClear(page, save);
    expect((await box(save)).top).toBe(UPRIGHT.edges.top + 8);
  });

  test("a tool scrolled to the top", async ({ page }) => {
    await reading(page);
    await fromMenu(page, "Change what I use", tap);
    const title = page.getByRole("heading", { name: "Change what I use" });
    await expect(title).toBeInViewport();
    // Right below the clock, with the room above a title.
    await expect
      .poll(async () => {
        const below = (await box(title)).top - UPRIGHT.edges.top;
        return below >= 0 && below < 40;
      })
      .toBe(true);
  });

  test("pages with nothing at the bottom", async ({ page }) => {
    const toEnd = () =>
      page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const last = page
      .locator("main :is(a, button, summary)")
      .filter({ visible: true })
      .last();
    await reading(page);
    await kitchen(page);
    await toEnd();
    await expectClear(page, last);
    // The empty room there takes no press.
    expect(
      await page.evaluate(
        (y) => !!document.elementFromPoint(195, y)?.closest("[data-stays]"),
        UPRIGHT.height - 10,
      ),
    ).toBe(false);

    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
    await page.goto("/");
    const title = page.getByRole("heading", { name: "Stockpot" });
    await expect(title).toBeVisible();
    expect(await under(page, ["top"], UPRIGHT)).toEqual([]);
    await toEnd();
    await expectClear(page, last);
  });

  test("insets of 0 add no room", async ({ page }) => {
    const { width, height } = SCREENS.phone;
    const phone = { width, height, edges: NONE };
    await reading(page, phone);
    const end = async (part: Locator) => height - (await box(part)).bottom;
    const link = menu(page).getByRole("link").first();
    expect(await end(link)).toBe(4);
    expect((await box(page.getByRole("link", { name: "Stockpot" }))).top).toBe(
      4,
    );
    const sheet = await openLine(page, CLOVES, tap);
    const review = button(sheet, "Review ingredient");
    await review.scrollIntoViewIfNeeded();
    await sheet.evaluate((node) => (node.scrollTop = node.scrollHeight));
    expect(await end(review)).toBe(20);
    expect(await end(sheet)).toBe(0);
  });

  test("an ingredient", async ({ page }) => {
    await reading(page);
    const sheet = await openLine(page, CLOVES, tap);
    const review = button(sheet, "Review ingredient");
    await expectClear(page, review);
    await tap(button(sheet, "Close"));
    await expect(sheet).toHaveCount(0);
    await openLine(page, CLOVES, tap);
    await tap(review);
    await expect(page).toHaveURL(/\/edit$/);
  });
});

test.describe("a turned phone, by touch", () => {
  test.use({
    viewport: { width: TURNED.width, height: TURNED.height },
    ...{ hasTouch: true, isMobile: true },
  });
  const sides = ["left", "right"] as const;

  test("the sides", async ({ page }) => {
    const id = await reading(page, TURNED);
    expect(await under(page, [...sides], TURNED)).toEqual([]);
    const sheet = await openLine(page, CLOVES, tap);
    await expectClear(page, button(sheet, "Close"), TURNED);
    await expectClear(page, button(sheet, "Review ingredient"), TURNED);
    expect(await under(page, [...sides], TURNED)).toEqual([]);
    await tap(button(sheet, "Close"));
    await tap(button(page, "More actions"));
    for (const item of await page.getByRole("menuitem").all())
      await expectClear(page, item, TURNED);
    await page.keyboard.press("Escape");
    await archived(page, id);
    expect(await under(page, [...sides], TURNED)).toEqual([]);
    await expectClear(page, button(message(page), "Close message"), TURNED);
    const asked = await question(page, 3000);
    await expectClear(page, button(asked, "Reset"), TURNED);
    expect(await under(page, [...sides], TURNED)).toEqual([]);
  });

  for (const group of GROUPS)
    test(`the sides of each page · ${group}`, async ({ page }) => {
      test.slow();
      await register(page);
      await hold(page, TURNED);
      for (const [address, shown] of (await addresses(page)).groups[group])
        await test.step(address, async () => {
          await page.goto(address);
          await expect(shown(page)).toBeVisible();
          expect(await under(page, [...sides], TURNED)).toEqual([]);
          await expectNoSideways(page);
          // Nothing stays at the bottom here, so the end of the page scrolls clear.
          await expect
            .poll(async () => {
              await page.evaluate(() =>
                window.scrollTo(0, document.body.scrollHeight),
              );
              return under(page, ["bottom"], TURNED);
            })
            .toEqual([]);
        });
    });

  test("notices", async ({ page }) => {
    await reading(page, TURNED);
    // Files of another release.
    await page.route(
      (url) => url.pathname === "/",
      async (route) => {
        if (route.request().isNavigationRequest()) return route.fallback();
        const response = await route.fetch();
        const body = (await response.text()).replace(
          /\/assets\/platform-/g,
          "/assets/platform-new-",
        );
        return route.fulfill({ response, body });
      },
    );
    for (const visible of ["hidden", "visible"])
      await page.evaluate((value) => {
        Object.defineProperty(document, "visibilityState", {
          ...{ configurable: true, value },
        });
        document.dispatchEvent(new Event("visibilitychange"));
      }, visible);
    const load = button(page, "Load the new version");
    await expect(load).toBeVisible();
    await expectClear(page, load, TURNED);
    const toEdge = async (notice: Locator) => {
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        await expectToEdge(page, notice, TURNED);
      }
    };
    await toEdge(load.locator(".."));
    await page.context().setOffline(true);
    const retry = button(page, "Retry connection");
    await expect(retry).toBeVisible();
    await expectClear(page, retry, TURNED);
    await toEdge(retry.locator(".."));
    await page.context().setOffline(false);
  });

  test("Original beside an import", async ({ page }) => {
    await register(page, { chef: true });
    await hold(page, TURNED);
    const { id } = await imported(
      page,
      recipePage({
        title: "Stew",
        ingredients: Array.from({ length: 30 }, (_, n) => `${n + 1} g salt`),
        steps: ["Simmer."],
      }),
    );
    await page.goto("/imports/" + id);
    await tap(button(page, /original/i).first());
    const beside = page.getByRole("complementary", { name: "Original" });
    await expect(beside).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 600));
    const { top, right, bottom } = await box(beside);
    expect(top).toBe(16);
    expect(bottom).toBeLessThanOrEqual(TURNED.height - TURNED.edges.bottom);
    expect(right).toBeLessThanOrEqual(TURNED.width - TURNED.edges.right);
    await expectClear(page, button(beside, "Close the original"), TURNED);
  });
});

/** What became of one finger: whether the app held each move, and whether the browser took it. */
type Felt = { held: boolean[]; taken: number };
/**
 * Moves a finger. In Chromium it is one, through the debugger. Playwright has none for WebKit, where
 * the page gets the events of a finger, so nothing scrolls there.
 */
async function drag(
  page: Page,
  on: Locator,
  [across, down]: [number, number],
  {
    at = [0.5, 0.5],
    /** Another finger that rests this far to the left. */
    second = 0,
    /** Where it goes first, before the way down or across. */
    first = [] as number[][],
  } = {},
): Promise<Felt> {
  const { left, right, top, bottom } = await box(on);
  const x = left + (right - left) * at[0];
  const y = top + (bottom - top) * at[1];
  const path = [
    ...first.map(([across, down]) => [x + across, y + down]),
    ...Array.from({ length: 10 }, (_, i) => [
      x + (across * (i + 1)) / 10,
      y + (down * (i + 1)) / 10,
    ]),
  ];
  if (inWebKit(page))
    return page.evaluate(
      ({ path: [from, ...path], second }) => {
        const target = document.elementFromPoint(from[0], from[1])!;
        const send = (type: string, [clientX, clientY]: number[]) => {
          const event = new Event(type, { bubbles: true, cancelable: true });
          const touches = [{ identifier: 0, target, clientX, clientY }];
          if (second)
            touches.push({
              ...{ identifier: 1, target },
              ...{ clientX: from[0] - second, clientY: from[1] },
            });
          Object.assign(event, {
            touches: type === "touchend" ? [] : touches,
            changedTouches: touches,
          });
          return !target.dispatchEvent(event);
        };
        send("touchstart", from);
        const held = path.map((place) => send("touchmove", place));
        send("touchend", path[path.length - 1]);
        return { held, taken: 0 };
      },
      { path: [[x, y], ...path], second },
    );
  await page.evaluate(() => {
    const felt: Felt = { held: [], taken: 0 };
    const over = new AbortController();
    Object.assign(window, { felt, over });
    const heard = { signal: over.signal, passive: true };
    addEventListener(
      "touchmove",
      (event) => felt.held.push(event.defaultPrevented),
      heard,
    );
    addEventListener("pointercancel", () => felt.taken++, heard);
  });
  // What was scrolled by the test has to be drawn, or the finger still finds the old place.
  await frame(page);
  const debug = await page.context().newCDPSession(page);
  const finger = (
    type: "touchStart" | "touchMove" | "touchEnd",
    at?: number[],
  ) =>
    debug.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: at
        ? [
            { x: at[0], y: at[1], id: 0 },
            ...(second ? [{ x: x - second, y, id: 1 }] : []),
          ]
        : [],
    });
  await finger("touchStart", [x, y]);
  for (const place of path) await finger("touchMove", place);
  await finger("touchEnd");
  await debug.detach();
  return page.evaluate(() => {
    const { felt, over } = window as unknown as {
      felt: Felt;
      over: AbortController;
    };
    over.abort();
    return felt;
  });
}
const scrolled = (part: Locator) => part.evaluate((node) => node.scrollTop);
const placeOf = (page: Page) =>
  page.evaluate(() => [window.location.href, window.scrollY]);

test.describe("pulls and swipes, by touch", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  const DOWN: [number, number] = [0, 200];
  /** The app keeps the whole pull from the browser. */
  async function expectHeld(
    page: Page,
    on: Locator,
    more: { at?: number[]; first?: number[][] } = {},
  ) {
    const before = await placeOf(page);
    const { held, taken } = await drag(page, on, DOWN, more);
    expect(held.length).toBeGreaterThan(1);
    expect(held).not.toContain(false);
    expect(taken).toBe(0);
    expect(await placeOf(page)).toEqual(before);
  }
  const lower = (page: Page) =>
    page.evaluate(() => window.scrollTo(0, 400)).then(() => placeOf(page));

  test("a pull on a sheet stays there", async ({ page }) => {
    await reading(page);
    for (const start of [0, 400]) {
      await page.evaluate((y) => window.scrollTo(0, y), start);
      const sheet = await openLine(page, CLOVES, tap);
      // It has no more than it shows.
      expect(
        await sheet.evaluate((node) => node.scrollHeight - node.clientHeight),
      ).toBe(0);
      await expect(sheet).toHaveCSS("overscroll-behavior-y", "contain");
      await expectHeld(page, sheet.getByRole("heading").first());
      await expectHeld(page, sheet, { at: [0.5, 0.9] });
      // The first move decides for the whole gesture, so also if it goes up or slantwise.
      const title = sheet.getByRole("heading").first();
      await expectHeld(page, title, { first: [[0, -40]] });
      await expectHeld(page, title, { first: [[18, 17]] });
      // The dimmed page above it.
      await expectHeld(page, page.locator("[data-beside]"), {
        at: [0.5, 0.05],
      });
      await expect(sheet).toBeVisible();
      // One with more than it shows, at its top.
      await tap(sheet.locator("summary").filter({ hasText: "More" }).first());
      await expect
        .poll(() => sheet.evaluate((n) => n.scrollHeight - n.clientHeight))
        .toBeGreaterThan(50);
      await sheet.evaluate((node) => (node.scrollTop = 0));
      await expectHeld(page, sheet.getByRole("heading").first());
      expect(await scrolled(sheet)).toBe(0);
      await tap(button(sheet, "Close"));
      await expect(sheet).toHaveCount(0);
    }
    const asked = await question(page);
    await expectHeld(page, asked.getByRole("heading"));
    await expectHeld(page, page.locator("[data-beside]"), { at: [0.5, 0.05] });
    await expect(asked).toBeVisible();
  });

  test("a pull on a message over a sheet", async ({ page }) => {
    const id = await reading(page);
    await archived(page, id);
    const words = message(page).locator("p");
    const alone = await drag(page, words, [0, 60]);
    expect(alone.held).not.toContain(true);
    await openLine(page, CLOVES, tap);
    await expectHeld(page, words);
    // Many of them scroll, and the older ones are above.
    await message(page).evaluate((node) => {
      for (let i = 0; i < 20; i++) node.after(node.cloneNode(true));
    });
    const all = message(page).locator("..");
    await expect
      .poll(() => all.evaluate((n) => n.scrollHeight - n.clientHeight))
      .toBeGreaterThan(100);
    const { held } = await drag(page, all, [0, 60]);
    expect(held).not.toContain(true);
    if (!inWebKit(page)) await expect.poll(() => scrolled(all)).toBeLessThan(0);
  });

  test("the page is free again after a sheet", async ({ page }) => {
    await reading(page);
    const [, before] = await lower(page);
    const sheet = await openLine(page, CLOVES, tap);
    await tap(button(sheet, "Close"));
    await expect(sheet).toHaveCount(0);
    await expect(page.locator("[data-beside]")).toHaveCount(0);
    const styles = () =>
      page.evaluate(() =>
        [document.documentElement, document.body].map(
          ({ style }) => style.overflow + style.overscrollBehavior,
        ),
      );
    await expect.poll(styles).toEqual(["", ""]);
    const { held } = await drag(page, page.locator("body"), [0, 150], {
      at: [0.5, 0.2],
    });
    expect(held).not.toContain(true);
    if (!inWebKit(page))
      await expect
        .poll(async () => (await placeOf(page))[1])
        .toBeLessThan(Number(before) - 50);
  });

  test("a long sheet scrolls to its end", async ({ page }) => {
    await reading(page);
    const sheet = await openLine(page, CLOVES, tap);
    await tap(sheet.locator("summary").filter({ hasText: "More" }).first());
    const left = () =>
      sheet.evaluate(
        (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
      );
    await expect.poll(left).toBeGreaterThan(50);
    const before = await placeOf(page);
    for (let i = 0; i < 12 && (await left()) > 1; i++) {
      const { held } = await drag(page, sheet, [0, -300], { at: [0.5, 0.8] });
      expect(held).not.toContain(true);
      if (inWebKit(page))
        await sheet.evaluate((node) => (node.scrollTop = node.scrollHeight));
    }
    await expect.poll(left).toBeLessThanOrEqual(1);
    // From there a pull is its own.
    const at = await scrolled(sheet);
    const { held } = await drag(page, sheet, DOWN, { at: [0.5, 0.3] });
    expect(held).not.toContain(true);
    if (!inWebKit(page))
      await expect.poll(() => scrolled(sheet)).toBeLessThan(at);
    expect(await placeOf(page)).toEqual(before);
    await page.goBack();
    await expect(sheet).toHaveCount(0);
    expect(await placeOf(page)).toEqual(before);
  });

  test("a sideways swipe loads nothing", async ({ page }) => {
    await reading(page);
    const before = await lower(page);
    let loads = 0;
    page.on("load", () => loads++);
    const line = page
      .locator("main button")
      .filter({ hasText: CLOVES })
      .first();
    await line.scrollIntoViewIfNeeded();
    const swipes: Array<[number, number]> = [
      [200, 0],
      [-200, 0],
      [200, 40],
    ];
    for (const way of swipes) await drag(page, line, way);
    await expect(page.locator("[data-sheet]")).toHaveCount(0);
    const sheet = await openLine(page, CLOVES, tap);
    for (const way of swipes) {
      const { held } = await drag(
        page,
        sheet.getByRole("heading").first(),
        way,
      );
      // A swipe is the browser's, such as the one that goes back.
      expect(held).not.toContain(true);
    }
    await expect(sheet).toBeVisible();
    expect((await placeOf(page))[0]).toBe(before[0]);
    expect(loads).toBe(0);
  });

  test("fields in a sheet", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await register(page, { chef: true });
    // So low that the sheet scrolls too.
    await hold(page, { ...UPRIGHT, height: 420 });
    await page.goto("/recipes");
    await openMore(page, tap);
    await tap(button(page, "Paste or upload a recipe"));
    const sheet = page.locator("[data-sheet]");
    const field = sheet.locator("textarea").first();
    await expect(field).toBeVisible();
    await field.fill(
      Array.from({ length: 80 }, (_, n) => "Line " + n).join("\n"),
    );
    const put = (part: Locator, top: number) =>
      part.evaluate((node, top) => (node.scrollTop = top), top);
    // The field is at its top. In a sheet that is scrolled down, a pull on it is the sheet's.
    await put(field, 0);
    await put(sheet, 60);
    expect(await scrolled(sheet)).toBe(60);
    const passed = await drag(page, field, [0, 60]);
    expect(passed.held).not.toContain(true);
    if (!inWebKit(page))
      await expect.poll(() => scrolled(sheet)).toBeLessThan(60);
    // At the top of both it ends here.
    await put(sheet, 0);
    await expectHeld(page, field);
    // The field itself scrolls both ways.
    await put(field, 300);
    for (const [way, further] of [
      [60, -1],
      [-60, 1],
    ]) {
      const before = await scrolled(field);
      const { held } = await drag(page, field, [0, way]);
      expect(held).not.toContain(true);
      if (!inWebKit(page))
        await expect
          .poll(async () => Math.sign((await scrolled(field)) - before))
          .toBe(further);
    }
  });

  test("a photo and two fingers in a sheet", async ({ page }) => {
    await reading(page);
    await fromMenu(page, "Change picture", tap);
    const sheet = popup(page, "Change picture");
    await sheet.locator("input[type=file]:not([capture])").setInputFiles({
      ...{ name: "soup.png", mimeType: "image/png" },
      buffer: await page.screenshot(),
    });
    const crop = sheet.getByRole("application");
    await expect(crop).toBeVisible();
    // Two fingers are the browser's, which zooms the page.
    const title = sheet.getByRole("heading").first();
    const { held } = await drag(page, title, [0, 60], { second: 80 });
    expect(held).not.toContain(true);
    if (inWebKit(page)) return;
    const photo = () =>
      crop.locator("> div").evaluate(({ style }: HTMLElement) => ({
        width: parseFloat(style.width),
        left: parseFloat(style.left),
        top: parseFloat(style.top),
      }));
    const { width } = await photo();
    await drag(page, crop, [60, 0], { second: 40 });
    await expect.poll(async () => (await photo()).width).toBeGreaterThan(width);
    for (const [way, side, further] of [
      [[0, 30], "top", 1],
      [[0, -30], "top", -1],
      [[30, 0], "left", 1],
      [[-30, 0], "left", -1],
    ] as const) {
      const before = (await photo())[side];
      await drag(page, crop, [...way]);
      await expect
        .poll(async () => Math.sign((await photo())[side] - before))
        .toBe(further);
    }
    expect(await scrolled(sheet)).toBe(0);
  });
});

test("an ingredient by keyboard", async ({ page }) => {
  await reading(page);
  const line = page.locator("main button").filter({ hasText: CLOVES }).first();
  await line.focus();
  await pressEnter(line);
  const sheet = popup(page, CLOVES);
  await expect(button(sheet, "Close")).toBeFocused();
  const review = button(sheet, "Review ingredient");
  await expect(review).toBeVisible();
  for (let i = 0; i < 40; i++) {
    if (await review.evaluate((node) => node === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(review).toBeFocused();
  await expectFocusShown(review);
  await expectClear(page, review);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(line).toBeFocused();
  await expectFocusShown(line);
});

test("no control reached with Tab is under an inset", async ({ page }) => {
  test.slow();
  const id = await reading(page);
  for (const address of [
    `/recipes/${id}`,
    `/recipes/${id}/edit`,
    "/settings",
  ]) {
    await page.goto(address);
    await expect(page.locator("main button").first()).toBeVisible();
    if (address.endsWith(id)) await recipeLoaded(page);
    const seen = new Set<string>();
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press("Tab");
      const [name, top, bottom] = await page.evaluate(() => {
        const node = document.activeElement!;
        const { top, bottom } = node.getBoundingClientRect();
        return [node.outerHTML.slice(0, 80), top, bottom] as const;
      });
      if (name.startsWith("<body")) break;
      seen.add(name);
      expect(top, name).toBeGreaterThanOrEqual(UPRIGHT.edges.top - 0.5);
      expect(bottom, name).toBeLessThanOrEqual(
        UPRIGHT.height - UPRIGHT.edges.bottom + 0.5,
      );
    }
    expect(seen.size).toBeGreaterThan(8);
  }
});

test("paper has no insets", async ({ page }) => {
  await reading(page, { ...UPRIGHT, edges: NONE });
  await fromMenu(page, "Print");
  await expect(page.getByRole("group", { name: "Print" })).toBeVisible();
  await page.emulateMedia({ media: "print" });
  const boxes = () =>
    page.evaluate(() => {
      window.scrollTo(0, 0);
      return (
        [...document.querySelectorAll("main *")]
          // The lid of a pot moves.
          .filter((node) => node.checkVisibility() && !node.closest("svg"))
          .map((node) => {
            const { x, y, width, height } = node.getBoundingClientRect();
            return [node.tagName, x, y, width, height].join();
          })
      );
    });
  const before = await boxes();
  expect(before.length).toBeGreaterThan(20);
  const pdf = async () =>
    // The time that it was made.
    (await page.pdf()).toString("latin1").replace(/\(D:[^)]*\)/g, "");
  const paper = inWebKit(page) ? "" : await pdf();
  await hold(page, UPRIGHT);
  expect(await boxes()).toEqual(before);
  if (!inWebKit(page)) expect(await pdf()).toBe(paper);
  await makePdfs(page, undefined, "u28");
});

test.describe("every size with insets", () => {
  const { edges } = UPRIGHT;
  for (const [name, phone, text] of [
    ["an upright phone", UPRIGHT, 100],
    ["an upright phone with 200% text", UPRIGHT, 200],
    ["a turned phone", TURNED, 100],
    ["390 px without insets", { ...UPRIGHT, edges: NONE }, 100],
    ["768 px without insets", { width: 768, height: 1024, edges: NONE }, 100],
    ["1280 px without insets", { ...SCREENS.desktop, edges: NONE }, 100],
  ] as const)
    test(name, async ({ page }) => {
      await reading(page, phone);
      if (text > 100)
        await page.addStyleTag({ content: `html { font-size: ${text}%; }` });
      const check = async () => {
        await expectNoSideways(page);
        await expectTouchable(page);
      };
      await check();
      for (const place of await menu(page).getByRole("link").all())
        await expectClear(page, place, phone);
      const sheet = await openLine(page, CLOVES);
      await check();
      await expectClear(page, button(sheet, "Review ingredient"), phone);
      await expectClear(page, button(sheet, "Close"), phone);
      if (phone.edges === edges) return;
      await button(sheet, "Close").click();
      await expect(sheet).toHaveCount(0);
      await page.goto("/shopping");
      await expect(page.locator("main")).toBeVisible();
      await check();
    });
});

// `U28_SHOTS=before` takes the same pictures of an older build.
const WHEN = process.env.U28_SHOTS ?? "after";
for (const [kind, phone] of [
  ["insets-390", UPRIGHT],
  ["insets-402", { ...{ width: 402, height: 874 }, edges: UPRIGHT.edges }],
  ["none-390", { ...UPRIGHT, edges: NONE }],
  ["none-1280", { ...SCREENS.desktop, edges: NONE }],
] as const)
  for (const colorScheme of ["light", "dark"] as const)
    test(`pictures · ${kind} · ${colorScheme}`, async ({ page }) => {
      const id = await reading(page, phone);
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      mkdirSync("shots/u28/" + WHEN, { recursive: true });
      const shot = async (what: string) => {
        // The gray lines stand for words that are still on their way.
        await expect(
          page.getByText(/^(Loading|Looking|Working out).*…$/),
        ).toHaveCount(0);
        await page.waitForLoadState("networkidle");
        await page.screenshot({
          path: `shots/u28/${WHEN}/${what}-${kind}-${colorScheme}.png`,
        });
      };
      await shot("recipe");
      const sheet = await openLine(page, CLOVES);
      await expect(button(sheet, "Review ingredient")).toBeVisible();
      await shot("sheet");
      await page.goto("/recipes");
      await expect(page.locator("main a").first()).toBeVisible();
      await shot("recipes");
      await page.goto(`/recipes/${id}/edit`);
      await expect(button(page, "Save recipe")).toBeVisible();
      await shot("editor");
      await somethingCooks(page);
      await page.goto("/recipes/" + id);
      await recipeLoaded(page);
      await fromMenu(page, "Kitchen view");
      await settingsLoaded(page);
      await expect(timers(page)).toBeVisible();
      await shot("kitchen");
      await question(page, 6, (control) => control.click());
      await shot("question");
      await page.evaluate(() => {
        localStorage.clear();
        sessionStorage.clear();
      });
      await page.goto("/");
      await expect(button(page, "Sign in")).toBeVisible();
      await shot("sign-in");
    });
