import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { button, fits, focusShows, press } from "./cooking";
import { register, SCREENS, test } from "./fixtures";

/** A join code of a household whose registration has since closed, and the closed page on this device. */
async function closed(page: Page) {
  await register(page);
  await button(page, "Account").click();
  await button(page, "Make a join code").click();
  const code = await page
    .getByText(/^New join code/)
    .getByRole("strong")
    .textContent();
  await page.route("**/api/health", async (route) => {
    const response = await route.fetch();
    const health = await response.json();
    expect(health.registration_open).toBe(true); // The fixture server's own answer.
    await route.fulfill({
      response,
      json: { ...health, registration_open: false },
    });
  });
  await button(page, "Sign out").click();
  await page.goto("/platform.html");
  await expect(button(page, "Join")).toBeDisabled();
  await expect(page.locator("main")).not.toContainText(/regist/i);
  return { code: code!, username: "bob_" + randomUUID().slice(0, 8) };
}

test("a keyboard user joins and signs in while registration is closed", async ({
  page,
}) => {
  const { code, username } = await closed(page);
  await page.getByLabel("Username").focus();
  await page.keyboard.type(username);
  await page.keyboard.press("Tab");
  await page.keyboard.type("password123");
  await page.keyboard.press("Tab");
  await expect(button(page, "Sign in")).toBeFocused();
  expect(await focusShows(page)).toBe(true);
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Join code")).toBeFocused();
  expect(await focusShows(page)).toBe(true);
  await page.keyboard.type(code);
  await page.keyboard.press("Tab");
  await expect(button(page, "Join")).toBeFocused();
  expect(await focusShows(page)).toBe(true);
  await page.screenshot({ path: "shots/h03-closed-keyboard.png" });
  await page.keyboard.press("Enter");
  await button(page, "New recipe").waitFor();
  await press(page, button(page, "Sign out"));
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill("password123");
  await press(page, button(page, "Sign in"));
  await button(page, "New recipe").waitFor();
});

test.describe("on a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true });

  test("a phone user joins and signs in by touch while registration is closed", async ({
    page,
  }) => {
    const { code, username } = await closed(page);
    await page.getByLabel("Username").tap();
    await page.keyboard.type(username);
    await page.getByLabel("Password").tap();
    await page.keyboard.type("password123");
    await page.getByLabel("Join code").tap();
    await page.keyboard.type(code);
    await fits(page);
    await page.screenshot({
      path: "shots/h03-closed-phone.png",
      fullPage: true,
    });
    await button(page, "Join").tap();
    await button(page, "New recipe").waitFor();
    await button(page, "Sign out").tap();
    await page.getByLabel("Username").fill(username);
    await page.getByLabel("Password").fill("password123");
    await button(page, "Sign in").tap();
    await button(page, "New recipe").waitFor();
  });
});
