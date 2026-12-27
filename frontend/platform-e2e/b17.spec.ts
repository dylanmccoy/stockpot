import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { button, call, press, tabTo } from "./dinners";
import { SCREENS, signOut, tap, test } from "./fixtures";

const PASSWORD = "pass word 1 ";
type Way = {
  type: (field: Locator, words: string) => Promise<void>;
  press: (control: Locator) => Promise<void>;
};
const ways = (page: Page): Record<string, Way> => ({
  keyboard: {
    type: async (field, words) => {
      await tabTo(page, field);
      await page.keyboard.type(words);
    },
    press: (control) => press(page, control),
  },
  touch: {
    type: async (field, words) => {
      await tap(field);
      await page.keyboard.type(words);
    },
    press: tap,
  },
});

test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
for (const how of ["keyboard", "touch"])
  test(`a space after the name, by ${how}`, async ({ page }) => {
    const way = ways(page)[how];
    /** Fills in the form as a phone does, and presses the button. */
    const enter = async (name: string, action: string, code?: string[]) => {
      await way.type(page.getByLabel("Username"), name + " ");
      await way.type(page.getByLabel("Password"), PASSWORD);
      if (code) await way.type(page.getByLabel(code[0]), code[1]);
      await way.press(button(page, action));
      await expect(button(page, "New recipe")).toBeVisible();
    };
    const [phone, guest] = ["phone_", "guest_"].map((name) =>
      (name + randomUUID()).slice(0, 40),
    );
    await page.goto("/");
    await enter(phone, "Register", ["Registration code", "p01-fixture"]);
    const code = randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase();
    await call(page, "POST", "/join-codes", { code });
    await signOut(page);
    await enter(phone, "Sign in");
    await signOut(page);
    await enter(guest, "Register", ["Join code", code]);
    await signOut(page);
    await enter(guest, "Sign in");
  });
