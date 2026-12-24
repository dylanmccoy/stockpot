import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { apiUrl } from "./api-url";
import { SCREENS, tabToken, test, openLibrary, place } from "./fixtures";
import { expect } from "@playwright/test";
import { pressEnter } from "./keyboard";
import { recipeLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

const PAGES = ["", "?page=recipes", "?page=recipe", "?page=photo"];
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const open = async (page: Page, search = "") => {
  await page.goto("/parts.html" + search);
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.evaluate(() => document.fonts.ready);
};
const background = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const LIGHT = "rgb(255, 255, 255)";
const DARK = "rgb(27, 18, 12)";

test("one theme value changes every part that uses it", async ({ page }) => {
  // A color that fades to its new value would be read halfway.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await button(page, "Let it fail").click();
  /** How often a computed value stands on the page, before and after the theme changes it. */
  const change = (name: string, props: string[], next: string) =>
    page.evaluate(
      ([variable, properties, value]) => {
        const root = document.documentElement;
        const probe = document.body.appendChild(document.createElement("i"));
        const read = () => {
          const old = properties[0];
          probe.style.setProperty(old, `var(${variable})`);
          return getComputedStyle(probe).getPropertyValue(old);
        };
        const count = (found: string) =>
          [...document.querySelectorAll("[data-ui], [data-ui] *")].flatMap(
            (element) =>
              properties.filter(
                (property) =>
                  getComputedStyle(element).getPropertyValue(property) ===
                  found,
              ),
          ).length;
        const was = read();
        const before = count(was);
        root.style.setProperty(variable, value);
        const now = read();
        const result = { before, left: count(was), after: count(now) };
        root.style.removeProperty(variable);
        probe.remove();
        return result;
      },
      [name, props, next] as const,
    );
  for (const [name, props, next] of [
    [
      "--color-accent",
      ["background-color", "color", "border-bottom-color"],
      "rgb(1, 2, 3)",
    ],
    ["--color-edge", ["border-top-color"], "rgb(4, 5, 6)"],
    ["--color-bad", ["border-top-color", "color"], "rgb(7, 8, 9)"],
    ["--radius-lg", ["border-top-left-radius"], "33px"],
    ["--text-xl", ["font-size"], "31px"],
    ["--font-sans", ["font-family"], "monospace"],
  ] as const) {
    const { before, left, after } = await change(name, [...props], next);
    expect(before, name).toBeGreaterThan(1);
    expect({ name, left, after }).toEqual({ name, left: 0, after: before });
  }
});

test("the font comes from the app", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (request) => asked.push(request.url()));
  await open(page);
  const loaded = await page.evaluate(() =>
    [...document.fonts].map(({ family, status }) => [family, status]),
  );
  expect(loaded).toEqual([["Bricolage Grotesque", "loaded"]]);
  const origin = new URL(page.url()).origin;
  expect(
    asked.filter((url) => !url.startsWith(origin) && !url.startsWith("data:")),
  ).toEqual([]);
  expect(asked.some((url) => url.endsWith(".woff2"))).toBe(true);
});

test("does not scroll sideways", async ({ page }) => {
  for (const search of PAGES) {
    await open(page, search);
    for (const width of [390, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await expectNoSideways(page);
    }
    await page.setViewportSize(SCREENS.phone);
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    await expectNoSideways(page);
  }
});

test("words in a message and the bar stay whole with large text", async ({
  page,
}) => {
  await page.setViewportSize(SCREENS.phone);
  for (const size of [100, 125, 150, 200]) {
    await open(page);
    await page.addStyleTag({ content: `html { font-size: ${size}%; }` });
    await button(page, "Remove with Undo").click();
    for (const words of [
      page.getByText("Soup removed"),
      page.getByRole("region", { name: "Cooking" }).getByText("Chickpea curry"),
    ]) {
      const lines = await words.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return new Set([...range.getClientRects()].map(({ top }) => top)).size;
      });
      expect(lines, `${size}%`).toBeLessThanOrEqual(2);
    }
    await expectNoSideways(page);
  }
});

test("follows the device while open", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await open(page);
  expect(await background(page)).toBe(LIGHT);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => background(page)).toBe(DARK);
  // Paper stays light.
  await page.emulateMedia({ colorScheme: "dark", media: "print" });
  await expect.poll(() => background(page)).toBe(LIGHT);
});

/** What the contrast and target sizes are measured on. One test each, because a measurement takes seconds. */
const LOOKS: Array<[name: string, show: (page: Page) => Promise<unknown>]> = [
  ...PAGES.map((search): (typeof LOOKS)[number] => [
    search || "all parts",
    (page) => open(page, search),
  ]),
  [
    "after a failure and an Undo",
    async (page) => {
      await open(page);
      await button(page, "Let it fail").click();
      await button(page, "Save").click();
      await button(page, "Remove with Undo").click();
    },
  ],
  ...(
    [
      ["Open a dialog", "dialog"],
      ["Open a sheet", "dialog"],
      ["More", "menu"],
    ] as const
  ).map(([name, role]): (typeof LOOKS)[number] => [
    name,
    async (page) => {
      await open(page);
      await button(page, name).click();
      await expect(page.getByRole(role)).toBeVisible();
    },
  ]),
];
for (const [device, viewport] of Object.entries(SCREENS))
  for (const [name, show] of LOOKS)
    test(`contrast and target sizes · ${name} · ${device}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await show(page);
      await expectReadable(page);
      await expectTouchable(page);
    });

/** What has focus, and the contrast of its ring with what the ring is drawn on. */
const focusRing = (page: Page) =>
  page.evaluate(() => {
    const at = document.activeElement;
    if (!at || at === document.body) return null;
    // A card shows the focus of the link or button that fills it.
    const shown = [at, at.closest("[data-ui]:has([data-card-link])")].find(
      (element) => element && getComputedStyle(element).outlineStyle !== "none",
    );
    const light = (color: string) => {
      const [r, g, b] = color.match(/[\d.]+/g)!.map((part) => {
        const value = Number(part) / 255;
        return value <= 0.04045
          ? value / 12.92
          : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
    };
    let contrast = 0;
    if (shown) {
      // The ring lies outside its element, so on the first box around it with a color.
      let on = shown.parentElement;
      while (on && !getComputedStyle(on).backgroundColor.startsWith("rgb("))
        on = on.parentElement;
      const sides = [
        light(getComputedStyle(shown).outlineColor),
        light(getComputedStyle(on ?? document.body).backgroundColor),
      ];
      contrast = Math.max(...sides) / Math.min(...sides);
    }
    const all = [...document.querySelectorAll("*")];
    return { id: `${all.indexOf(at)} ${at.textContent}`, contrast };
  });

for (const colorScheme of ["light", "dark"] as const)
  test(`focus can be seen on every control · ${colorScheme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    for (const search of PAGES) {
      await open(page, search);
      const seen = new Set<string>();
      for (;;) {
        await page.keyboard.press("Tab");
        const focus = await focusRing(page);
        if (!focus || seen.has(focus.id)) break;
        expect(focus.contrast, focus.id).toBeGreaterThanOrEqual(3);
        seen.add(focus.id);
      }
      expect(seen.size).toBeGreaterThan(9);
    }
    await open(page);
    await button(page, "Remove with Undo").click();
    await expect(button(page, "Undo")).toBeVisible();
    // F6 goes to the messages. Tab then stops at the message, Undo and the close button.
    await page.keyboard.press("F6");
    for (const part of ["the message", "Undo", "Close"]) {
      await page.keyboard.press("Tab");
      const focus = await focusRing(page);
      expect(focus!.contrast, part).toBeGreaterThanOrEqual(3);
    }
    await expect(button(page, "Close message")).toBeFocused();
  });

test("nothing moves with reduced motion", async ({ page }) => {
  /** Animations that start while each part that can move does so. */
  const moves = async () => {
    await open(page, "?page=recipes");
    const card = page.locator("li > [data-ui]").first();
    const at = await card.boundingBox();
    await card.hover();
    let count = await page.evaluate(() => document.getAnimations().length);
    // It has arrived once nothing runs.
    await page.evaluate(() =>
      Promise.all(document.getAnimations().map((a) => a.finished)),
    );
    const lifted = (await card.boundingBox())!.y !== at!.y;
    await open(page);
    count += await page.evaluate(() => document.getAnimations().length);
    for (const name of [
      "Remove with Undo",
      "Open a dialog",
      "Open a sheet",
      "More",
    ]) {
      await button(page, name).click();
      count += await page.evaluate(() => document.getAnimations().length);
      if (name !== "Remove with Undo") {
        await page.keyboard.press("Escape");
        await expect(
          page.getByRole("dialog", { name: /Remove|cream/ }),
        ).toBeHidden();
      }
    }
    return { some: count > 0, lifted };
  };
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await moves()).toEqual({ some: false, lifted: false });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  expect(await moves()).toEqual({ some: true, lifted: true });
});

test("shows every part, each control with a name", async ({ page }) => {
  await open(page);
  for (const name of [
    "Button",
    "Input",
    "Amount input",
    "Select",
    "Checkbox",
    "Chip",
    "Card",
    "Section",
    "Tabs",
    "Dialog, sheet and menu",
    "Toast",
    "Level",
    "Empty state",
    "Loading state",
    "Error state",
  ])
    await expect(
      page
        .getByRole("region", { name, exact: true })
        .getByRole("heading", { name, exact: true }),
    ).toBeVisible();
  await expect(page.getByRole("banner")).toContainText("Parts");
  await expect(page.getByRole("region", { name: "Cooking" })).toBeVisible();
  await button(page, "Let it fail").click();
  await button(page, "Remove with Undo").click();
  const controls = page.locator(
    "a, button, input, select, [role=tab], [role=meter]",
  );
  for (const control of await controls.all())
    await expect(control).toHaveAccessibleName(/\w|./);
});

test("every part by keyboard", async ({ page }) => {
  await open(page);
  const tab = (name: string) => page.getByRole("tab", { name });
  // Tabs: the arrows move.
  await tab("Recipe").focus();
  await page.keyboard.press("ArrowRight");
  await expect(tab("Diagram")).toBeFocused();
  await expect(tab("Diagram")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tabpanel", { name: "Diagram" })).toHaveText(
    "Lanes",
  );
  // Checkbox and chip.
  await page.getByRole("checkbox", { name: "Flour" }).focus();
  await page.keyboard.press("Space");
  await expect(page.getByRole("checkbox", { name: "Flour" })).toBeChecked();
  await pressEnter(button(page, "Can make now 3"));
  await expect(button(page, "Can make now 3")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // Dialog and sheet: Tab stays inside, Escape closes and gives the focus back.
  for (const name of ["Open a dialog", "Open a sheet"]) {
    await pressEnter(button(page, name));
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press("Tab");
      await expect(dialog.locator(":focus")).toHaveCount(1);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(button(page, name)).toBeFocused();
  }
  // Menu: the arrows move between items.
  const item = (name: string) => page.getByRole("menuitem", { name });
  await pressEnter(button(page, "More"));
  await expect(item("Edit")).toBeFocused();
  await page.keyboard.press("End");
  await expect(item("Archive")).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  await expect(item("Print")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(button(page, "More")).toBeFocused();
  // Toast: Undo can be reached and pressed.
  await pressEnter(button(page, "Remove with Undo"));
  await expect(page.getByText("Removed", { exact: true })).toBeVisible();
  await page.keyboard.press("F6");
  // First the messages, then this one, then its buttons.
  await expect(async () => {
    await page.keyboard.press("Tab");
    await expect(button(page, "Undo")).toBeFocused({ timeout: 100 });
  }).toPass({ timeout: 5_000 });
  await page.keyboard.press("Enter");
  await expect(page.getByText("Removed", { exact: true })).toBeHidden();
});

test.describe("on a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("every part by touch at 390 px", async ({ page }) => {
    await open(page);
    await page.getByRole("checkbox", { name: "Flour" }).tap();
    await expect(page.getByRole("checkbox", { name: "Flour" })).toBeChecked();
    await button(page, "Can make now 3").tap();
    await expect(button(page, "Can make now 3")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.getByRole("tab", { name: "Notes" }).tap();
    await expect(page.getByRole("tabpanel", { name: "Notes" })).toContainText(
      "last time",
    );
    await page.getByRole("textbox", { name: "Milk, in cups" }).tap();
    await page.getByRole("textbox", { name: "Milk, in cups" }).fill("2");
    await expect(page.getByText("Exactly 2")).toBeVisible();
    await button(page, "Open a sheet").tap();
    await page
      .getByRole("dialog")
      .getByLabel("Show it in")
      .selectOption("cups");
    await button(page, "Done").tap();
    await expect(page.getByRole("dialog")).toBeHidden();
    await button(page, "More").tap();
    await page.getByRole("menuitem", { name: "Archive" }).tap();
    const removed = page.getByText("Removed", { exact: true });
    await expect(removed).toBeVisible();
    await button(page, "Remove with Undo").tap();
    await button(page, "Undo").tap();
    await expect(removed).toBeHidden();
    await button(page, "Open a dialog").tap();
    await button(page, "Remove").tap();
    await expect(removed).toBeVisible();
  });
});

// The accent on the band, 4.37:1, small and at 20 px bold.
for (const size of ["font-size: 16px", "font: bold 20px sans-serif"])
  for (const scheme of ["light", "dark"])
    test(`the contrast helper refuses poor contrast · ${size} · ${scheme}`, async ({
      page,
    }) => {
      await open(page);
      await page.evaluate(
        ([style, bad]) => {
          document.getElementById("bad")?.remove();
          const pair = (wrong: string, right: string) =>
            bad === "light"
              ? `light-dark(${wrong}, ${right})`
              : `light-dark(${right}, ${wrong})`;
          document.body.insertAdjacentHTML(
            "afterbegin",
            `<p id="bad" style="${style}; color: ${pair("#a8430b", "#000")}; background: ${pair("#ffd3ae", "#fff")}">Words</p>`,
          );
        },
        [size, scheme] as const,
      );
      const other = scheme === "light" ? "dark" : "light";
      const failure = await expectReadable(page).then(
        () => "",
        (error: Error) => error.message,
      );
      expect(failure).toContain(`${scheme} · color-contrast · #bad`);
      expect(failure).not.toContain(`${other} · color-contrast`);
    });

for (const [name, style, words] of [
  ["white on white", "color: #fff; background: #fff", "Words"],
  ["one character", "color: #a8430b; background: #ffd3ae", "1"],
  ["a gradient", "background: linear-gradient(#fff, #000)", "Words"],
  [
    "a box behind",
    "position: relative; color: #ddd",
    '<i class="behind"></i>Words',
  ],
  // Over a picture, and beside one that its box crops.
  [
    "a picture behind",
    "position: relative; color: #ddd",
    '<img class="behind" src="data:image/svg+xml,<svg/>">Words',
  ],
  [
    "a cropped picture beside",
    "color: #ddd; background: #fff",
    '<span style="display: block; height: 9px; overflow: hidden"><img src="data:image/svg+xml,<svg/>" style="height: 90px; width: 90px"></span>Words',
  ],
])
  test(`the contrast helper reports what axe leaves open · ${name}`, async ({
    page,
  }) => {
    await open(page);
    await page.evaluate(
      ([look, html]) => {
        document.getElementById("bad")?.remove();
        document.body.insertAdjacentHTML(
          "afterbegin",
          `<style>.behind { position: absolute; inset: 0; background: #fff; z-index: -1 }</style>
           <p id="bad" style="${look}">${html}</p>`,
        );
      },
      [style, words],
    );
    await expect(expectReadable(page), style).rejects.toThrow("#bad");
  });

test("Undo runs once and can be reached above an open sheet", async ({
  page,
}) => {
  await open(page);
  const removed = page.getByText("Removed", { exact: true });
  await button(page, "Open a sheet").click();
  await button(page, "Remove cream").click();
  await expect(removed).toBeAttached();
  await button(page, "Undo").click();
  await expect(removed).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Heavy cream" })).toBeVisible();
  // The second press comes while the message still fades.
  await page.keyboard.press("Escape");
  await button(page, "Say what Undo does").click();
  await button(page, "Undo").dblclick();
  await expect(page.getByText("Undone 1 time")).toBeVisible();
});

test("a long name leaves the dialog its close button", async ({ page }) => {
  await page.setViewportSize(SCREENS.phone);
  await open(page);
  await button(page, "Open a dialog").click();
  await page
    .getByRole("dialog")
    .getByRole("heading")
    .evaluate((heading) => {
      heading.textContent =
        "Remove slow-roasted pork shoulder with apples, fennel and Worcestershiresauce?";
    });
  await expectTouchable(page);
  await expectNoSideways(page);
});

test("a card that opens still has buttons, and a link is a link", async ({
  page,
}) => {
  await open(page);
  await expect(page.getByRole("link", { name: "a list" })).toBeVisible();
  await button(page, "Add").click();
  await expect(page.getByText("Added")).toBeVisible();
  await page.getByRole("region", { name: "Card" }).getByRole("link").click();
  await page.waitForURL("**/parts.html?page=recipe");
});

test("an old panel stays light inside a dark screen", async ({ page }) => {
  await open(page);
  await page.evaluate(() =>
    document.querySelector("main")!.insertAdjacentHTML(
      "beforeend",
      `<div data-old id="old"><p>Words</p><p class="interchange-conflict">Someone changed this</p>
       <p class="interchange-hint">A hint</p><label>Name <input value="Soup"></label></div>`,
    ),
  );
  const old = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("#old, #old *")].map((element) => {
        const { color, backgroundColor, colorScheme } =
          getComputedStyle(element);
        return [color, backgroundColor, colorScheme === "light dark"];
      }),
    );
  await expectReadable(page);
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  const light = await old();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => background(page)).toBe(DARK);
  expect(await old()).toEqual(light);
});

/** What the eye gets from each element: its colors and its native look. */
const looks = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("body, body *")].map((element) => {
      const { color, backgroundColor, borderTopColor, colorScheme } =
        getComputedStyle(element);
      return [
        element.tagName,
        color,
        backgroundColor,
        borderTopColor,
        colorScheme,
      ].join(" ");
    }),
  );

test("old screens can be read on a light and a dark device", async ({
  signedInPage: page,
}) => {
  const saved = await page.request.post(apiUrl + "/api/recipes", {
    headers: { Authorization: "Bearer " + (await tabToken(page)) },
    data: {
      operation_id: randomUUID(),
      document: {
        title: "Soup",
        ingredients: [{ id: "temp:a", text: "200 g lentils" }],
        steps: [{ id: "temp:s", text: "Simmer the lentils." }],
      },
    },
  });
  expect(saved.ok()).toBe(true);
  const same = async () => {
    await page.emulateMedia({ colorScheme: "light" });
    const light = await looks(page);
    await page.emulateMedia({ colorScheme: "dark" });
    expect(await looks(page)).toEqual(light);
    expect(await background(page)).toBe("rgb(249, 250, 246)");
  };
  await page.reload();
  await openLibrary(page);
  await button(page, "Soup").waitFor();
  await same();
  await place(page, "Stock").click();
  await page.getByRole("heading", { name: /stock/i }).first().waitFor();
  await same();
  await page.reload();
  await openLibrary(page);
  await button(page, "Soup").click();
  await recipeLoaded(page);
  await same();
});

test("a chosen Light stays light on a dark device", async ({
  signedInPage: page,
}) => {
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "device";
  });
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => background(page)).toBe(DARK);
  const kitchen = (theme: string) =>
    page.evaluate((value) => {
      document.documentElement.dataset.kitchenTheme = value;
      return getComputedStyle(document.documentElement).colorScheme;
    }, theme);
  expect(await kitchen("light")).toBe("normal");
  expect(await background(page)).toBe("rgb(249, 250, 246)");
  expect(await kitchen("dark")).toBe("dark");
  expect(await background(page)).toBe("rgb(18, 22, 18)");
});

test("a utility wins over an old rule", async ({ signedInPage: page }) => {
  const styles = await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      "beforeend",
      `<button id="old">a</button><button id="new" class="px-5 min-h-7">a</button>
       <p id="hidden" hidden class="flex">a</p><p id="alert" role="alert" class="text-good">a</p>`,
    );
    const of = (id: string) => getComputedStyle(document.getElementById(id)!);
    return {
      old: [of("old").paddingLeft, of("old").minHeight],
      new: [of("new").paddingLeft, of("new").minHeight],
      hidden: of("hidden").display,
      alert: of("alert").color,
    };
  });
  expect(styles).toEqual({
    old: ["12px", "44px"],
    new: ["20px", "28px"],
    // An old rule marked !important still wins.
    hidden: "none",
    alert: "rgb(47, 84, 20)",
  });
});

test("a part drops the old look, and an old panel inside it keeps it", async ({
  signedInPage: page,
}) => {
  const [old, part, inside] = await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      "beforeend",
      `<button class="probe">a</button>
       <div data-ui><button class="probe">a</button>
       <div data-old><button class="probe">a</button></div></div>`,
    );
    return [...document.querySelectorAll(".probe")].map((probe) => {
      const style = getComputedStyle(probe);
      return [style.margin, style.padding, style.fontFamily, style.minHeight];
    });
  });
  expect(old).toEqual(["4px", "7.2px 12px", "system-ui, sans-serif", "44px"]);
  expect(inside).toEqual(old);
  expect(part).toEqual([
    "0px",
    "0px",
    '"Bricolage Grotesque", system-ui, sans-serif',
    "0px",
  ]);
});

test("the palette of Tailwind is off", async ({ page }) => {
  await open(page);
  const color = await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      "beforeend",
      '<p id="red" class="bg-red-500">a</p>',
    );
    return getComputedStyle(document.getElementById("red")!).backgroundColor;
  });
  expect(color).toBe("rgba(0, 0, 0, 0)");
});
