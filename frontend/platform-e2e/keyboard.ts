import { expect, type Locator } from "@playwright/test";

/**
 * Press Enter once the control can receive it.
 *
 * Unlike a click, a key press does not wait for a disabled button. The browser
 * drops it and the test fails later, on whatever the press should have caused.
 * Forms here stay disabled until a save has also refreshed, after its message.
 */
export async function pressEnter(control: Locator) {
  await expect(control).toBeEnabled();
  await control.press("Enter");
}
