import { randomUUID } from "node:crypto";
import { test as base, type Locator, type Page } from "@playwright/test";

export async function register(page: Page) {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("fixture_" + randomUUID());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await page.getByRole("button", { name: "New recipe" }).waitFor();
}

/** One of the four places in the menu. */
export const place = (
  page: Page,
  name: "Recipes" | "Meals" | "Shopping" | "Stock",
) =>
  page
    .getByRole("navigation", { name: "Pages" })
    .getByRole("link", { name, exact: true });

export const tap = (control: Locator) => control.tap();

/** Opens Recipes from the menu and waits for the list. A reload stays on the page it was on. */
export async function openLibrary(
  page: Page,
  press = (control: Locator) => control.click(),
) {
  await press(place(page, "Recipes"));
  await page.getByRole("heading", { name: "Recipe library" }).waitFor();
  await page.getByText("Loading your recipes…").waitFor({ state: "hidden" });
}

/** Opens the cooks from the menu. It looks for one that began elsewhere only on a page change. */
export async function openCooks(
  page: Page,
  press = (control: Locator) => control.click(),
) {
  await openLibrary(page, press);
  await press(page.getByRole("link", { name: "Resume cooking" }));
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

// Playwright owns the page and its fresh context, including teardown on failure.
export const test = base.extend<{ signedInPage: Page }>({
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
const DEVICES = { ...SCREENS, tablet: { width: 768, height: 1024 } };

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
