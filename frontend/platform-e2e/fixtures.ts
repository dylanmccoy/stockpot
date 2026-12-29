import { randomUUID } from "node:crypto";
import { test as base, type Locator, type Page } from "@playwright/test";
import { watchFrozen } from "./frozen";

/**
 * A new person in dev mode, where the technical tools show. With `chef` they start as anyone does,
 * from the form. In dev mode the page is opened once, already signed in. Opening it for the form and
 * again for the mode cost about a second in each test.
 */
export async function register(page: Page, { chef = false } = {}) {
  const username = "fixture_" + randomUUID();
  if (!chef) return registerInDevMode(page, username);
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await page.getByRole("button", { name: "New recipe" }).waitFor();
  recipesByButton(page);
}

async function registerInDevMode(page: Page, username: string) {
  const registered = await page.request.post("/api/register", {
    headers: { "X-Registration-Code": "p01-fixture" },
    data: { username, password: "password123" },
  });
  if (!registered.ok()) throw new Error(await registered.text());
  const { token } = (await registered.json()) as { token: string };
  await chooseDevMode(page, "/api/preferences/interface", token);
  // What `startSignIn` in src/platform/signIn.ts stores.
  const signedIn = await page.addInitScript((token) => {
    localStorage.setItem("stockpot.sign-in", token);
    sessionStorage.setItem("platform-token-shared", "1");
    sessionStorage.setItem("platform-token", token);
  }, token);
  await page.goto("/platform.html");
  await signedIn.dispose(); // A later page keeps what the app itself stored.
  recipesByButton(page);
  await page.getByRole("button", { name: "New recipe" }).waitFor();
}

async function chooseDevMode(page: Page, url: string, token: string | null) {
  const headers = { Authorization: "Bearer " + token };
  const { version } = await (await page.request.get(url, { headers })).json();
  const saved = await page.request.put(url, {
    headers,
    data: { operation_id: randomUUID(), version, mode: "dev" },
  });
  if (!saved.ok()) throw new Error(await saved.text());
}

const byButton = new WeakSet<Page>();
/**
 * The cards of Recipes are links. Most journeys are older and ask for a recipe as a button, so
 * that finds its card too.
 */
function recipesByButton(page: Page) {
  if (byButton.has(page)) return;
  byButton.add(page);
  const byRole = page.getByRole.bind(page);
  page.getByRole = (role, options) => {
    const found = byRole(role, options);
    if (role !== "button" || !options?.name) return found;
    const cards = byRole("list", { name: "Recipes", exact: true });
    return found.or(cards.getByRole("link", options));
  };
}

/** Turns dev mode on for the person this tab shows, and opens the page again with it. */
export async function devMode(page: Page) {
  recipesByButton(page);
  await page.getByRole("button", { name: "New recipe" }).waitFor();
  const url = new URL("/api/preferences/interface", page.url()).href;
  await chooseDevMode(page, url, await tabToken(page));
  await page.reload();
  await page.getByRole("button", { name: "New recipe" }).waitFor();
}

/** The way to Settings in the menu. */
export const settings = (page: Page) =>
  page.getByRole("link", { name: "Settings", exact: true });

/** Signs out in Settings. Whoever signs in next starts on Recipes. */
export async function signOut(
  page: Page,
  press = (control: Locator) => control.click(),
) {
  await press(settings(page));
  await press(page.getByRole("button", { name: "Sign out" }));
}

/** One of the four places in the menu. Shopping says how much there is to buy. */
export const place = (
  page: Page,
  name: "Recipes" | "Meals" | "Shopping" | "Stock",
) =>
  page.getByRole("navigation", { name: "Pages" }).getByRole("link", {
    name: name === "Shopping" ? /^Shopping(, \d+ to buy)?$/ : name,
    exact: true,
  });

export const tap = (control: Locator) => control.tap();

/** Whether the test runs in WebKit, for the few things that Playwright cannot do there. */
export const inWebKit = (page: Page) =>
  page.context().browser()?.browserType().name() === "webkit";

/** Opens the saved meals, which Meals has a link to. */
export async function openMeals(
  page: Page,
  press = (control: Locator) => control.click(),
) {
  await press(place(page, "Meals"));
  await press(page.getByRole("link", { name: "Saved meals" }));
}

/** Opens Recipes from the menu and waits for the list. A reload stays on the page it was on. */
export async function openLibrary(
  page: Page,
  press = (control: Locator) => control.click(),
) {
  await press(place(page, "Recipes"));
  recipesByButton(page);
  await page.getByRole("button", { name: "New recipe" }).waitFor();
  await page.getByText("Loading your recipes…").waitFor({ state: "hidden" });
}

/** Opens “More” on Recipes, where the rarer ways to a recipe are. */
export const openMore = (
  page: Page,
  press = (control: Locator) => control.click(),
) => press(page.locator("summary").filter({ hasText: /More$/ }));

/** Opens the rarer fields of the recipe editor, such as the reason of a revision. */
export const openRarer = (page: Page) =>
  page.locator("summary").filter({ hasText: "More about this recipe" }).click();

/** The control that opens or closes the outputs and linked recipes, closed while there are none. */
export const linksInEditor = (page: Page) =>
  page.locator("summary").filter({ hasText: "Outputs and linked recipes" });

/**
 * Opens the list of cooks. The bar leads to one cook, and only that one's own page to the list. So
 * this changes the address inside the app, which keeps what the tab holds.
 */
export async function openCooks(
  page: Page,
  press = (control: Locator) => control.click(),
) {
  await openLibrary(page, press);
  await page.evaluate(() => {
    history.pushState(null, "", "/cooking");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await page.getByRole("heading", { name: "Cooking now" }).waitFor();
}

/** The sign-in of the person this tab shows. */
export const tabToken = (page: Page) =>
  page.evaluate(() => sessionStorage.getItem("platform-token"));

/** All that this browser stores. The random token is left out, as it can hold any text by chance. */
export const storedText = async (page: Page) => {
  const token = await tabToken(page);
  const stored = await page.evaluate(
    () => JSON.stringify(sessionStorage) + JSON.stringify(localStorage),
  );
  return token ? stored.replaceAll(token, "") : stored;
};

/**
 * Keeps every request of a page that takes routes. When its last route goes, Playwright with Chromium
 * can lose a request that is on its way, which then never ends. An empty route stays on the context.
 */
export function keepRequests(page: Page) {
  const route = page.route.bind(page);
  let kept: Promise<unknown> | undefined;
  page.route = async (...args) => {
    kept ??= page
      .context()
      .route("**/no-such-address", (nothing) => nothing.fallback());
    await kept;
    return route(...args);
  };
}

/**
 * Opens or reloads a page once more if the app cancelled it. After some saves the app goes back by itself,
 * and Chromium then drops a reload that has just begun. A test cannot see that step coming.
 */
export function keepReloads(page: Page) {
  const again = <T>(open: () => Promise<T>) =>
    open().catch((error: Error) => {
      if (!error.message.includes("net::ERR_ABORTED")) throw error;
      return open();
    });
  const reload = page.reload.bind(page);
  const goto = page.goto.bind(page);
  page.reload = (...args) => again(() => reload(...args));
  page.goto = (...args) => again(() => goto(...args));
}

/**
 * A test presses one button after the other within a few milliseconds and means each of them. For
 * the app that is a double tap, so here every press comes a second after the one before. It is set on
 * the event itself, because `page.clock` replaces the time of all events. A test that sets `tapAt`
 * says itself when a finger came down.
 */
function eachIsMeant() {
  let presses = 0;
  const later = (event: Event) => {
    if (event.type === "pointerdown") presses++;
    if ("tapAt" in window) return;
    const value = event.timeStamp + presses * 1000;
    Object.defineProperty(event, "timeStamp", { value });
  };
  for (const type of ["pointerdown", "click"])
    window.addEventListener(type, later, true);
}

// Playwright owns the page and its fresh context, including teardown on failure.
export const test = base.extend<{ signedInPage: Page }, { eachIsMeant: void }>({
  // For every page, also those that a test opens itself.
  eachIsMeant: [
    async ({ browser }, runTest) => {
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async (options) => {
        const context = await newContext(options);
        await context.addInitScript(eachIsMeant);
        return context;
      };
      await runTest();
    },
    { scope: "worker", auto: true },
  ],
  page: async ({ page }, runTest, info) => {
    keepRequests(page);
    keepReloads(page);
    // Only in CI, where F02-G2 comes, because a debugger has to be there before the page freezes.
    const whereFrozen = process.env.CI ? await watchFrozen(page) : null;
    await runTest(page);
    if (!whereFrozen || info.status === info.expectedStatus) return;
    const body = await whereFrozen();
    if (body) await info.attach("frozen-page", { body });
  },
  signedInPage: async ({ page }, runTest) => {
    await register(page);
    await runTest(page);
  },
});

/** The sizes that the release checks compare. */
export const SCREENS = {
  phone: { width: 390, height: 844 },
  desktop: { width: 1280, height: 720 },
};
/** The cooking checks need a tablet too. */
export const DEVICES = { ...SCREENS, tablet: { width: 768, height: 1024 } };

/** Runs the tests inside on a phone, a tablet and a desktop, all with touch unless told otherwise. */
export function onEachDevice(define: () => void, hasTouch = true) {
  for (const [device, viewport] of Object.entries(DEVICES))
    test.describe(device, () => {
      test.use({
        viewport,
        hasTouch,
        isMobile: hasTouch && device !== "desktop",
      });
      define();
    });
}
