import { mkdirSync, writeFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { inWebKit } from "./fixtures";

/**
 * Lets Print return at once, as Cancel does, and `heardOfPrint` tell which events came.
 * Headless Chromium has no dialog: it fires both print events and returns. This WebKit has none
 * either and fires nothing, also on an empty page, so there `print` itself fires them.
 */
export const cancelsPrint = (page: Page) =>
  page.evaluate((silent) => {
    const events = ["beforeprint", "afterprint"];
    const seen: string[] = [];
    Object.assign(window, { seen });
    for (const name of events) addEventListener(name, () => seen.push(name));
    if (silent)
      window.print = () => {
        for (const name of events) dispatchEvent(new Event(name));
      };
  }, inWebKit(page));

export const heardOfPrint = (page: Page) =>
  page.evaluate(() => (window as unknown as { seen: string[] }).seen);

/**
 * Makes a PDF of each paper size, and saves one in `shots` when that is set, for a person to look at.
 * Not in WebKit, where Playwright makes none. What the sheet holds is checked in both.
 */
export async function makePdfs(
  page: Page,
  shots: string | undefined,
  name: string,
) {
  if (inWebKit(page)) return;
  for (const paper of ["Letter", "A4"]) {
    const pdf = await page.pdf({ format: paper, preferCSSPageSize: false });
    expect(pdf.length).toBeGreaterThan(1000);
    if (!shots) continue;
    mkdirSync(shots, { recursive: true });
    writeFileSync(
      `${shots}/${name}-${paper}.pdf`,
      await page.pdf({ format: paper, preferCSSPageSize: true }),
    );
  }
}
