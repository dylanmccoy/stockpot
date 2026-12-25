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

/** Checks that the control with the focus shows it. A card shows it for the link inside. */
export async function expectFocusShown(control: Locator) {
  const shown = await control.evaluate((node) =>
    [node, node.closest("li > [data-ui]")].some(
      (each) => each && getComputedStyle(each).outlineStyle !== "none",
    ),
  );
  expect(shown).toBe(true);
}
