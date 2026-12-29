import type { Page } from "@playwright/test";
import { inWebKit } from "./fixtures";

/** Lets a test write to the clipboard. WebKit does so without a permission, and refuses the name of it. */
export const allowClipboard = async (page: Page) => {
  if (inWebKit(page)) return;
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
};

/** What the clipboard holds. WebKit lets no script read it, so there the keys paste it into a box of its own. */
export async function clipboardText(page: Page) {
  if (!inWebKit(page))
    return page.evaluate(() => navigator.clipboard.readText());
  const paste = await page.evaluateHandle(() => {
    const before = document.activeElement as HTMLElement | null;
    const box = document.body.appendChild(document.createElement("textarea"));
    box.focus({ preventScroll: true });
    return { box, before };
  });
  await page.keyboard.press("ControlOrMeta+V");
  return paste.evaluate(({ box, before }) => {
    box.remove();
    before?.focus({ preventScroll: true });
    return box.value;
  });
}
