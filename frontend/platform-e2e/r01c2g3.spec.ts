import { expect, type Locator, type Page } from "@playwright/test";
import { button, call } from "./dinners";
import { DEVICES, register, test } from "./fixtures";
import { pressEnter } from "./keyboard";
import { recipeLoaded } from "./loaded";
import { openShopping, tick, typed } from "./shopping";

// R01C2-G3. The second tap of a double tap does nothing on what came under the finger meanwhile.

/** Lets a test say when the finger came down, so that a slow machine changes nothing. */
const ownClock = (page: Page) =>
  page.addInitScript(() => {
    const { get } = Object.getOwnPropertyDescriptor(
      Event.prototype,
      "timeStamp",
    )!;
    Object.defineProperty(Event.prototype, "timeStamp", {
      get(this: Event) {
        const { tapAt } = window as { tapAt?: number };
        const now = get!.call(this) as number;
        const press = this.type === "pointerdown" || this.type === "click";
        return press ? (tapAt ?? now) : now;
      },
    });
  });
const tapAt = async (page: Page, at: number, [x, y]: readonly number[]) => {
  await page.evaluate((at) => Object.assign(window, { tapAt: at }), at);
  await page.touchscreen.tap(x, y);
};
const middle = async (control: Locator, down = 0.5) => {
  await control.click({ trial: true });
  const { x, y, width, height } = (await control.boundingBox())!;
  return [x + width / 2, y + height * down] as const;
};
/** The control that a tap there would press now, by its name. */
const under = (page: Page, [x, y]: readonly number[]) =>
  page.evaluate(
    ([x, y]) => {
      const node = document.elementFromPoint(x, y);
      const label = node?.closest("label");
      const found = node?.closest("a, button, summary") ?? label;
      return found?.getAttribute("aria-label") ?? found?.textContent ?? null;
    },
    [x, y],
  );
const cooks = async (page: Page) =>
  (
    await call<{ cook_sessions: Array<{ timers: unknown[] }> }>(
      page,
      "GET",
      "/cook-sessions",
    )
  ).cook_sessions;
const plans = async (page: Page) => {
  const day = (n: number) =>
    new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const { planned_meals } = await call<{ planned_meals: unknown[] }>(
    page,
    "GET",
    `/planned-meals?start_on=${day(-1)}&end_on=${day(9)}`,
  );
  return planned_meals.length;
};
/** Until what a tap changed is drawn. */
const frame = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  );
/** Two recipes, whose first step has a time. */
async function bread(page: Page, more = {}) {
  await ownClock(page);
  await register(page, { chef: true });
  const save = (title: string) =>
    call<{ id: string }>(page, "POST", "/recipes", {
      document: {
        title,
        ingredients: [{ id: "temp:flour", text: "500 g flour" }],
        steps: [{ text: "Bake it for 10 minutes." }, { text: "Serve." }],
        ...more,
      },
    });
  await save("Focaccia");
  return save("Bread");
}
async function cooking(page: Page) {
  const { id } = await bread(page);
  await call(page, "POST", "/cook-sessions", { recipe_id: id, scale: "1" });
  await page.goto("/recipes/" + id);
  await recipeLoaded(page);
  await expect(button(page, "Kitchen view")).toBeVisible();
}
/** Taps, waits for what comes there, and taps again 0.4 s after the first as far as the page knows. */
async function twice(
  page: Page,
  control: Locator,
  next: string | RegExp,
  /** How far down on the control. */
  down?: number,
) {
  const at = await middle(control, down);
  await tapAt(page, 1000, at);
  await expect.poll(() => under(page, at)).toMatch(next);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") writes.push(request.url());
  });
  await tapAt(page, 1400, at);
  // What it would send is on its way by the time that this has its answer.
  await call(page, "GET", "/cook-sessions");
  expect(writes).toEqual([]);
  expect(await under(page, at)).toMatch(next);
  // A tap that is meant for what is there now.
  return () => tapAt(page, 2000, at);
}
const finish = (page: Page) =>
  page.getByRole("article").getByRole("button", { name: "Finish" });

test.describe("on a phone", () => {
  test.use({ viewport: DEVICES.phone, hasTouch: true, isMobile: true });

  test("Cook on an idea of Meals", async ({ page }) => {
    await bread(page);
    await page.goto("/meals");
    const cook = page.getByRole("main").getByRole("button", { name: /^Cook/ });
    const meant = await twice(page, cook.first(), "Kitchen view", 0.9);
    expect((await cooks(page)).map(({ timers }) => timers)).toEqual([[]]);
    await meant();
    await expect(button(page, "Exit kitchen view")).toBeVisible();
  });

  test("Finish on a recipe", async ({ page }) => {
    await cooking(page);
    const meant = await twice(page, finish(page), /^Clean plates/);
    const chosen = page.locator("main [aria-pressed=true]");
    await expect(chosen).toHaveCount(0);
    await meant();
    await expect(chosen).toHaveCount(1);
  });

  test("Exit kitchen view", async ({ page }) => {
    await cooking(page);
    await button(page, "Kitchen view").tap();
    const exit = button(page, "Exit kitchen view");
    const meant = await twice(page, exit, "Stockpot");
    await expect(finish(page)).toBeVisible();
    await meant();
    await expect(page).toHaveURL(/\/recipes$/);
  });
});

test.describe("what lies over the page", () => {
  test.use({ viewport: DEVICES.phone, hasTouch: true, isMobile: true });

  test("Undo below another Undo", async ({ page }) => {
    await bread(page);
    await page.goto("/meals");
    const picks = page.getByRole("button", { name: /^Pick for me/ });
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    for (const n of [1, 2]) {
      const name = (await picks.last().getAttribute("aria-label"))!;
      await picks.last().tap();
      await expect(button(page, name)).toHaveCount(0);
      await expect(undo).toHaveCount(n);
    }
    // The answer comes later than the second tap, so nothing else takes the place.
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route("**/api/planned-meals/**", async (route) => {
      await held;
      await route.continue();
    });
    const lowest = page.getByRole("dialog").filter({ has: undo }).first();
    const at = await middle(lowest.getByRole("button", { name: "Undo" }));
    await tapAt(page, 100_000, at);
    await expect(undo).toHaveCount(1);
    await expect.poll(() => under(page, at)).toBe("Undo");
    await tapAt(page, 100_400, at);
    await frame(page);
    await expect(undo).toHaveCount(1);
    answer();
    await expect.poll(() => plans(page)).toBe(1);
  });

  test("beside a sheet", async ({ page }) => {
    await ownClock(page);
    await register(page, { chef: true });
    await typed(page, "salt", "cream", "milk");
    await openShopping(page);
    await page
      .getByRole("button", { name: /^Details of/ })
      .last()
      .tap();
    const sheet = page.locator("[data-sheet]");
    await expect(sheet).toBeVisible();
    const ticks = page.locator("main input[type=checkbox]");
    const { x, y, height } = (await ticks.first().boundingBox())!;
    const at = [x + 5, y + height / 2] as const;
    await tapAt(page, 100_000, at);
    await expect(sheet).toHaveCount(0);
    await tapAt(page, 100_400, at);
    await frame(page);
    await expect(ticks.first()).not.toBeChecked();
    await tapAt(page, 102_000, at);
    await expect(ticks.first()).toBeChecked();
  });
});

test.describe("presses that are meant", () => {
  test.use({ viewport: DEVICES.phone, hasTouch: true, isMobile: true });

  test("five quick taps on +, and one on − beside it", async ({ page }) => {
    const { id } = await bread(page, { servings: 4 });
    await page.goto("/recipes/" + id);
    await recipeLoaded(page);
    const shown = (words: string) =>
      expect(page.getByRole("status").filter({ hasText: words })).toBeVisible();
    const more = await middle(button(page, "More servings"));
    for (let i = 0; i < 5; i++) await tapAt(page, 1000 + i * 120, more);
    await shown("9 servings");
    await tapAt(page, 1600, await middle(button(page, "Fewer servings")));
    await shown("8 servings");
  });

  test("things on the shopping list, one after the other", async ({ page }) => {
    await ownClock(page);
    await register(page, { chef: true });
    const names = ["salt", "cream", "milk"];
    await typed(page, ...names);
    await openShopping(page);
    let at = 1000;
    for (const name of names)
      await tapAt(page, (at += 150), await middle(tick(page, name)));
    for (const name of names) await expect(tick(page, name)).toBeChecked();
  });

  test("by keyboard, however fast", async ({ page }) => {
    await cooking(page);
    await pressEnter(finish(page));
    const good = page.getByRole("button", { name: /^Clean plates/ });
    await pressEnter(good);
    await expect(good).toHaveAttribute("aria-pressed", "true");
  });
});

test.describe("on a tablet", () => {
  test.use({ viewport: DEVICES.tablet, hasTouch: true, isMobile: true });

  test("Done", async ({ page }) => {
    await cooking(page);
    await finish(page).tap();
    await twice(page, button(page, "Done"), /^Pick for me/);
    // One that is meant, on another day. Its answer comes after that of an earlier one.
    const last = page.getByRole("button", { name: /^Pick for me/ }).last();
    const name = (await last.getAttribute("aria-label"))!;
    await tapAt(page, 2000, await middle(last));
    await expect(button(page, name)).toHaveCount(0);
    await expect.poll(() => plans(page)).toBeGreaterThan(0);
    expect(await plans(page)).toBe(1);
  });
});
