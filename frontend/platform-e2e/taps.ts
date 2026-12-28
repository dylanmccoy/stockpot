import type { Locator, Page } from "@playwright/test";

// Taps at one place, for the tests of what a second tap does.

/** Lets a test say when the finger came down, so that a slow machine changes nothing. */
export const ownClock = (page: Page) =>
  page.addInitScript(() => {
    const { get } = Object.getOwnPropertyDescriptor(
      Event.prototype,
      "timeStamp",
    )!;
    Object.defineProperty(Event.prototype, "timeStamp", {
      get(this: Event) {
        const { tapAt } = window as { tapAt?: number };
        const now = get!.call(this) as number;
        const press = this.type === "pointerdown" || this.type === "click";
        return press ? (tapAt ?? now) : now;
      },
    });
  });
export const tapAt = async (
  page: Page,
  at: number,
  [x, y]: readonly number[],
) => {
  await page.evaluate((at) => Object.assign(window, { tapAt: at }), at);
  await page.touchscreen.tap(x, y);
};
/** `down` and `across` are for another place on it than its middle. */
export const middle = async (control: Locator, down = 0.5, across = 0.5) => {
  await control.click({ trial: true });
  const { x, y, width, height } = (await control.boundingBox())!;
  return [x + width * across, y + height * down] as const;
};
/** Until what a tap changed is drawn. */
export const frame = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  );
/** The control that a tap there would press now, by its name. */
export const under = (page: Page, [x, y]: readonly number[]) =>
  page.evaluate(
    ([x, y]) => {
      const node = document.elementFromPoint(x, y);
      const label = node?.closest("label");
      const found = node?.closest("a, button, summary") ?? label;
      return found?.getAttribute("aria-label") ?? found?.textContent ?? null;
    },
    [x, y],
  );
