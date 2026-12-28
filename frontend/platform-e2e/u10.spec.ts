import { mkdirSync } from "node:fs";
import {
  expect,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";
import { focusShows, press as byKey, twoDevices } from "./cooking";
import { curry, makeRecipe, type Made } from "./curry";
import { call } from "./dinners";
import {
  devMode,
  onEachDevice,
  openCooks,
  place,
  register,
  SCREENS,
  signOut,
  tap,
  test,
} from "./fixtures";
import { fromMenu, recipeLoaded, saveChoices, settingsLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import { details, inStock, openShopping, said, tick, typed } from "./shopping";

// Cooking as a cook in chef mode meets it. The curry serves 4, and its step 4 is “Add the remaining
// 1 tbsp oil and cook the onion until soft, about 8 minutes.”

type Cook = {
  id: string;
  version: number;
  timers: Array<{ id: string; label: string }>;
  parts: Array<{
    scope_id: string;
    scale: string | null;
    recipe_id: string;
    current_step: { step_number: number } | null;
  }>;
};
const button = (page: Page | Locator, name: string | RegExp) =>
  page.getByRole("button", { name });
const cook = (page: Page) =>
  page.getByRole("button", { name: "Cook", exact: true });
const finish = (page: Page) =>
  page.getByRole("article").getByRole("button", { name: "Finish" });
const panel = (page: Page) => page.getByRole("region", { name: "Now cooking" });
const bar = (page: Page) => page.getByRole("region", { name: "Cooking now" });
const rows = (page: Page) => bar(page).locator(":scope > ul > li");
const steps = (page: Page) => page.getByRole("region", { name: "Steps" });
const eight = (page: Page) =>
  button(steps(page), /^Start a timer of .*8 minutes$/);
const goTo = (page: Page, step: number) =>
  button(steps(page), `Go to step ${step}`);
const atStep = (page: Page, step: number) =>
  expect(panel(page)).toContainText(`Step ${step} of 8`);
const servings = (page: Page, words: string) =>
  expect(page.getByRole("status").filter({ hasText: words })).toBeVisible();
/** Just after it was a running timer, Stop does nothing. */
const stopRice = async (page: Page, then?: string) => {
  const stop = button(bar(page), "Stop Rice");
  await expect(stop).toBeVisible();
  await expect(async () => {
    // It can go between the two.
    if (await stop.count()) await stop.click({ timeout: 500 });
    if (then) await expect(bar(page)).toContainText(then, { timeout: 500 });
    else await expect(stop).toHaveCount(0, { timeout: 500 });
  }).toPass();
};
const QUESTION = /No answer came, so your last press may not have arrived/;

const open = async (page: Page, { id }: { id: string }) => {
  await page.goto("/recipes/" + id);
  await recipeLoaded(page);
};
const cooks = async (page: Page) =>
  (await call<{ cook_sessions: Cook[] }>(page, "GET", "/cook-sessions"))
    .cook_sessions;
/** Starts a cook away from the screen under test, at a step and with timers of these lengths. */
async function start(
  page: Page,
  made: Made,
  {
    scale = "1",
    step = 1,
    timers = {},
  }: { scale?: string; step?: number; timers?: Record<string, number> } = {},
) {
  const { id } = await call<{ id: string }>(page, "POST", "/cook-sessions", {
    recipe_id: made.id,
    scale,
  });
  const now = async () => (await cooks(page)).find((each) => each.id === id)!;
  const { scope_id } = (await now()).parts[0];
  const at = { scope_id, step_id: made.document.steps[step - 1].id };
  if (step > 1)
    await call(page, "POST", `/cook-sessions/${id}/move`, {
      version: 1,
      step: at,
    });
  for (const [label, duration_seconds] of Object.entries(timers))
    await call(page, "POST", `/cook-sessions/${id}/timers`, {
      ...{ version: 1, label, duration_seconds, step: at },
    });
  return { id, now };
}
const chef = async (page: Page, document: object = curry()) => {
  await register(page, { chef: true });
  return makeRecipe(page, document);
};
/** A meal of two dishes on the stove. */
async function dinner(page: Page, first: Made, second: Made) {
  const dish = (id: string, made: Made) => ({
    ...{ id, recipe_id: made.id, revision_id: made.revision_id },
    ...{ factor: "1", included: true, selections: {}, component_choices: [] },
  });
  const body = {
    multiplier: "1",
    dishes: [dish("one", first), dish("two", second)],
  };
  const { preview_digest } = await call<{ preview_digest: string }>(
    page,
    "POST",
    "/meals/preview",
    { ...body, operation_id: undefined },
  );
  return call<{ id: string }>(page, "POST", "/cook-sessions", {
    ...body,
    preview_digest,
  });
}
/** Records everything of a cook, and gives what an Undo needs. */
async function record(page: Page, id: string, scope_id: string) {
  const at = "/cook-sessions/" + id;
  const { version } = await call<Cook>(page, "GET", at);
  const review = await call<{ id: string }>(
    page,
    "POST",
    at + "/cook-reviews",
    { version },
  );
  const made = await call<{ cook_record: { id: string } }>(
    page,
    "POST",
    at + "/complete",
    {
      ...{ version, review_id: review.id, deduct: false, edits: [] },
      dishes: [{ scope_id, rating: null, note: "" }],
    },
  );
  return () =>
    call(page, "POST", `/cook-records/meals/${made.cook_record.id}/undo`, {});
}

/** Stands in for Web Audio before the page loads, and counts the tones. `press` waits for one. */
async function fakeAudio(page: Page, { press = false } = {}) {
  await page.addInitScript((waits) => {
    const audio = { tones: 0, allowed: !waits };
    Object.assign(window, { audio });
    const allow = () => (audio.allowed = true);
    window.addEventListener("pointerup", allow, true);
    // Reaching the button with Tab leaves it there to press.
    window.addEventListener(
      "keydown",
      ({ key }) => key !== "Tab" && allow(),
      true,
    );
    const node = () => ({
      connect: (next: unknown) => next,
      disconnect: () => undefined,
      frequency: { value: 0 },
      gain: {
        setValueAtTime: () => undefined,
        exponentialRampToValueAtTime: () => undefined,
      },
      start: () => void audio.tones++,
      stop: () => undefined,
    });
    class Audio extends EventTarget {
      state = audio.allowed ? "running" : "suspended";
      currentTime = 0;
      destination = {};
      createOscillator = node;
      createGain = node;
      async resume() {
        if (!audio.allowed) return new Promise<void>(() => undefined);
        this.state = "running";
        this.dispatchEvent(new Event("statechange"));
      }
      async suspend() {
        this.state = "suspended";
      }
      async close() {
        this.state = "closed";
      }
    }
    Object.defineProperty(window, "AudioContext", { value: Audio });
  }, press);
  return () =>
    page.evaluate(
      () => (window as unknown as { audio: { tones: number } }).audio.tones,
    );
}

test("one press cooks at the shown servings", async ({ page }) => {
  const made = await chef(page);
  await open(page, made);
  await expect(goTo(page, 1)).toHaveCount(0);
  for (let press = 0; press < 2; press++)
    await button(page, "More servings").click();
  await servings(page, "6 servings");
  const sent: Request[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /cook-sessions/.test(request.url()))
      sent.push(request);
  });
  await cook(page).click();
  await atStep(page, 1);
  await expect(page).toHaveURL(new RegExp(made.id + "$"));
  await servings(page, "6 servings");
  expect(sent.map((request) => request.postDataJSON())).toEqual([
    {
      recipe_id: made.id,
      scale: "3/2",
      // What the page shows of the saved choices, here none.
      plan: { base_revision: made.revision_id, version: 0 },
      operation_id: expect.any(String),
    },
  ]);
  const [running] = await cooks(page);
  expect(running.parts[0].scale).toBe("3/2");
  await expect(cook(page)).toHaveCount(0);
  // Just after it was Cook it does nothing, so a second tap leaves no page.
  await expect(async () => {
    // A slow page may open after the last look.
    if (!page.url().includes("/cooking/"))
      await finish(page).click({ timeout: 500 });
    await expect(page).toHaveURL(/\/cooking\/.+\/finish$/, { timeout: 500 });
  }).toPass();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "How was the curry?",
  );
});

test("a time starts the cook", async ({ page }) => {
  const made = await chef(page);
  await open(page, made);
  await eight(page).dblclick();
  await atStep(page, 4);
  await expect(bar(page)).toContainText(/Cook onion [78]:\d\d/);
  await expect(panel(page)).toContainText(
    "While it cooks: mince the garlic, measure the spices",
  );
  const [running, ...others] = await cooks(page);
  expect([running.timers.length, others]).toEqual([1, []]);
  // Over a second later it is another pot.
  await expect(bar(page)).toContainText(/Cook onion 7:(5[0-8]|[0-4]\d)/);
  await eight(page).click();
  await expect.poll(async () => (await cooks(page))[0].timers.length).toBe(2);
});

test("a reload while cooking", async ({ page }) => {
  const made = await chef(page);
  await start(page, made, { scale: "2", step: 4, timers: { Rice: 600 } });
  await open(page, made);
  await atStep(page, 4);
  await servings(page, "8 servings");
  await page.reload();
  await recipeLoaded(page);
  await atStep(page, 4);
  await servings(page, "8 servings");
  await expect(bar(page)).toContainText(/Rice (10:00|9:\d\d)/);
});

test("a cook from the saved plan", async ({ page }) => {
  // The plan checks the stock first, so this one needs none.
  const made = await chef(page, {
    title: "Boiled water",
    steps: [{ text: "Boil the water for 5 minutes." }],
  });
  await open(page, made);
  await fromMenu(page, "Change what I use");
  const section = page.getByRole("group", { name: "Change what I use" });
  await expect(section).toBeFocused();
  await saveChoices(section);
  await cook(page).click();
  await page.getByRole("link", { name: "Checks and timers" }).click();
  await expect(page).toHaveURL(/\/cooking\//);
  await expect(bar(page)).toContainText("Cooking Boiled water");
  expect(await cooks(page)).toHaveLength(1);
});

/**
 * Keeps the list of cooks from a page until the result is called. The route stays, because taking
 * it away can leave a poll on its way without any answer.
 */
async function hideCooks(page: Page) {
  let hidden = true;
  await page.route("**/api/cook-sessions", (route) =>
    hidden && route.request().method() === "GET"
      ? route.abort()
      : route.fallback(),
  );
  return () => {
    hidden = false;
  };
}

test("someone else cooks for 4", async ({ browser, page }) => {
  const other = await twoDevices(browser, page);
  const made = await makeRecipe(page, curry());
  await open(other, made);
  // Its page has not heard of the cook yet.
  const showCooks = await hideCooks(other);
  await start(page, made);
  for (let press = 0; press < 4; press++)
    await button(other, "More servings").click();
  await servings(other, "8 servings");
  showCooks();
  await expect(panel(other)).toBeVisible();
  await expect(
    other.getByText("You are cooking for 4 servings."),
  ).toBeVisible();
  await button(other, "Back to 4 servings").click();
  await servings(other, "4 servings");
  // A step on one device shows on the other without a press.
  await open(page, made);
  await goTo(other, 6).click();
  await atStep(page, 6);
  await expect(goTo(page, 6).locator("xpath=ancestor::li")).toHaveAttribute(
    "aria-current",
    "step",
  );
  await expect(steps(page).getByText("✓ Done")).toHaveCount(5);
  expect(await cooks(page)).toHaveLength(1);
});

test("stopped on the other device", async ({ browser, page }) => {
  const other = await twoDevices(browser, page);
  const made = await makeRecipe(page, curry());
  await start(page, made, { step: 4, timers: { Rice: 1, Beans: 600 } });
  await open(page, made);
  await place(other, "Stock").click();
  const stop = (device: Page) => button(bar(device), "Stop Rice");
  await expect(stop(other)).toBeVisible();
  await stopRice(page);
  await expect(stop(other)).toHaveCount(0);
  await expect(bar(other)).toContainText("Beans");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

onEachDevice(() => {
  const timers = (page: Page) =>
    page.getByRole("region", { name: "Timers", exact: true });
  const stop = (where: Locator, label: string) =>
    button(where, "Stop " + label);
  /** Where its middle is, once it stands still. */
  const middle = async (control: Locator) => {
    await control.click({ trial: true });
    const { x, y, width, height } = (await control.boundingBox())!;
    return [x + width / 2, y + height / 2] as const;
  };
  /** Starts a cook with timers that end at once, and waits until each can be stopped. */
  const alarms = async (page: Page, labels: string[], own = false) => {
    const made = await chef(page);
    const { id, now } = await start(page, made, {
      timers: Object.fromEntries(labels.map((label) => [label, 1])),
    });
    await expect
      .poll(async () => {
        const { cook_sessions } = await call<{
          cook_sessions: Array<{ timers: Array<{ status: string }> }>;
        }>(page, "GET", "/cook-sessions");
        return cook_sessions[0].timers.map(({ status }) => status);
      })
      .toEqual(labels.map(() => "overdue"));
    // They had ended before the page saw them, so Stop counts at once.
    await page.goto(own ? "/cooking/" + id : "/stock");
    const list = own ? timers(page) : bar(page);
    for (const label of labels) await expect(stop(list, label)).toBeVisible();
    const left = async () => (await now()).timers.map(({ label }) => label);
    return { list, left };
  };

  test("a double tap on Stop leaves the other alarms", async ({ page }) => {
    const { list, left } = await alarms(page, ["Rice", "Pasta", "Eggs"]);
    const at = await middle(stop(list, "Eggs"));
    const next = await middle(stop(list, "Pasta"));
    await page.touchscreen.tap(...at);
    await expect(stop(list, "Eggs")).toHaveCount(0);
    // The second tap, once the first has taken its button away.
    await page.touchscreen.tap(...at);
    // WebKit draws some rows a part of a pixel higher.
    const [x, y] = await middle(stop(list, "Pasta"));
    expect(Math.hypot(x - next[0], y - next[1])).toBeLessThan(1);
    expect(await left()).toEqual(["Rice", "Pasta"]);
    // One that is meant counts at once.
    await page.touchscreen.tap(...next);
    await expect(stop(list, "Pasta")).toHaveCount(0);
    expect(await left()).toEqual(["Rice"]);
    await expect(stop(list, "Rice")).toBeVisible();
    await expect(page).toHaveURL(/\/stock$/);
  });

  test("a double tap on the last Stop opens nothing", async ({ page }) => {
    const { list, left } = await alarms(page, ["Eggs"]);
    const at = await middle(stop(list, "Eggs"));
    const { height } = (await list.boundingBox())!;
    await page.touchscreen.tap(...at);
    await expect(stop(list, "Eggs")).toHaveCount(0);
    await page.touchscreen.tap(...at);
    expect(await left()).toEqual([]);
    // The room goes once no second tap can come.
    const now = async () => (await list.boundingBox())!.height;
    if (page.viewportSize()!.width < 700)
      await expect.poll(now).toBeLessThan(height - 20);
    await expect(page).toHaveURL(/\/stock$/);
  });

  test("a double tap on Stop on the cook's own page", async ({ page }) => {
    const { list, left } = await alarms(page, ["Rice", "Pasta", "Eggs"], true);
    const at = await middle(stop(list, "Rice"));
    await page.touchscreen.tap(...at);
    await expect(stop(list, "Rice")).toHaveCount(0);
    await page.touchscreen.tap(...at);
    expect(await left()).toEqual(["Pasta", "Eggs"]);
    await stop(list, "Pasta").tap();
    await expect(stop(list, "Pasta")).toHaveCount(0);
    expect(await left()).toEqual(["Eggs"]);
  });
});

test("finished, dropped and undone elsewhere", async ({ browser, page }) => {
  const other = await twoDevices(browser, page);
  const made = await makeRecipe(page, curry());
  const first = await start(page, made, { step: 4, timers: { Rice: 1 } });
  await open(other, made);
  await expect(bar(other)).toContainText("Rice is done");
  const { scope_id } = (await first.now()).parts[0];
  const undo = await record(page, first.id, scope_id);
  await expect(
    other.getByText("This cook was finished elsewhere"),
  ).toBeVisible();
  await expect(panel(other)).toHaveCount(0);
  await expect(bar(other)).toHaveCount(0);
  await undo();
  await atStep(other, 4);
  await expect(bar(other)).not.toContainText("Rice");
  await expect(other.getByText(/finished elsewhere/)).toHaveCount(0);
  const [{ id, version }] = await cooks(page);
  await call(page, "POST", `/cook-sessions/${id}/abandon`, { version });
  await expect(
    other.getByText("This cook was dropped elsewhere"),
  ).toBeVisible();
  await expect(panel(other)).toHaveCount(0);
});

test("back to a step whose timer ended", async ({ page }) => {
  const made = await chef(page);
  await start(page, made, { step: 4, timers: { "Cook onion": 1 } });
  await open(page, made);
  await expect(bar(page)).toContainText("Cook onion is done");
  await atStep(page, 5);
  await goTo(page, 4).click();
  await atStep(page, 4);
  // Going back is an answer to the timer too, so it is gone.
  await expect(bar(page)).not.toContainText("Cook onion");
});

test("a meal of two dishes", async ({ page }) => {
  const made = await chef(page);
  const rice = await makeRecipe(page, {
    title: "Rice",
    steps: [{ text: "Rinse the rice." }, { text: "Boil it for 12 minutes." }],
  });
  await dinner(page, made, rice);
  await open(page, rice);
  const part = (name: string) =>
    panel(page).getByRole("group", { name, exact: true });
  await expect(part("Rice")).toContainText("Step 1 of 2");
  await expect(part("Weeknight chicken curry")).toContainText("Step 1 of 8");
  await goTo(page, 2).click();
  await expect(part("Rice")).toContainText("Step 2 of 2");
  await expect(part("Weeknight chicken curry")).toContainText("Step 1 of 8");
  await button(part("Rice"), "Start a timer of 12 minutes").click();
  await expect(bar(page)).toContainText("Step 2 · 12 minutes · Rice");
});

test("kitchen view and the diagram in one tap", async ({ page }) => {
  const made = await chef(page);
  await start(page, made, { step: 4, timers: { Rice: 600 } });
  await open(page, made);
  await page.getByRole("tab", { name: "Diagram" }).click();
  await expect(panel(page)).toBeVisible();
  await button(panel(page), "Kitchen view").click();
  await settingsLoaded(page);
  await expect(panel(page)).toBeVisible();
  await expect(bar(page)).toContainText("Rice");
  await button(page, "Exit kitchen view").click();
  await expect(finish(page)).toBeVisible();
});

test("the cook's own page", async ({ page }) => {
  const made = await chef(page);
  await start(page, made);
  await open(page, made);
  await panel(page).getByRole("link", { name: "Checks and timers" }).click();
  await expect(
    page.getByRole("heading", { name: "Cooking Weeknight chicken curry" }),
  ).toBeVisible();
  // Each line of the recipe, and guided cooking.
  await expect(page.getByRole("checkbox")).toHaveCount(19);
  for (const name of ["Timers", "Finish together"])
    await expect(page.getByRole("region", { name, exact: true })).toBeVisible();
  await expect(button(page, "Drop this cook")).toBeVisible();
  await button(page, "Drop this cook").click();
  await button(page, "Keep it").click();
  await expect(button(page, "Drop this cook")).toBeFocused();
  await button(page, "Drop this cook").click();
  await button(page, "Yes, drop it").click();
  await expect(page.getByText("Dropped.", { exact: true })).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
});

test("lost replies make one cook and one timer", async ({ page }) => {
  const made = await chef(page);
  await open(page, made);
  const bodies: Array<Record<string, unknown>> = [];
  let lose = true;
  let hidden = true;
  await page.route("**/api/cook-sessions**", async (route) => {
    const request = route.request();
    if (request.method() === "GET")
      return hidden ? route.abort() : route.fallback();
    bodies.push(request.postDataJSON() as Record<string, unknown>);
    if (!lose) return route.fallback();
    await route.fetch();
    await route.abort();
  });
  await eight(page).click();
  await expect(page.getByText(QUESTION)).toBeVisible();
  await page.reload();
  await recipeLoaded(page);
  await expect(page.getByText(QUESTION)).toBeVisible();
  // Nothing goes by itself.
  expect(bodies).toHaveLength(1);
  lose = false;
  await eight(page).click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1]).toEqual(bodies[0]);
  hidden = false;
  await atStep(page, 4);
  await expect(page.getByText(QUESTION)).toHaveCount(0);
  const [running, ...others] = await cooks(page);
  expect([running.timers.length, others]).toEqual([1, []]);
});

/** Three cooks with two timers each. One has ended. */
async function busyStove(page: Page) {
  await register(page, { chef: true });
  const made: Made[] = [];
  for (const title of ["Rice", "Beans", "Weeknight chicken curry"])
    made.push(await makeRecipe(page, curry({ title })));
  for (const [i, each] of made.entries())
    await start(page, each, {
      step: 4,
      timers: { ["Step 6 · 10 minutes"]: 600, ["Cook onion"]: i ? 480 : 1 },
    });
  return made;
}
test.describe("on a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });

  for (const large of [false, true])
    test(`three cooks with six timers at 390 px${large ? " with 200% text" : ""}`, async ({
      page,
    }) => {
      const [, , newest] = await busyStove(page);
      // From the start, or the text would grow after the bar has brought its timer into view.
      if (large)
        await page.addInitScript(() =>
          document.addEventListener("DOMContentLoaded", () =>
            document.documentElement.style.setProperty("font-size", "200%"),
          ),
        );
      await open(page, newest);
      await expect(rows(page)).toHaveCount(3);
      expect(
        (await rows(page).allInnerTexts()).map(
          (text) => /Rice|Beans|curry/.exec(text)?.[0],
        ),
      ).toEqual(["curry", "Beans", "Rice"]);
      const timers = bar(page).getByRole("listitem").getByRole("listitem");
      await expect(timers).toHaveCount(6);
      const box = async (part: Locator) => (await part.boundingBox())!;
      // The one that ended has come into view by itself.
      await expect(button(bar(page), "Stop Cook onion")).toBeInViewport();
      for (const timer of await timers.all()) {
        await timer.scrollIntoViewIfNeeded();
        await expect(timer.getByRole("button")).toBeInViewport({ ratio: 0.9 });
      }
      const at = await box(bar(page));
      const menu = await box(page.getByRole("navigation", { name: "Pages" }));
      expect(at.height).toBeLessThanOrEqual(SCREENS.phone.height / 2 + 1);
      expect(at.y + at.height).toBeLessThanOrEqual(menu.y + 1);
      await expectNoSideways(page);
      // The end of the page comes out above it.
      await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
      const last = await box(steps(page).getByRole("listitem").last());
      expect(last.y + last.height).toBeLessThanOrEqual(
        (await box(bar(page))).y,
      );
    });

  test("a message above the bar", async ({ page }) => {
    const made = await busyStove(page);
    const spare = await makeRecipe(page, curry({ title: "Spare" }));
    await open(page, spare);
    await expect(rows(page)).toHaveCount(3);
    await fromMenu(page, "Archive", tap);
    await tap(
      page
        .getByRole("dialog", { name: "Archive this recipe?" })
        .getByRole("button", { name: "Archive" }),
    );
    const undo = button(page, "Undo");
    await expect(undo).toBeVisible();
    // Until it stands still.
    await expect(async () => {
      const message = (await undo.boundingBox())!;
      const below = (await bar(page).boundingBox())!;
      expect(message.y + message.height).toBeLessThanOrEqual(below.y);
      expect(message.y).toBeGreaterThanOrEqual(0);
    }).toPass();
    expect(made).toHaveLength(3);
  });

  for (const large of [false, true])
    test(`beside the shopping list${large ? " with 200% text" : ""}`, async ({
      page,
    }) => {
      await busyStove(page);
      await typed(page, "3 lemons", "2 limes", "1 mango");
      await openShopping(page, tap);
      if (large)
        await page.evaluate(() =>
          document.documentElement.style.setProperty("font-size", "200%"),
        );
      await expect(rows(page)).toHaveCount(3);
      const menu = page.getByRole("navigation", { name: "Pages" });
      await expect(place(page, "Shopping")).toHaveAccessibleName(
        "Shopping, 3 to buy",
      );
      const box = async (part: Locator) => (await part.boundingBox())!;
      /** Each stands wholly below the one before it, once nothing moves. */
      const inOrder = (...parts: Locator[]) =>
        expect(async () => {
          let end = 0;
          for (const part of parts) {
            const { y, height } = await box(part);
            expect(y).toBeGreaterThanOrEqual(end - 1);
            end = y + height;
          }
          expect(end).toBeLessThanOrEqual(SCREENS.phone.height + 1);
        }).toPass();
      const stop = button(bar(page), "Stop Cook onion");
      await expect(stop).toBeInViewport({ ratio: 0.9 });
      await tap(tick(page, "3 lemons"));
      await inOrder(inStock(page), bar(page), menu);
      expect((await box(bar(page))).height).toBeGreaterThan(44);
      // The bar can have less room now, and still shows the last timer, which has ended.
      await expect(stop).toBeInViewport({ ratio: 0.9 });
      await page.setViewportSize({ ...SCREENS.phone, height: 568 });
      await expect(menu).toBeInViewport({ ratio: 1 });
      await page.setViewportSize(SCREENS.phone);
      await expect(stop).toBeInViewport({ ratio: 0.9 });
      await tap(tick(page, "2 limes"));
      await tap(inStock(page));
      const message = said(page, "Bought 2 things");
      await expect(message).toBeVisible();
      await inOrder(message, bar(page), menu);
      expect((await box(bar(page))).height).toBeGreaterThan(44);
      // Large text leaves no line in view until the message has gone.
      if (large) return;
      // A sheet is at the bottom too, so the message goes to the top and stays off the timers.
      await tap(details(page, "1 mango"));
      await expect(page.locator("[data-sheet]")).toBeVisible();
      await expect(async () => {
        expect((await box(message)).y).toBeLessThan(20);
      }).toPass();
      // The sheet hides the rest from roles.
      await inOrder(message, page.locator("[data-cook-bar]"));
    });

  // With ten things to buy the menu takes one more row.
  for (const [things, room] of [
    [0, 100],
    [10, 60],
  ])
    test(`beside the editor with 200% text and ${things} things to buy`, async ({
      page,
    }) => {
      const [, , newest] = await busyStove(page);
      if (things)
        await typed(
          page,
          ...Array.from({ length: things }, (_, i) => "thing " + i),
        );
      await open(page, newest);
      await fromMenu(page, "Edit recipe", tap);
      const save = page.locator("[data-top-bar]");
      await expect(save).toBeVisible();
      await expect(rows(page)).toHaveCount(3);
      await expect(place(page, "Shopping")).toHaveAccessibleName(
        things ? `Shopping, ${things} to buy` : "Shopping",
      );
      await page.evaluate(() =>
        document.documentElement.style.setProperty("font-size", "200%"),
      );
      const box = async (part: Locator) => {
        const { y, height } = (await part.boundingBox())!;
        return { top: y, end: y + height };
      };
      // The field in use shows between what stays at the top and at the bottom.
      const field = page.getByRole("textbox", { name: "Step 1", exact: true });
      await field.focus();
      await expect(async () => {
        const above = await box(save);
        const below = await box(bar(page));
        const at = await box(field);
        expect(below.top - above.end).toBeGreaterThan(room);
        expect(at.end).toBeGreaterThan(above.end + 40);
        expect(at.top).toBeLessThan(below.top - 40);
      }).toPass({ timeout: 10_000 });
      await expect(
        page.getByRole("navigation", { name: "Pages" }),
      ).toBeInViewport({ ratio: 1 });
      // The end of the page comes out above the bar.
      const last = page.locator("summary").last();
      await expect(async () => {
        await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
        expect((await box(last)).end).toBeLessThanOrEqual(
          (await box(bar(page))).top + 1,
        );
      }).toPass({ timeout: 10_000 });
    });

  test("by touch", async ({ page }) => journey(page, tap));
});

test("nothing of the cook on paper", async ({ page }) => {
  const made = await chef(page);
  await start(page, made, { timers: { Rice: 600 } });
  await open(page, made);
  await expect(panel(page)).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(panel(page)).toBeHidden();
  await expect(bar(page)).toBeHidden();
  await expect(steps(page)).toBeVisible();
});

test("a phone that slept", async ({ page }) => {
  await page.clock.install();
  const made = await chef(page);
  await start(page, made, { timers: { Rice: 480 } });
  await open(page, made);
  await expect(bar(page)).toContainText(/Rice (8:00|7:5\d)/);
  // No reply comes, so only the clock of the device tells.
  const showCooks = await hideCooks(page);
  await page.clock.fastForward("03:00");
  await expect(bar(page)).toContainText(/Rice (5:00|4:[45]\d)/);
  await expect(bar(page)).toContainText("this may be out of date");
  showCooks();
  // The server's clock did not jump.
  await expect(bar(page)).toContainText(/Rice (8:00|7:[345]\d)/);
});

test("offline", async ({ context, page }) => {
  const tones = await fakeAudio(page);
  const made = await chef(page);
  await start(page, made, { timers: { Rice: 3 } });
  await open(page, made);
  await expect(bar(page)).toContainText("Rice");
  await context.setOffline(true);
  await expect(bar(page)).toContainText("this may be out of date");
  await expect(bar(page)).toContainText("Rice is done");
  await expect.poll(tones).toBeGreaterThanOrEqual(3);
  await stopRice(page, "Not stopped yet");
  await context.setOffline(false);
  await expect(bar(page)).not.toContainText("this may be out of date");
  await stopRice(page);
});

test("tap to turn on sound", async ({ page }) => {
  const tones = await fakeAudio(page, { press: true });
  const made = await chef(page);
  await start(page, made, { timers: { Rice: 1, Beans: 600 } });
  await open(page, made);
  const turnOn = button(bar(page), "Tap to turn on sound");
  await expect(turnOn).toBeVisible();
  await expect(bar(page)).toContainText("Rice is done");
  await expect(bar(page)).toContainText(/Beans (10:00|9:\d\d)/);
  expect(await tones()).toBe(0);
  await turnOn.click();
  await expect(turnOn).toHaveCount(0);
  await expect.poll(tones).toBeGreaterThanOrEqual(3);
});

/** The list as it is once nobody has touched a cook for 12 hours. `test_platform_b07.py` proves when. */
async function forgotten(page: Page) {
  let asked = true;
  await page.route("**/api/cook-sessions", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const list = await route
      .fetch()
      .then((reply) => reply.json() as Promise<{ cook_sessions: object[] }>)
      .catch(() => null);
    // The test has ended.
    if (!list) return;
    await route.fulfill({
      json: {
        ...list,
        cook_sessions: list.cook_sessions.map((each) => ({
          ...each,
          forgotten: asked,
        })),
      },
    });
  });
  await page.route("**/still-cooking", async (route) => {
    asked = false;
    await route.fallback();
  });
}
test("a forgotten cook asks once", async ({ page }) => {
  const made = await chef(page);
  await start(page, made);
  await forgotten(page);
  await open(page, made);
  const asks = bar(page).getByText("Still cooking Weeknight chicken curry?");
  await expect(asks).toBeVisible();
  await expect(cook(page)).toBeVisible();
  await button(bar(page), "Drop it").click();
  await button(page, "Keep it").click();
  await button(bar(page), "Still cooking").click();
  await expect(asks).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  await place(page, "Stock").click();
  await expect(bar(page)).toContainText("Cooking Weeknight chicken curry");
  await expect(asks).toHaveCount(0);
});

test("the cook of another household", async ({ browser, page }) => {
  const made = await chef(page);
  const { id } = await start(page, made, { timers: { Rice: 600 } });
  const other = await (await browser.newContext()).newPage();
  await register(other, { chef: true });
  await place(other, "Stock").click();
  await openCooks(other);
  await expect(other.getByText("Nothing is being cooked.")).toBeVisible();
  await expect(bar(other)).toHaveCount(0);
  await other.goto("/cooking/" + id);
  await expect(
    other.getByRole("heading", { name: "Page not found" }),
  ).toBeVisible();
  // Whoever signs in next on the same device hears nothing of it either.
  await open(page, made);
  await expect(bar(page)).toContainText("Rice");
  await signOut(page);
  await register(page, { chef: true });
  await expect(bar(page)).toHaveCount(0);
});

test("looking saves nothing", async ({ page }) => {
  await fakeAudio(page, { press: true });
  const made = await chef(page);
  const { now } = await start(page, made, { timers: { Rice: 600 } });
  const before = await now();
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && !/preview$/.test(request.url()))
      writes.push(request.method() + " " + request.url());
  });
  await open(page, made);
  await button(page, "More servings").click();
  await expect(page.getByText("You are cooking for 4 servings.")).toBeVisible();
  await expect(button(page, "Tap to turn on sound")).toHaveCount(0);
  await page.getByRole("tab", { name: "Diagram" }).click();
  await button(panel(page), "Kitchen view").click();
  await settingsLoaded(page);
  expect(writes).toEqual([]);
  expect(await now()).toEqual(before);
  // Cooking makes no new version of the recipe.
  const { revision_id } = await call<Made>(page, "GET", "/recipes/" + made.id);
  expect(revision_id).toBe(made.revision_id);
});

test("states are told in words", async ({ page }) => {
  const made = await chef(page);
  const { id, now } = await start(page, made, {
    step: 4,
    timers: { Beans: 600, Rice: 1 },
  });
  const [{ id: beans }] = (await now()).timers.filter(
    ({ label }) => label === "Beans",
  );
  await call(page, "POST", `/cook-sessions/${id}/timers/${beans}/pause`, {
    version: 1,
  });
  await open(page, made);
  await expect(bar(page)).toContainText(/Beans \d+:\d\d · paused/);
  await expect(bar(page)).toContainText("Rice is done");
  await expect(steps(page).getByText("✓ Done")).toHaveCount(3);
  await expect(steps(page)).toContainText("Current step.");
  const bars = panel(page).getByRole("listitem");
  await expect(bars.filter({ hasText: /^Brown/ })).toHaveText(/done$/);
  await expect(bars.filter({ hasText: /^Cook onion/ })).toHaveText(/now$/);
});

test("no ID in chef mode", async ({ page }) => {
  const made = await chef(page);
  await start(page, made, { scale: "3/2", step: 4, timers: { Rice: 1 } });
  await open(page, made);
  const technical =
    /[0-9a-f]{8}-?[0-9a-f]{4}|food:|temp:|_|\brevision\b|\bversion\b|engineering|abandon|acknowledge|\b[23]\/[23]\b/i;
  // The name of the person is an ID only in these tests.
  const words = async () =>
    (await page.locator("body").innerText()).replace(
      /\bfixture_[\w-]+/g,
      "sam",
    );
  await expect(bar(page)).toContainText("Rice is done");
  expect(await words()).not.toMatch(technical);
  await openCooks(page);
  await expect(button(page, /^Resume Weeknight chicken curry/)).toBeVisible();
  expect(await words()).not.toMatch(technical);
});

// What it looks like and how it is reached, in each of its states.

const STATES = [
  "cooking",
  "plain",
  "meal",
  "kitchen",
  "forgotten",
  "changed",
  "drop",
  "timer",
  "cooks",
  "own",
] as const;
async function inState(page: Page, state: (typeof STATES)[number]) {
  await fakeAudio(page, { press: state === "cooking" });
  const made = await chef(page, curry({ plain: state === "plain" }));
  if (state === "meal")
    await dinner(page, made, await makeRecipe(page, curry({ title: "Dal" })));
  else
    await start(page, made, {
      step: 4,
      timers:
        state === "forgotten"
          ? {}
          : {
              "Cook onion": 480,
              ...(state === "timer" && { Beans: 600 }),
              Rice: 1,
            },
    });
  if (state === "forgotten" || state === "drop") await forgotten(page);
  if (state === "changed")
    await call(page, "PUT", "/recipes/" + made.id, {
      base_revision: made.revision_id,
      document: { ...made.document, title: "Quicker curry" },
    });
  if (state === "cooks" || state === "own") {
    await openCooks(page);
    if (state === "own") await button(page, /^Resume /).click();
    await expect(
      page.getByRole("heading", { level: 1, name: /^Cooking/ }),
    ).toBeVisible();
    if (state === "own") {
      await expect(button(page, "Drop this cook")).toBeVisible();
      await expect(
        button(page.getByRole("region", { name: "Timers" }), "Stop Rice"),
      ).toBeVisible();
    }
    return;
  }
  await open(page, made);
  await expect(bar(page)).toBeVisible();
  if (!["meal", "forgotten"].includes(state))
    await expect(bar(page)).toContainText("Rice is done");
  if (state === "drop") await button(bar(page), "Drop it").click();
  if (state === "kitchen") {
    await button(panel(page), "Kitchen view").click();
    await settingsLoaded(page);
  }
  if (state === "timer") {
    // axe takes no page for covered when the button of an open menu lies at certain points.
    await button(bar(page), /^Beans/).click();
    await expect(page.getByRole("menuitem", { name: "Pause" })).toBeVisible();
  }
  if (state === "changed")
    await expect(
      page.getByText(
        "This recipe changed after cooking started. The cook follows the earlier one, for 4 servings",
      ),
    ).toBeVisible();
}

for (const [device, viewport] of Object.entries(SCREENS))
  test(`layout on a phone and a desktop · ${device}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await inState(page, "cooking");
    const box = async (part: Locator) => (await part.boundingBox())!;
    const top = await box(panel(page));
    const title = await box(page.getByRole("heading", { level: 1 }));
    const list = await box(steps(page));
    expect(title.y + title.height).toBeLessThanOrEqual(top.y);
    expect(top.y + top.height).toBeLessThanOrEqual(list.y);
    // The bar stays at the bottom, with only the menu of a phone below it.
    const menu = page.getByRole("navigation", { name: "Pages" });
    const below = await box(bar(page));
    expect(Math.round(below.y + below.height)).toBe(
      device === "phone" ? Math.round((await box(menu)).y) : viewport.height,
    );
  });

test("the page follows the device", async ({ page }) => {
  await inState(page, "own");
  const background = () =>
    page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await expect.poll(background).toBe("rgb(255, 255, 255)");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(background).toBe("rgb(27, 18, 12)");
});

for (const state of STATES) {
  test(`does not scroll sideways · ${state}`, async ({ page }) => {
    await inState(page, state);
    const fits = () =>
      expect(() => expectNoSideways(page)).toPass({ timeout: 3000 });
    for (const width of [390, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await fits();
    }
    await page.setViewportSize(SCREENS.phone);
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    await fits();
  });

  for (const [device, viewport] of Object.entries(SCREENS))
    test(`contrast, focus, names and target sizes · ${state} · ${device}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await inState(page, state);
      // At the end of the page the bar lies over nothing. Elsewhere axe cannot tell its color.
      await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
      await expectReadable(page);
      await expectTouchable(page);
      const over = page.locator("[role=dialog], [role=alertdialog]");
      const scope = (await over.count()) ? over : page;
      const all = scope
        .locator("a, button, input, select, [role=tab], [role=menuitem]")
        .filter({ visible: true });
      for (const control of await all.all())
        await expect(control).toHaveAccessibleName(/\S/);
      // Nothing moves with reduced motion.
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(
        0,
      );
      mkdirSync("shots/u10/after", { recursive: true });
      // The whole page at once, so that the bar stands at its end.
      const height = await page.evaluate(() => document.body.scrollHeight);
      await page.setViewportSize({ ...viewport, height });
      await page.evaluate(() => scrollTo(0, 0));
      const path = (scheme: string) =>
        `shots/u10/after/${state}-${viewport.width}-${scheme}.png`;
      await page.screenshot({ path: path("light"), fullPage: true });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.screenshot({ path: path("dark"), fullPage: true });
    });
}

/** Cook, a step, a time, each button of a timer, sound and the forgotten question. */
async function journey(page: Page, act: (control: Locator) => Promise<void>) {
  await fakeAudio(page, { press: true });
  const made = await chef(page);
  await open(page, made);
  await act(cook(page));
  await atStep(page, 1);
  await act(goTo(page, 4));
  await atStep(page, 4);
  await act(eight(page));
  const timer = button(bar(page), /^Cook onion/);
  const menu = async (item: string) => {
    await expect(page.getByRole("menu")).toHaveCount(0);
    await act(timer);
    await act(page.getByRole("menuitem", { name: item }));
  };
  await menu("Pause");
  await expect(timer).toContainText("paused");
  await menu("Resume");
  await expect(timer).not.toContainText("paused");
  await menu("Cancel this timer");
  await expect(timer).toHaveCount(0);
  const [{ id }] = await cooks(page);
  await call(page, "POST", `/cook-sessions/${id}/timers`, {
    ...{ version: 1, label: "Rice", duration_seconds: 1, step: null },
  });
  await page.reload();
  await recipeLoaded(page);
  await act(button(bar(page), "Tap to turn on sound"));
  await expect(button(bar(page), "Tap to turn on sound")).toHaveCount(0);
  const stop = button(bar(page), "Stop Rice");
  await expect(stop).toBeVisible();
  await expect(async () => {
    if (await stop.count()) await act(stop);
    await expect(stop).toHaveCount(0, { timeout: 500 });
  }).toPass();
  await forgotten(page);
  await act(button(bar(page), "Still cooking"));
  await expect(panel(page)).toBeVisible();
}
test("by keyboard", async ({ page }) => {
  await journey(page, (control) => byKey(page, control));
  await byKey(page, button(panel(page), "Kitchen view"));
  await settingsLoaded(page);
  expect(await focusShows(page)).toBe(true);
});

test("the tools of dev mode stay", async ({ page }) => {
  const made = await chef(page);
  await start(page, made);
  await place(page, "Recipes").click();
  await devMode(page);
  await open(page, made);
  await expect(panel(page)).toBeVisible();
  await fromMenu(page, "Print");
  await expect(
    page.getByRole("group", { name: "Print", exact: true }),
  ).toBeVisible();
});
