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
    ignoreUnicode: false, ignoreLength: true, ignorePseudo: false,
    boldValue: 700, boldTextPt: ${LARGE_PT}, largeTextPt: ${LARGE_PT},
    contrastRatio: { normal: { expected: 4.5 }, large: { expected: 3 } },
    pseudoSizeThreshold: 0.25, shadowOutlineEmMax: 0.2, textStrokeEmMin: 0.03,
  } }] });`;

/**
 * Hides each picture that is cropped by its box and lies behind no text. axe goes by the size of
 * the whole picture, and would not measure the words beside the box.
 */
const hideCropped = (page: Page) =>
  page.evaluate(() => {
    const texts = [...document.querySelectorAll("body *")]
      .filter((element) =>
        [...element.childNodes].some(
          (node) => node.nodeType === 3 && node.textContent?.trim(),
        ),
      )
      .flatMap((element) => {
        // Where the words are. The box of a title is as wide as the page.
        const words = document.createRange();
        words.selectNodeContents(element);
        return [...words.getClientRects()].map((box) => ({ element, box }));
      });
    // Words in a box with its own color, such as a bar, do not lie on the picture under it.
    const shielded = (words: Element, picture: Element) => {
      for (
        let box: Element | null = words;
        box && !box.contains(picture);
        box = box.parentElement
      )
        if (getComputedStyle(box).backgroundColor.startsWith("rgb("))
          return true;
      return false;
    };
    for (const picture of document.querySelectorAll<HTMLElement>("img, svg")) {
      let { left, right, top, bottom } = picture.getBoundingClientRect();
      for (let box = picture.parentElement; box; box = box.parentElement) {
        if (getComputedStyle(box).overflow === "visible") continue;
        const edge = box.getBoundingClientRect();
        left = Math.max(left, edge.left);
        right = Math.min(right, edge.right);
        top = Math.max(top, edge.top);
        bottom = Math.min(bottom, edge.bottom);
      }
      const behind = texts.some(
        ({ element, box }) =>
          box.left < right &&
          box.right > left &&
          box.top < bottom &&
          box.bottom > top &&
          !shielded(element, picture),
      );
      if (behind) continue;
      // With the boxes that hold only the picture, as they are as large as it is.
      let box: HTMLElement | null = picture;
      do {
        box.dataset.unmeasured = "";
        box = box.parentElement;
      } while (box?.childElementCount === 1 && !box.textContent);
    }
    const sheet = document.createElement("style");
    sheet.id = "unmeasured";
    sheet.textContent = "[data-unmeasured] { visibility: hidden !important; }";
    document.head.append(sheet);
  });
const showCropped = (page: Page) =>
  page.evaluate(() => {
    document.getElementById("unmeasured")?.remove();
    for (const picture of document.querySelectorAll<HTMLElement>(
      "[data-unmeasured]",
    ))
      delete picture.dataset.unmeasured;
  });

/**
 * Whether the element stands in a table cell of several rows, wholly on a colored box in that cell.
 * axe counts the rows behind each line of its words, and cannot tell once the lines have other ones.
 */
const wrapsInTallCell = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const cell = element.closest<HTMLTableCellElement>("td, th");
      const words = element.getBoundingClientRect();
      for (
        let box = element.parentElement;
        box && box !== cell?.parentElement;
        box = box.parentElement
      )
        if (getComputedStyle(box).backgroundColor.startsWith("rgb(")) {
          const { left, right, top, bottom } = box.getBoundingClientRect();
          return (
            !!cell &&
            cell.rowSpan > 1 &&
            left <= words.left &&
            top <= words.top &&
            right >= words.right &&
            bottom >= words.bottom
          );
        }
      return false;
    });

type Rule = Awaited<ReturnType<AxeBuilder["analyze"]>>["violations"][number];

/**
 * Whether part of the element cannot be seen now: a box with its own color, such as a sticky bar
 * or a message, lies over it, or a row that scrolls cuts it off.
 */
const covered = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      for (let box = element.parentElement; box; box = box.parentElement) {
        const edge = box.getBoundingClientRect();
        if (
          getComputedStyle(box).overflowX !== "visible" &&
          (left < edge.left - 1 || right > edge.right + 1)
        )
          return true;
      }
      const across = [0.02, 0.25, 0.5, 0.75, 0.98];
      return across.some((x) =>
        across.some((y) => {
          // From the top down, through a shade that only dims what is under it.
          for (const box of document.elementsFromPoint(
            left + (right - left) * x,
            top + (bottom - top) * y,
          )) {
            if (box.contains(element) || element.contains(box)) return false;
            if (getComputedStyle(box).backgroundColor.startsWith("rgb("))
              return true;
          }
          return false;
        }),
      );
    });

/** What axe finds on the page as it is now, in one color scheme. */
async function faults(page: Page, colorScheme: "light" | "dark") {
  await page.emulateMedia({ colorScheme });
  // A color that still fades to its new value would be measured halfway.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter(
          ({ effect }) =>
            effect?.getComputedTiming().endTime !== Infinity &&
            // One in a part that the browser skips never ends.
            (effect as KeyframeEffect).target?.checkVisibility({
              contentVisibilityAuto: true,
            }),
        )
        .map((animation) => animation.finished.catch(() => {})),
    ),
  );
  await hideCropped(page);
  const { violations, incomplete } = await new AxeBuilder({ page, axeSource })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  await showCropped(page);
  const words = ({ id }: Rule, { target, any }: Rule["nodes"][number]) =>
    `${colorScheme} · ${id} · ${target.join(" ")} · ${any[0]?.message ?? ""}`;
  const found = violations.flatMap((rule) =>
    rule.nodes.map((node) => words(rule, node)),
  );
  // Where axe cannot tell, such as over a picture or in the color of its own background, a person
  // has to look. Only words that cannot be seen whole right now are left out.
  for (const rule of incomplete.filter(({ id }) => id === "color-contrast"))
    for (const node of rule.nodes)
      if (
        !(await covered(page, node.target.join(" "))) &&
        !(await wrapsInTallCell(page, node.target.join(" ")))
      )
        found.push(words(rule, node));
  return found;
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
