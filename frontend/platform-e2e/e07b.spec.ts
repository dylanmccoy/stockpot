import {
  expect,
  type Locator,
  type Page,
  type PlaywrightTestArgs,
} from "@playwright/test";
import {
  call,
  dish,
  fits,
  focusShows,
  make,
  mash,
  press,
  twoDevices,
} from "./cooking";
import {
  onEachDevice,
  register,
  test,
  openCooks,
  tap,
  signOut,
} from "./fixtures";

type Timer = { id: string; label: string; deadline_at: string | null };
type Session = {
  id: string;
  version: number;
  timers: Timer[];
  checks: object[];
  paused_at: string | null;
};
const button = (page: Page | Locator, name: string | RegExp) =>
  page.getByRole("button", { name });
const box = (page: Page, name: string) => page.getByRole("checkbox", { name });
const melt = "Step 1 of Mash, 1 of 2: Melt the butter.";
const rest = "Step 2 of Mash, 1 of 2: Let it rest.";
const timers = (page: Page) => page.getByRole("region", { name: "Timers" });

/** Starts cooking two dishes of mash, away from the screen under test. */
async function cook(page: Page) {
  const made = await make(page, mash);
  const body = {
    multiplier: "1",
    dishes: ["one", "two"].map((id) => ({
      ...dish(made),
      id,
      selections: {},
      component_choices: [],
    })),
  };
  const { preview_digest } = await call<{ preview_digest: string }>(
    page,
    "POST",
    "/meals/preview",
    { ...body, operation_id: undefined },
  );
  const { id } = await call<Session>(page, "POST", "/cook-sessions", {
    ...body,
    preview_digest,
  });
  const url = "/cook-sessions/" + id;
  return {
    now: (device = page) => call<Session>(device, "GET", url),
    write: async (path: string, body: object = {}) => {
      const { version } = await call<Session>(page, "GET", url);
      return call<Session>(page, "POST", url + path, { version, ...body });
    },
  };
}
async function open(page: Page) {
  await openCooks(page);
  await button(page, /^Resume Mash, Mash/).click();
  await expect(timers(page)).toBeVisible();
}
/** The seconds the first counting timer shows. */
async function left(page: Page) {
  const text = await timers(page)
    .getByText(/^[\d:]+$/)
    .first()
    .innerText();
  return text.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
}
/** Counts the wake locks this page holds. */
async function watchWakeLock(page: Page) {
  await page.addInitScript(() => {
    const wake = { held: 0 };
    Object.assign(window, { wake });
    Object.defineProperty(navigator, "wakeLock", {
      configurable: true,
      value: {
        async request() {
          wake.held++;
          const lock = Object.assign(new EventTarget(), {
            released: false,
            async release() {
              if (lock.released) return;
              lock.released = true;
              wake.held--;
            },
          });
          return lock;
        },
      },
    });
  });
  return () =>
    page.evaluate(
      () => (window as unknown as { wake: { held: number } }).wake.held,
    );
}

test("a reload and a second device recover deadlines and checks without private storage", async ({
  browser,
  page,
}) => {
  // The tab keeps its sign-in but can hold no draft.
  await page.addInitScript(() => {
    const keep = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key.startsWith("stockpot.")) throw new Error("Storage is full");
      keep.call(this, key, value);
    };
  });
  const other = await twoDevices(browser, page);
  const session = await cook(page);
  await open(page);
  await timers(page).getByText("Start a timer").click();
  await page.getByLabel("Timer name").fill("Simmer");
  await page.getByLabel("Minutes").fill("10");
  await page.getByLabel("Step (optional)").selectOption("Melt in Mash, 2 of 2");
  await button(page, "Start timer").click();
  await expect(
    button(page, "Pause Simmer, Melt in Mash, 2 of 2"),
  ).toBeVisible();
  await box(page, melt).check();
  await expect(button(page, "Mash, 1 of 2 · 1 of 3 checked")).toBeVisible();
  await button(page, "Pause cooking").click();
  await expect(page.getByText("Cooking is paused")).toBeVisible();
  const before = await session.now();

  await page.reload();
  await open(page);
  await open(other);
  for (const device of [page, other]) {
    await expect(timers(device)).toContainText(/Simmer\s*Melt in Mash, 2 of 2/);
    await expect(box(device, melt)).toBeChecked();
    await expect(device.getByText("Cooking is paused")).toBeVisible();
    const due = Date.parse(before.timers[0].deadline_at!) - Date.now();
    expect(Math.abs((await left(device)) - due / 1000)).toBeLessThan(3);
  }
  const after = await session.now(other);
  expect(after.version).toBe(before.version);
  expect(after.timers).toEqual(before.timers);
  await other.context().close();
});

test("the countdown follows the server and sends nothing", async ({ page }) => {
  // This device is five minutes fast.
  await page.clock.install({ time: Date.now() + 5 * 60_000 });
  await register(page);
  const session = await cook(page);
  await session.write("/timers", { label: "Boil", duration_seconds: 600 });
  await open(page);
  expect(Math.abs((await left(page)) - 600)).toBeLessThan(5);
  // The bar asks for the cooks every few seconds. Without an answer it waits, and what is counted
  // here is this page alone. The frame also asks every few minutes whether the app was updated.
  const LIST = /\/api\/cook-sessions$/;
  const APP = new URL("/", page.url()).href;
  await page.route(LIST, () => undefined);
  const sent: string[] = [];
  page.on("request", (request) => {
    if (!LIST.test(request.url()) && request.url() !== APP)
      sent.push(request.url());
  });
  await page.clock.runFor(60_000);
  expect(Math.abs((await left(page)) - 540)).toBeLessThan(8);
  await page.clock.runFor(11 * 60_000);
  await expect(timers(page)).toContainText(/Boil is done\s*2 min ago/);
  await expect(button(timers(page), "Stop Boil")).toBeVisible();
  await expect(box(page, melt)).not.toBeChecked();
  expect(sent).toEqual([]);
  await page.screenshot({ path: "shots/e07b/overdue.png", fullPage: true });
});

test("checks and timers on two devices never block each other", async ({
  browser,
  page,
}) => {
  const other = await twoDevices(browser, page);
  const session = await cook(page);
  await open(page);
  await open(other);
  // Neither hears of the other one by itself.
  for (const device of [page, other])
    await device.route("**/api/cook-sessions", (route) => route.abort());
  await box(page, melt).check();
  await expect(button(page, "Mash, 1 of 2 · 1 of 3 checked")).toBeVisible();
  // This device has not heard of the check.
  await timers(other).getByText("Start a timer").click();
  await other.getByLabel("Timer name").fill("Boil");
  await other.getByLabel("Minutes").fill("10");
  await button(other, "Start timer").click();
  await expect(button(other, "Pause Boil")).toBeVisible();
  await expect(box(other, melt)).toBeChecked();
  // Nor the other one of the timer.
  await box(page, rest).check();
  await expect(button(page, "Mash, 1 of 2 · 2 of 3 checked")).toBeVisible();
  await button(page, "Pause Boil").click();
  await expect(timers(page)).toContainText(/\d+:\d\d · paused/);
  for (const device of [page, other])
    await expect(
      device.getByRole("region", { name: "Changed on another device" }),
    ).toHaveCount(0);

  // Both act on the same timer. Its own state decides, and a paused one can be cancelled.
  await button(other, "Cancel this timer Boil").click();
  await expect(timers(other)).toContainText("No timers.");
  await button(page, "Resume Boil").click();
  await expect(timers(page)).toContainText("No timers.");
  expect((await session.now()).timers).toEqual([]);
  await other.context().close();
});

const byKeyboard = async ({ page }: PlaywrightTestArgs) => {
  await register(page);
  const session = await cook(page);
  await open(page);
  await press(
    page,
    timers(page).locator("summary").filter({ hasText: "Start a timer" }),
  );
  for (const [name, text] of [
    ["Timer name", "Boil"],
    ["Minutes", "10"],
  ]) {
    await page.keyboard.press("Tab");
    await expect(page.getByLabel(name)).toBeFocused();
    await page.keyboard.type(text);
  }
  await press(page, button(page, "Start timer"));
  await expect(button(page, "Pause Boil")).toBeVisible();
  await expect(page.getByLabel("Timer name")).toBeFocused();
  await press(page, button(page, "Pause Boil"));
  await expect(button(page, "Resume Boil")).toBeFocused();
  expect(await focusShows(page)).toBe(true);
  await page.keyboard.press("Enter");
  await expect(button(page, "Pause Boil")).toBeFocused();
  await press(page, button(page, "Cancel this timer Boil"));
  await expect(timers(page)).toContainText("No timers.");
  await expect(page.getByRole("heading", { name: "Timers" })).toBeFocused();
  await press(page, button(page, "Pause cooking"));
  await expect(button(page, "Resume cooking")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(button(page, "Pause cooking")).toBeFocused();
  expect((await session.now()).paused_at).toBeNull();

  await session.write("/timers", { label: "Rest", duration_seconds: 1 });
  await expect(button(timers(page), "Stop Rest")).toBeVisible();
  // It can have been Pause until now, and a press within a second could be meant for that.
  // eslint-disable-next-line no-restricted-syntax -- The wait is the rule under test.
  await page.waitForTimeout(1100);
  await press(page, button(timers(page), "Stop Rest"));
  await expect(timers(page)).toContainText("No timers.");
  await expect(page.getByRole("heading", { name: "Timers" })).toBeFocused();
};

test("signing out releases the lock and keeps the deadline", async ({
  browser,
  page,
}) => {
  const held = await watchWakeLock(page);
  const other = await twoDevices(browser, page);
  const session = await cook(page);
  await session.write("/timers", {
    label: "Secret boil",
    duration_seconds: 600,
  });
  const { deadline_at } = (await session.now()).timers[0];
  await open(page);
  await expect(page.getByText("The screen is staying awake.")).toBeVisible();
  expect(await held()).toBe(1);
  await button(page, "Cooking now").click();
  await expect.poll(held).toBe(0);
  await button(page, /^Resume Mash, Mash/).click();
  await expect.poll(held).toBe(1);

  // A check that cannot be sent leaves a draft to clear.
  await page.route("**/api/cook-sessions/*", (route) =>
    route.request().method() === "PATCH" ? route.abort() : route.continue(),
  );
  await box(page, melt).click();
  await expect(button(page, "Save checks again")).toBeVisible();
  const kept = () => page.evaluate(() => JSON.stringify(sessionStorage));
  expect(await kept()).toContain("cook-session");
  await signOut(page);
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(await held()).toBe(0);
  expect(await kept()).toBe("{}");
  const [still] = (await session.now(other)).timers;
  expect(still.deadline_at).toBe(deadline_at);
  await other.context().close();
});

onEachDevice(() => {
  test("timers and guidance by keyboard", byKeyboard);

  test("timers and guidance by touch", async ({ page }) => {
    await register(page);
    const session = await cook(page);
    await openCooks(page, tap);
    await button(page, /^Resume Mash, Mash/).tap();
    await timers(page).getByText("Start a timer").tap();
    await page.getByLabel("Timer name").fill("Simmer the potatoes");
    await page.getByLabel("Minutes").fill("10");
    await page
      .getByLabel("Step (optional)")
      .selectOption("Rest in Mash, 2 of 2");
    await fits(page);
    await page.screenshot({
      path: `shots/e07b/start-${page.viewportSize()!.width}.png`,
      fullPage: true,
    });
    await button(page, "Start timer").tap();
    const name = "Simmer the potatoes, Rest in Mash, 2 of 2";
    await button(page, "Pause " + name).tap();
    await expect(timers(page)).toContainText(" · paused");
    await button(page, "Pause cooking").tap();
    await expect(page.getByText("Cooking is paused")).toBeVisible();
    await session.write("/timers", { label: "Rest", duration_seconds: 1 });
    await session.write("/timers", { label: "Chill", duration_seconds: 5400 });
    await expect(button(timers(page), "Stop Rest")).toBeVisible();
    await fits(page);
    await page.screenshot({
      path: `shots/e07b/timers-${page.viewportSize()!.width}.png`,
      fullPage: true,
    });
    await button(page, "Resume " + name).tap();
    await button(page, "Cancel this timer " + name).tap();
    // It can have been Pause until now, and a tap within a second could be meant for that.
    // eslint-disable-next-line no-restricted-syntax -- The wait is the rule under test.
    await page.waitForTimeout(1100);
    await button(timers(page), "Stop Rest").tap();
    await openCooks(page, tap);
    await expect(page.getByText("Cooking is paused")).toHaveCount(0);
    expect((await session.now()).timers.map((t) => t.label)).toEqual(["Chill"]);
  });
});
