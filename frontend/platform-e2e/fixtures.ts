import { randomUUID } from "node:crypto";
import { test as base, type Page } from "@playwright/test";

export async function register(page: Page) {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("fixture_" + randomUUID());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await page.getByRole("button", { name: "New recipe" }).waitFor();
}

// Playwright owns the page and its fresh context, including teardown on failure.
export const test = base.extend<{ signedInPage: Page }>({
  signedInPage: async ({ page }, runTest) => {
    await register(page);
    await runTest(page);
  },
});

/** The sizes that the cooking release checks compare. */
export const DEVICES = {
  phone: { width: 390, height: 844 },
  tablet: { width: 768, height: 1024 },
  desktop: { width: 1280, height: 720 },
};

/** Runs the tests inside at each of those sizes. */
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
