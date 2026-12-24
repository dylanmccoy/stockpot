import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

// axe allows 3:1 from 18.66 px bold. The rule here is 4.5:1 up to 24 px, bold or not.
const LARGE_PT = 18;
const axeSource =
  readFileSync(
    // The copy that belongs to the package we name.
    createRequire(
      createRequire(import.meta.url).resolve("@axe-core/playwright"),
    ).resolve("axe-core/axe.min.js"),
    "utf8",
  ) +
  `;axe.configure({ checks: [{ id: "color-contrast", options: {
    ignoreUnicode: true, ignoreLength: false, ignorePseudo: false,
    boldValue: 700, boldTextPt: ${LARGE_PT}, largeTextPt: ${LARGE_PT},
    contrastRatio: { normal: { expected: 4.5 }, large: { expected: 3 } },
    pseudoSizeThreshold: 0.25, shadowOutlineEmMax: 0.2, textStrokeEmMin: 0.03,
  } }] });`;

/** What axe finds on the page as it is now, in one color scheme. */
async function faults(page: Page, colorScheme: "light" | "dark") {
  await page.emulateMedia({ colorScheme });
  // A color that still fades to its new value would be measured halfway.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter(
          ({ effect }) => effect?.getComputedTiming().endTime !== Infinity,
        )
        .map((animation) => animation.finished.catch(() => {})),
    ),
  );
  const { violations, incomplete } = await new AxeBuilder({ page, axeSource })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  // axe cannot measure text over a gradient or a picture, and does not call that a fault.
  const unsure = incomplete
    .filter(({ id }) => id === "color-contrast")
    .map((rule) => ({
      ...rule,
      nodes: rule.nodes.filter(({ any }) =>
        any.some(({ data }) =>
          ["bgGradient", "bgImage"].includes(data?.messageKey),
        ),
      ),
    }));
  return [...violations, ...unsure].flatMap(({ id, nodes }) =>
    nodes.map(
      ({ target, any }) =>
        `${colorScheme} · ${id} · ${target.join(" ")} · ${any[0]?.message ?? ""}`,
    ),
  );
}

/**
 * Checks the page as it is now with axe, in light and then in dark: contrast, names and roles.
 * Open a dialog or a menu first to check that too. It leaves the device light.
 */
export async function expectReadable(page: Page) {
  const found = [
    ...(await faults(page, "dark")),
    ...(await faults(page, "light")),
  ];
  expect(found).toEqual([]);
}

/** Every control is at least 44 px high and 24 px wide, or 24 px high inside a sentence. */
export async function expectTouchable(page: Page) {
  const small = await page.evaluate(() => {
    const controls =
      "a[href], button, input, select, textarea, summary, [role=tab], [role=menuitem], [role=button]";
    return [...document.querySelectorAll<HTMLElement>(controls)]
      .filter((control) =>
        control.checkVisibility({ visibilityProperty: true }),
      )
      .flatMap((control) => {
        // A label takes the press for its box, and a card for the link that fills it.
        const target =
          control.closest("label") ??
          (getComputedStyle(control, "::after").position === "absolute"
            ? (control.offsetParent as HTMLElement)
            : control);
        const { width, height } = target.getBoundingClientRect();
        const sentence = [...(control.closest("p")?.childNodes ?? [])].some(
          (node) => node.nodeType === 3 && node.textContent?.trim(),
        );
        return width >= 24 && height >= (sentence ? 24 : 44) - 0.5
          ? []
          : [
              `${control.textContent || control.ariaLabel || control.tagName} ${Math.round(width)}×${Math.round(height)}`,
            ];
      });
  });
  expect(small).toEqual([]);
}

/** The page itself does not scroll sideways. A part that scrolls by itself may. */
export async function expectNoSideways(page: Page) {
  const [content, room] = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    document.documentElement.clientWidth,
  ]);
  expect(content).toBeLessThanOrEqual(room);
}
