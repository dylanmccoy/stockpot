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

/** Goes down a list to an option. WebKit chooses another one by its first letters. */
export async function pick(select: Locator, name: string) {
  const chosen = select.locator("option:checked");
  for (let i = await select.locator("option").count(); i > 0; i--)
    if ((await chosen.textContent()) !== name) await select.press("ArrowDown");
  await expect(chosen).toHaveText(name);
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
