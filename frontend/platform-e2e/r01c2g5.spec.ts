import { expect, type Locator } from "@playwright/test";
import { DEVICES, register, test } from "./fixtures";
import { details, openShopping, typed } from "./shopping";

// R01C2-G5. An arrow key moves the focus ring between radio buttons, also in WebKit. A tap shows none.

test.use({ viewport: DEVICES.phone, hasTouch: true, isMobile: true });

const ring = (control: Locator, style: "solid" | "none") =>
  expect(control).toHaveCSS("outline-style", style);

test("the focus ring of a radio button", async ({ page }) => {
  await register(page, { chef: true });
  await typed(page, "salt");
  await openShopping(page);
  await details(page, "salt").tap();
  const amount = page.getByRole("radio", { name: "An amount" });
  const packages = page.getByRole("radio", { name: "Packages" });
  await packages.tap();
  await expect(packages).toBeChecked();
  await ring(packages, "none");
  await packages.focus();
  await page.keyboard.press("ArrowUp");
  await expect(amount).toBeFocused();
  await ring(amount, "solid");
  await page.keyboard.press("ArrowDown");
  await expect(packages).toBeFocused();
  await ring(packages, "solid");
  await amount.tap();
  await expect(amount).toBeChecked();
  await ring(amount, "none");
  await ring(packages, "none");
});
