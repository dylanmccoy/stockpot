import { expect, type Locator, type Page } from "@playwright/test";
import { cook } from "./cooking";
import { curry, makeRecipe } from "./curry";
import { call, chain, butter, dish, lasagna, seed } from "./dinners";
import {
  devMode,
  openLibrary,
  openMore,
  place,
  register,
  SCREENS,
  signOut,
  storedText,
  tap,
  test,
} from "./fixtures";
import { imported, recipePage, saveImport } from "./imports";
import { fromMenu, openLine, recipeLoaded } from "./loaded";
import { expectFocusShown, pressEnter } from "./keyboard";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import { counted } from "./pantry";
import * as scallions from "./scallions";
import { details, inStock, openShopping, tick, typed } from "./shopping";

// The app on an iPhone (U22). These run in Chromium and in WebKit, the engine of Safari.
// See “In WebKit” in docs/platform/testing.md.

const button = (part: Page | Locator, name: string | RegExp) =>
  part.getByRole("button", { name, exact: typeof name === "string" });
const popup = (page: Page, name: string | RegExp) =>
  page.getByRole("dialog", { name });

/** The library, then a long recipe that is scrolled down. Its address comes back. */
async function reading(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await register(page, { chef: true });
  await makeRecipe(page, curry());
  await openLibrary(page);
  await page.getByRole("link", { name: "Weeknight chicken curry" }).click();
  await recipeLoaded(page);
  await page.evaluate(() => window.scrollTo(0, 400));
  return page.url();
}
/** Where the page is, and how many popups the history and the screen have. */
const standing = (page: Page) =>
  page.evaluate(() => ({
    address: window.location.href,
    scroll: Math.round(window.scrollY),
    entry: !!(window.history.state as { over?: boolean } | null)?.over,
    // A message has that role too.
    popups: document.querySelectorAll("[role=dialog][data-ui] h2").length,
  }));
/** Waits until the history has caught up with what is open. */
const settled = (page: Page, popups: number) =>
  expect
    .poll(async () => {
      const now = await standing(page);
      return [now.popups, now.entry];
    })
    .toEqual([popups, popups > 0]);
/** Two presses in a row, faster than a hand. */
const both = (page: Page, first: Locator, second: Locator, apart: number) =>
  Promise.all([first.elementHandle(), second.elementHandle()]).then((pair) =>
    page.evaluate(
      async ([one, other, apart]) => {
        (one as HTMLElement).click();
        if (apart) await new Promise((over) => setTimeout(over, apart));
        (other as HTMLElement).click();
      },
      [...pair, apart] as const,
    ),
  );
const CLOVES = "3 cloves garlic, minced";
const ONION = "1 yellow onion, diced";
const inPage = (page: Page, words: string) =>
  page.locator("main button").filter({ hasText: words }).first();

/** A photo that is chosen and not saved, in “Change picture”. */
async function unsavedPhoto(page: Page) {
  await fromMenu(page, "Change picture");
  const sheet = popup(page, "Change picture");
  await sheet.locator("input[type=file]:not([capture])").setInputFiles({
    ...{ name: "soup.jpg", mimeType: "image/jpeg" },
    buffer: await photo(page, 1600, 1200),
  });
  await expect(sheet.getByRole("application")).toBeVisible();
  return sheet;
}
/** Red, green, blue and yellow, a quarter each, from the top left on. */
const COLORS = ["#c00", "#0c0", "#00c", "#cc0"];
/**
 * A picture that the browser draws, so that no photo of a person is here. `grain` makes each pixel
 * another one, which takes many bytes. `clear` leaves out the last quarter.
 */
const photo = async (
  page: Page,
  width: number,
  height: number,
  { type = "image/jpeg", quality = 0.9, grain = 0, clear = false } = {},
) =>
  Buffer.from(
    await page.evaluate(
      ({ width, height, type, quality, grain, clear, colors }) => {
        const canvas = document.createElement("canvas");
        Object.assign(canvas, { width, height });
        const pen = canvas.getContext("2d")!;
        colors.forEach((color, i) => {
          if (clear && i === 3) return;
          pen.fillStyle = color;
          const [x, y] = [i % 2, Math.floor(i / 2)];
          pen.fillRect(
            ...([(x * width) / 2, (y * height) / 2] as const),
            ...([width / 2, height / 2] as const),
          );
        });
        for (let top = 0; grain && top < height; top += 500) {
          const part = pen.getImageData(0, top, width, 500);
          for (let i = 0; i < part.data.length; i++)
            if (i % 4 !== 3) part.data[i] += (Math.random() - 0.5) * grain;
          pen.putImageData(part, 0, top);
        }
        return canvas.toDataURL(type, quality).split(",")[1];
      },
      { width, height, type, quality, grain, clear, colors: COLORS },
    ),
    "base64",
  );
/** The same JPEG as a phone saves it when it is held upright: lying, with a note to turn it right. */
const lying = (jpeg: Buffer) =>
  Buffer.concat([
    jpeg.subarray(0, 2),
    Buffer.from("ffe10022457869660000", "hex"),
    Buffer.from("4d4d002a00000008000101120003000000010006000000000000", "hex"),
    jpeg.subarray(2),
  ]);

test.describe("photos", () => {
  type Sent = { type: string; hash: string; bytes: number; key: string };
  const chooser = (page: Page) => page.getByLabel(/^Photo, screenshot/);
  const preview = (page: Page) =>
    page.getByRole("img", { name: "Preview of the chosen image" });
  const working = (page: Page) => page.getByText("Making the photo smaller…");

  test.beforeEach(async ({ page }) => {
    // What goes up, which a browser does not tell in any other way.
    await page.addInitScript(() => {
      const sent: unknown[] = [];
      Object.assign(window, { sent });
      const real = window.fetch;
      window.fetch = async (address, init) => {
        if (init?.body instanceof Blob) {
          const bytes = await init.body.arrayBuffer();
          const hash = await crypto.subtle.digest("SHA-256", bytes);
          sent.push({
            type: init.body.type,
            bytes: bytes.byteLength,
            hash: Array.from(new Uint8Array(hash), (each) =>
              each.toString(16).padStart(2, "0"),
            ).join(""),
            key: (init.headers as Record<string, string>)["X-Operation-Key"],
          });
        }
        return real(address, init);
      };
    });
    await register(page, { chef: true });
    await page.goto("/images");
  });
  const sent = (page: Page) =>
    page.evaluate(() => (window as unknown as { sent: Sent[] }).sent);
  // A slow machine needs a while for tens of megapixels.
  const PHOTO = { timeout: 30_000 };
  const choose = (page: Page, buffer: Buffer, mimeType = "image/jpeg") =>
    chooser(page).setInputFiles({ name: "page.jpg", mimeType, buffer });
  /** The size and the four quarters of a picture as it is drawn. */
  const seen = async (image: Locator) => {
    await expect(image).toBeVisible(PHOTO);
    return image.evaluate(async (node: HTMLImageElement) => {
      await node.decode();
      const canvas = document.createElement("canvas");
      Object.assign(canvas, { width: 40, height: 40 });
      const pen = canvas.getContext("2d")!;
      pen.drawImage(node, 0, 0, 40, 40);
      const at = (x: number, y: number) =>
        "#" +
        [...pen.getImageData(x, y, 1, 1).data.slice(0, 3)]
          // To the nearest of 0, 4, 8, c and f+1, because a JPEG is never exact.
          .map((value) => "048ccff"[Math.round(value / 51)] ?? "f")
          .join("");
      return {
        size: [node.naturalWidth, node.naturalHeight],
        colors: [at(10, 10), at(30, 10), at(10, 30), at(30, 30)],
      };
    });
  };
  /** Presses “Upload image” and gives the picture that the page of the image shows. */
  async function upload(page: Page) {
    await button(page, "Upload image").click();
    await expect(page).toHaveURL(/\/images\/.+/);
    return seen(page.getByRole("main").getByRole("img").first());
  }

  test("a photo of 24 megapixels becomes a recipe", async ({ page }) => {
    // As an iPhone takes it: 24 megapixels, lying on its side.
    await choose(page, lying(await photo(page, 5712, 4284)));
    // In one look, since it can be over before a second one.
    await expect(
      page.getByRole("main").filter({
        has: working(page),
        hasNot: button(page, "Upload image"),
      }),
    ).toBeVisible();
    const upright = {
      size: [3872, 5163],
      colors: ["#00c", "#c00", "#cc0", "#0c0"],
    };
    expect(await seen(preview(page))).toEqual(upright);
    await expect(working(page)).toHaveCount(0);
    expect(await upload(page)).toEqual(upright);
    expect(await sent(page)).toMatchObject([{ type: "image/jpeg" }]);
    await page
      .getByLabel("The text of the image")
      .fill("Pancakes\nIngredients\n2 eggs\nSteps\nMix");
    await button(page, "Use this text").click();
    await saveImport(page);
    await expect(page.getByRole("article")).toContainText("2 eggs");
  });

  test("a photo within the limits goes up as it is", async ({ page }) => {
    for (const [made, type] of [
      [lying(await photo(page, 1200, 800)), "image/jpeg"],
      [await photo(page, 5000, 4000, { type: "image/png" }), "image/png"],
    ] as const) {
      await page.goto("/images");
      await choose(page, made, type);
      await upload(page);
      const { createHash } = await import("node:crypto");
      const hash = createHash("sha256").update(made).digest("hex");
      const bytes = made.length;
      expect(await sent(page)).toMatchObject([{ type, hash, bytes }]);
    }
  });

  test("large files keep what fits", async ({ page }) => {
    test.slow();
    const LIMIT = 10 * 1024 * 1024;
    const chosen = async (made: Buffer, type?: string) => {
      await choose(page, made, type);
      await expect(working(page)).toBeVisible(PHOTO);
      return seen(preview(page));
    };
    // Many bytes, and fewer pixels than the limit: it keeps them all.
    const grainy = await photo(page, 4000, 3000, { quality: 1, grain: 90 });
    expect(grainy.length).toBeGreaterThan(LIMIT);
    expect((await chosen(grainy)).size).toEqual([4000, 3000]);
    // One that is over the limit even at the lowest quality.
    const noisy = await photo(page, 5000, 4000, { quality: 0.9, grain: 3000 });
    expect(noisy.length).toBeLessThan(5 * LIMIT);
    const [width, height] = (await chosen(noisy)).size;
    expect(width).toBeLessThan(5000);
    expect(width).toBeGreaterThan(3500);
    expect(width / height).toBeCloseTo(1.25, 2);
    // What is clear in a PNG is white in the JPEG.
    const clear = await photo(page, 6000, 4000, {
      ...{ type: "image/png", clear: true },
    });
    expect(await chosen(clear, "image/png")).toEqual({
      size: [5477, 3651],
      colors: ["#c00", "#0c0", "#00c", "#fff"],
    });
    await upload(page);
    const [{ type, bytes }] = await sent(page);
    expect(type).toBe("image/jpeg");
    expect(bytes).toBeLessThanOrEqual(LIMIT);
  });

  test("a photo that ends too early", async ({ page }) => {
    const whole = await photo(page, 5712, 4284, { grain: 20 });
    await choose(page, whole.subarray(0, whole.length - 5000));
    await expect(page.getByRole("alert")).toHaveText(
      "This image is damaged or cannot be read.",
    );
    await expect(preview(page)).toHaveCount(0);
    expect(await sent(page)).toEqual([]);
  });
});

test.describe("Back", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true });

  test("Back closes what is on top", async ({ page }) => {
    const address = await reading(page);
    const writes: string[] = [];
    page.on("request", (sent) => {
      // Reading a line asks with a body, and saves nothing.
      if (!["GET", "POST"].includes(sent.method())) writes.push(sent.url());
    });
    for (const line of [CLOVES, ONION]) {
      const before = await standing(page);
      await openLine(page, line);
      await settled(page, 1);
      await page.goBack();
      await settled(page, 0);
      expect(await standing(page)).toEqual(before);
      await expect(inPage(page, line)).toBeFocused();
    }
    // One that was closed in another way leaves nothing behind.
    await openLine(page, CLOVES);
    await page.keyboard.press("Escape");
    await settled(page, 0);
    await page.goBack();
    await expect(page).toHaveURL(/\/recipes$/);
    expect(writes).toEqual([]);
    await page.goForward();
    await expect(page).toHaveURL(address);
    // Forward finds the entry of what was closed, and stays here.
    await recipeLoaded(page);
    await page.evaluate(() => window.history.forward());
    await settled(page, 0);
    await page.goBack();
    await expect(page).toHaveURL(/\/recipes$/);
  });

  test("a link out of a sheet", async ({ page }) => {
    const address = await reading(page);
    const stock = place(page, "Stock");
    // Pressed while the sheet is open, right after it closed, and while its entry goes.
    for (const [closes, apart] of [
      [false, 0],
      [true, 0],
      [true, 4],
      [true, 40],
    ] as const) {
      const sheet = await openLine(page, CLOVES);
      await settled(page, 1);
      await both(
        page,
        closes ? button(sheet, "Close") : sheet,
        page.locator("a[href='/stock']"),
        apart,
      );
      await expect(stock).toHaveAttribute("aria-current", "page");
      await settled(page, 0);
      await page.goBack();
      await expect(page).toHaveURL(address);
      await recipeLoaded(page);
      await settled(page, 0);
      await page.goBack();
      await expect(page).toHaveURL(/\/recipes$/);
      await expect(button(page, "New recipe")).toBeVisible();
      await page.goForward();
      await recipeLoaded(page);
    }
  });

  test("one sheet after another", async ({ page }) => {
    const address = await reading(page);
    const { scroll } = await standing(page);
    for (const apart of [0, 2, 4, 8, 16, 40]) {
      const sheet = await openLine(page, CLOVES);
      await settled(page, 1);
      await both(page, button(sheet, "Close"), inPage(page, ONION), apart);
      await expect(popup(page, ONION)).toBeVisible();
      await expect(popup(page, CLOVES)).toHaveCount(0);
      await settled(page, 1);
      expect((await standing(page)).scroll).toBe(scroll);
      await page.goBack();
      await settled(page, 0);
      expect(await standing(page)).toMatchObject({ address, scroll });
    }
    await page.goBack();
    await expect(page).toHaveURL(/\/recipes$/);
  });

  test("the reader's place outlives the entry of a sheet", async ({ page }) => {
    await reading(page);
    await openLine(page, CLOVES);
    await settled(page, 1);
    // The page corrects its scroll while the sheet is open, and closing must not undo that.
    await page.evaluate(() => window.scrollTo(0, 450));
    await page.goBack();
    await settled(page, 0);
    expect((await standing(page)).scroll).toBe(450);
    await openLine(page, CLOVES);
    await settled(page, 1);
    await page.evaluate(() => window.scrollTo(0, 500));
    await page.keyboard.press("Escape");
    await settled(page, 0);
    expect((await standing(page)).scroll).toBe(500);
  });

  test("Back twice with an unsaved photo", async ({ page }) => {
    const address = await reading(page);
    const sheet = await unsavedPhoto(page);
    const asks = popup(page, "Close without saving?");
    const { scroll } = await standing(page);
    await page.goBack();
    await expect(asks).toBeVisible();
    await settled(page, 2);
    await page.goBack();
    await expect(asks).toHaveCount(0);
    await settled(page, 1);
    // As fast as it can be heard. The first Back opens the question, and the app goes forward again.
    // The second one comes at the moment that this arrives, and takes the question away.
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => {
        window.addEventListener("popstate", function landed() {
          if (!(window.history.state as { over?: boolean }).over) return;
          window.removeEventListener("popstate", landed);
          window.history.back();
        });
        window.history.back();
      });
      await expect(asks).toHaveCount(0);
      await settled(page, 1);
      await expect(sheet.getByRole("application")).toBeVisible();
      expect(await standing(page)).toMatchObject({ address, scroll });
    }
    await page.goBack();
    await button(asks, "Close without saving").click();
    await settled(page, 0);
    await page.goBack();
    await expect(page).toHaveURL(/\/recipes$/);
  });

  test("a busy sheet takes the next Back", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await register(page, { chef: true });
    const made = await withOldList(page);
    await page.goto("/recipes/" + made.id);
    await recipeLoaded(page);
    await fromMenu(page, "History");
    const address = page.url();
    // This question has a button of its own, and does not close while it works.
    let answer = () => undefined as void;
    const held = new Promise<void>((over) => (answer = over));
    await page.route("**/groceries/*", async (route) => {
      await held;
      await route.fallback();
    });
    await button(page, /^Remove the old list/).click();
    const asks = popup(page, "Remove this old grocery list?");
    await button(asks, "Remove the old list").click();
    await expect(button(asks, "Removing…")).toBeVisible();
    for (let i = 0; i < 2; i++) {
      await page.goBack();
      await settled(page, 1);
      await expect(page).toHaveURL(address);
    }
    answer();
    await settled(page, 0);
    await expect(page.getByText("In the way")).toHaveCount(0);

    // Then the recipe goes, with both of its pages.
    await button(page, "Close message").click();
    await page.getByLabel("I know that this cannot be undone").check();
    await button(page, "Remove for good").click();
    await expect(page.getByText("“Lemon cake” was removed")).toBeVisible();
    await expect(page).toHaveURL(/\/recipes$/);
    await expect(button(page, "New recipe")).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("main")).not.toContainText("Lemon cake");
    expect(page.url()).not.toContain(made.id);
  });

  test("Back after a reload", async ({ page }) => {
    const address = await reading(page);
    await openLine(page, CLOVES);
    await settled(page, 1);
    await page.reload();
    await recipeLoaded(page);
    await page.goBack();
    await expect(page).toHaveURL(/\/recipes$/);

    // A sheet that opens again by itself takes the first Back.
    await page.goForward();
    await expect(page).toHaveURL(address);
    await recipeLoaded(page);
    await place(page, "Meals").click();
    await button(page, "Add to today").click();
    const sheet = popup(page, "Add to today");
    await sheet.getByText("Weeknight chicken curry").click();
    await settled(page, 1);
    await page.reload();
    await expect(sheet).toBeVisible();
    await settled(page, 1);
    await page.goBack();
    await settled(page, 0);
    await expect(page).toHaveURL(/\/meals$/);
    await page.goBack();
    await expect(page).toHaveURL(address);
  });

  test("Back with a menu open", async ({ page }) => {
    await reading(page);
    await button(page, "More actions").click();
    await expect(page.getByRole("menuitem", { name: "Print" })).toBeVisible();
    expect((await standing(page)).entry).toBe(false);
    await page.goBack();
    await expect(page).toHaveURL(/\/recipes$/);
  });

  test("Back by touch", async ({ page }) => {
    const address = await reading(page);
    await cook(page, [chain("Rice", [butter("10")], ["Boil"])]);
    await page.goto(address);
    await recipeLoaded(page);
    const sheet = await openLine(page, CLOVES, tap);
    await tap(button(sheet, "Close"));
    await settled(page, 0);
    await openLine(page, CLOVES, tap);
    await page.goBack();
    await settled(page, 0);
    await expect(page).toHaveURL(address);
  });
});

/** Saves a cooking plan of two batches. */
async function planned(page: Page, made: { id: string; revision_id: string }) {
  const path = `/recipes/${made.id}/cooking-plan`;
  type Plan = { version: number; selections: object };
  const plan = await call<Plan>(page, "GET", path);
  const { version } = await call<Plan>(page, "PUT", path, {
    ...{ base_revision: made.revision_id, version: plan.version, scale: "2" },
    ...{ selections: plan.selections, checked: [], component_choices: [] },
  });
  return { path, version };
}
/** A cake in the archive, with an old grocery list, as `u06b.spec.ts` has it. */
async function withOldList(page: Page) {
  const made = await seed(
    page,
    chain("Lemon cake", [butter("200")], ["Beat the butter"]),
  );
  const { path, version } = await planned(page, made);
  await call(page, "POST", path + "/groceries", { version });
  await call(page, "DELETE", path, { version });
  await call(page, "POST", `/recipes/${made.id}/archive`, {
    base_revision: made.revision_id,
  });
  return made;
}

/** What of the popup lies over something else, is cut off or is too low to use. */
const squeezed = (popup: Locator) =>
  popup.evaluate((box) => {
    const parts = [...box.children].filter((each) =>
      each.checkVisibility({ visibilityProperty: true }),
    );
    const name = (part: Element) =>
      part.tagName + " " + part.textContent?.trim().slice(0, 30);
    const found: string[] = [];
    // What stays at the end lies over the others until the end is reached.
    box.scrollTop = box.scrollHeight;
    parts.forEach((part, i) => {
      const next = parts[i + 1]?.getBoundingClientRect();
      if (next && part.getBoundingClientRect().bottom > next.top + 0.5)
        found.push("covered · " + name(part));
      const { height } = part.getBoundingClientRect();
      const { style } = part as HTMLElement;
      // One that scrolls by itself may give way.
      const scrolls = getComputedStyle(part).overflowY !== "visible";
      style.setProperty("flex-shrink", "0", "important");
      const whole = part.getBoundingClientRect().height;
      style.removeProperty("flex-shrink");
      if (scrolls ? height < 96 : height < whole - 1)
        found.push(`${height} of ${whole} px · ` + name(part));
    });
    for (const text of box.querySelectorAll("textarea"))
      if (text.clientHeight < 4 * parseFloat(getComputedStyle(text).lineHeight))
        found.push(`${text.clientHeight} px · a box for text`);
    const { top, bottom } = box.getBoundingClientRect();
    if (top < 0 || bottom > window.innerHeight + 0.5) found.push("off screen");
    box.scrollTop = 0;
    return found;
  });
const LOW = [
  { width: 734, height: 331 },
  { width: 375, height: 548 },
];

test.describe("a low screen", () => {
  /** Opens it at each size, looks at it, and closes it. */
  async function low(
    page: Page,
    name: string | RegExp,
    open: () => Promise<unknown>,
    { sizes = LOW, more = async () => {} } = {},
  ) {
    for (const size of sizes)
      await test.step(`${name} at ${size.width}`, async () => {
        await page.setViewportSize(size);
        await open();
        const shown = popup(page, name);
        await expect(shown).toBeVisible();
        await more();
        // A list or a picture in it can still be on its way.
        await expect.poll(() => squeezed(shown)).toEqual([]);
        await expectNoSideways(page);
        await button(shown, "Close").click();
        await expect(shown).toHaveCount(0);
      });
  }
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await register(page, { chef: true });
  });

  test("every sheet and question on a low screen", async ({ page }) => {
    test.slow();
    const made = await makeRecipe(page, curry());
    await low(page, "Paste or upload a recipe", async () => {
      await page.goto("/recipes");
      await openMore(page);
      await button(page, "Paste or upload a recipe").click();
      // Not so high either that nothing after it can be seen on a phone held upright.
      if (page.viewportSize()!.width === 375)
        await expect(page.getByLabel("Or a saved web page")).toBeInViewport();
    });

    await page.goto("/recipes/" + made.id);
    await recipeLoaded(page);
    await low(page, CLOVES, () => openLine(page, CLOVES), {
      more: async () => {
        for (const part of await popup(page, CLOVES).locator("summary").all())
          await part.click();
      },
    });
    await low(page, "Make a variant", () => fromMenu(page, "Make a variant"));
    await low(page, "Archive this recipe?", () => fromMenu(page, "Archive"));
    await low(page, "Change picture", () => fromMenu(page, "Change picture"));
    const sheet = popup(page, "Change picture");
    for (const size of LOW)
      await test.step("a photo at " + size.width, async () => {
        await page.setViewportSize(size);
        await unsavedPhoto(page);
        await expect.poll(() => squeezed(sheet)).toEqual([]);
        // The press at the end is there from the start.
        await expect(button(sheet, "Save photo")).toBeInViewport({ ratio: 1 });
        await button(sheet, "Close").click();
        const asks = popup(page, "Close without saving?");
        await expect.poll(() => squeezed(asks)).toEqual([]);
        await button(asks, "Close without saving").click();
        await expect(sheet).toHaveCount(0);
      });

    // Salt is counted, so its amount is asked for.
    await counted(page, "food:salt", "0");
    await typed(page, "paper towels", "salt");
    await openShopping(page);
    await low(page, "Paper towels", () =>
      details(page, "paper towels").click(),
    );
    await details(page, "paper towels").click();
    await low(page, "Remove paper towels?", () =>
      button(page, "Remove paper towels").click(),
    );
    await page.keyboard.press("Escape");
    await tick(page, "salt").click();
    await low(page, "How much did you buy?", () => inStock(page).click());

    await page.goto("/meals");
    await low(page, "Add to today", () => button(page, "Add to today").click());

    await call(page, "POST", "/recipes", {
      document: {
        ...{ title: "Soup", steps: [{ text: "Cook." }] },
        ingredients: [{ text: "1 tbsp zaatar" }],
      },
    });
    await page.goto("/foods");
    await low(page, "Choose a food for “zaatar”", () =>
      button(page, /zaatar/)
        .first()
        .click(),
    );
  });

  test("the sheets of an import on a low screen", async ({ page }) => {
    const text = recipePage({
      title: "Long stew",
      ingredients: Array.from(
        { length: 30 },
        (_, i) => `${i + 1} g spice ${i}`,
      ),
      steps: Array.from({ length: 30 }, (_, i) => `Stir in spice ${i}.`),
    });
    const { id } = await imported(page, text);
    await page.goto("/imports/" + id);
    await low(
      page,
      "Original",
      () => button(page, "Show original").first().click(),
      // On a wider screen it stands beside the recipe.
      { sizes: LOW.slice(1) },
    );
    await openLibrary(page);
    await devMode(page);
    const fetched = async () => {
      await page.goto("/imports");
      await page
        .getByLabel("Public recipe URL")
        .fill("https://recipes.example/soup");
      await button(page, "Fetch URL for review").click();
    };
    await fetched();
    await saveImport(page);
    await fetched();
    await button(page, "Recheck source").click();
    await low(page, "The earlier import", () =>
      button(page, /^Show the earlier one/).click(),
    );
  });

  test("questions on a low screen", async ({ page }) => {
    const { id } = await withOldList(page);
    await page.goto(`/recipes/${id}/history`);
    await low(page, "Remove this old grocery list?", () =>
      button(page, /^Remove the old list/).click(),
    );
    await call(page, "POST", `/recipes/${id}/unarchive`, {
      base_revision: (await call(page, "GET", "/recipes/" + id)).revision_id,
    });
    await page.reload();
    await low(page, "Make a variant from version 1", () =>
      button(page, "Make a variant from version 1").click(),
    );
    const session = await cook(page, [chain("Rice", [butter("10")], ["Boil"])]);
    await page.goto("/cooking/" + (await session()).id);
    await low(page, /^Drop /, () => button(page, "Drop this cook").click());
  });

  test("the tapped line of the original is in view", async ({ page }) => {
    const { id } = await imported(
      page,
      recipePage({
        title: "Long stew",
        ingredients: Array.from(
          { length: 30 },
          (_, i) => `${i + 1} g spice ${i}`,
        ),
        steps: Array.from({ length: 30 }, (_, i) => `Stir in spice ${i}.`),
      }),
    );
    await page.setViewportSize(LOW[1]);
    await page.goto("/imports/" + id);
    await button(page, /^Edit 28 g spice 27/).click();
    await button(page, "Show original").first().click();
    const line = popup(page, "Original").getByText("28 g spice 27");
    await expect(line).toBeInViewport({ ratio: 1 });
  });
});

for (const width of [390, 768, 1280])
  test(`a cook that shows up late · ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await register(page, { chef: true });
    // Without servings it says its batches.
    const made = await makeRecipe(page, { ...curry(), servings: null });
    await planned(page, made);
    await call(page, "POST", "/cook-sessions", {
      ...{ recipe_id: made.id, scale: "1" },
    });
    // The list of cooks comes only when the page no longer waits for it.
    let release = () => undefined as void;
    const held = new Promise<void>((go) => (release = go));
    await page.route(/\/api\/cook-sessions$/, async (route) => {
      await held;
      await route.fallback();
    });
    await page.goto("/recipes/" + made.id);
    await expect(button(page, "More actions")).toBeVisible();
    await expect(page.getByText("2 batches", { exact: true })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.locator("article button:visible").last().focus();
    // Another button can be the last one later.
    const last = page.locator("article button:focus");
    const place = async () => (await last.boundingBox())!.y;
    await last.evaluate((node) =>
      node.scrollIntoView({ block: "center", behavior: "instant" }),
    );
    // Its scroll is known by the next frame.
    await page.evaluate(() => new Promise((go) => requestAnimationFrame(go)));
    const before = await place();
    release();
    await expect(page.getByRole("region", { name: "Now cooking" })).toHaveCount(
      1,
    );
    await expect(page.getByText("2 batches", { exact: true })).toHaveCount(0);
    await recipeLoaded(page);
    expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(1);
  });

test.describe("an own timer", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true });
  const timers = (page: Page) => page.getByRole("region", { name: "Timers" });
  const opener = (page: Page) =>
    timers(page).locator("summary").filter({ hasText: "Start a timer" });
  const boxes = (page: Page) =>
    ["Timer name", "Minutes", "Seconds"].map((name) =>
      timers(page).getByLabel(name, { exact: true }),
    );
  const step = (page: Page) => timers(page).getByLabel("Step (optional)");
  const holds = async (page: Page, ...words: string[]) => {
    for (const [i, box] of boxes(page).entries())
      await expect(box).toHaveValue(words[i]);
  };
  /** A cook with a cook of rice, on the page of it. */
  async function cooking(page: Page) {
    await register(page, { chef: true });
    const now = await cook(page, [
      chain("Rice", [butter("10")], ["Boil", "Rest"]),
    ]);
    const { id } = await now();
    await page.goto("/cooking/" + id);
    await expect(timers(page)).toBeVisible();
    return { id, now };
  }
  async function type(page: Page, press = (it: Locator) => it.click()) {
    await press(opener(page));
    const words = ["Eggs", "8", "30"];
    for (const [i, box] of boxes(page).entries()) {
      await press(box);
      await page.keyboard.type(words[i]);
    }
    await step(page).selectOption({ label: "Boil in Rice" });
  }

  test("an own timer is kept for its cook", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const { id, now } = await cooking(page);
    const other = await cook(page, [chain("Soup", [butter("5")], ["Stir"])]);
    await type(page);
    await place(page, "Stock").click();
    await expect(page).toHaveURL(/stock$/);
    await page.goBack();
    // It is open, so what was typed can be seen.
    await expect(boxes(page)[0]).toBeVisible();
    await holds(page, "Eggs", "8", "30");
    await expect(step(page)).toHaveValue(/./);
    await page.reload();
    await expect(boxes(page)[0]).toBeVisible();
    await holds(page, "Eggs", "8", "30");
    expect((await now()).timers).toEqual([]);

    await page.goto("/cooking/" + (await other()).id);
    await expect(opener(page)).toBeVisible();
    await expect(boxes(page)[0]).toBeHidden();
    await opener(page).click();
    await holds(page, "", "", "");

    await page.goto("/cooking/" + id);
    await button(page, "Start timer").click();
    await expect(timers(page).getByRole("listitem")).toContainText("Eggs");
    await holds(page, "", "", "");
    await expect(step(page)).toHaveValue("");
    await page.reload();
    await expect(timers(page).getByRole("listitem")).toContainText("Eggs");
    await expect(boxes(page)[0]).toBeHidden();
    expect((await now()).timers).toMatchObject([
      { label: "Eggs", duration_seconds: 510 },
    ]);
  });

  test("a lost start and a reload make one timer", async ({ page }) => {
    const { id, now } = await cooking(page);
    const path = "/cook-sessions/" + id;
    const before = await now();
    const sent: Array<{ operation_id: string; version: number }> = [];
    let behind = true;
    await page.route("**/api" + path + "/timers", async (route) => {
      sent.push(route.request().postDataJSON() as (typeof sent)[number]);
      behind = sent.length === 1;
      const reply = await route.fetch();
      // The first one arrives, and its reply is lost.
      if (sent.length > 1) return route.fulfill({ response: reply });
      await route.abort("failed");
    });
    // Until the second one the page reads the cook as it was before both.
    await page.route("**/api" + path, (route) =>
      behind ? route.fulfill({ json: before }) : route.fallback(),
    );
    await type(page);
    await button(page, "Start timer").click();
    await expect(timers(page).getByRole("alert")).toContainText(
      "No answer came",
    );
    // Something else changes the cook, so another start would name another version.
    await call(page, "POST", path + "/timers", {
      ...{ version: (await now()).version, label: "Rice" },
      duration_seconds: 600,
    });
    await page.reload();
    await holds(page, "Eggs", "8", "30");
    await button(page, "Start timer").click();
    await expect(
      timers(page).getByRole("listitem").filter({ hasText: "Eggs" }),
    ).toHaveCount(1);
    await holds(page, "", "", "");
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect((await now()).timers.map(({ label }) => label).sort()).toEqual([
      "Eggs",
      "Rice",
    ]);

    // One that is in the list by the time the page shows needs no press.
    await page.reload();
    await type(page);
    sent.length = 0;
    await page.route("**/api" + path, () => undefined);
    await button(page, "Start timer").click();
    await expect(timers(page).getByRole("alert")).toContainText(
      "No answer came",
    );
    await page.unroute("**/api" + path);
    await page.reload();
    await expect(
      timers(page).getByRole("listitem").filter({ hasText: "Eggs" }),
    ).toHaveCount(2);
    await expect
      .poll(() => page.evaluate(() => JSON.stringify(sessionStorage)))
      .not.toContain("Eggs");
  });

  test("the next person sees no timer", async ({ page }) => {
    const { id } = await cooking(page);
    await type(page);
    await signOut(page);
    await register(page, { chef: true });
    expect(await storedText(page)).not.toContain("Eggs");
    await page.goto("/cooking/" + id);
    await expect(page.getByRole("main")).not.toContainText("Eggs");
  });

  test("an own timer by touch", async ({ page }) => {
    const { now } = await cooking(page);
    await type(page, tap);
    await tap(button(page, "Start timer"));
    await expect(timers(page).getByRole("listitem")).toContainText("Eggs");
    expect((await now()).timers).toHaveLength(1);
  });
});

// Only WebKit kept the old width, so this fails only there without the rule for `legend` in theme.css.
test("a turned phone leaves no title wider than the screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await register(page, { chef: true });
  const { whole } = await lasagna(page);
  const meal = await call<{ id: string }>(page, "POST", "/meals", {
    name: "Lasagna night",
    multiplier: "1",
    dishes: [dish(whole)],
  });
  await page.goto("/meals/" + meal.id);
  await button(page, "Show totals").click();
  const titles = page.locator("legend").filter({ hasText: " batch for " });
  await expect(titles.first()).toBeVisible();
  // No title ends past the box that it belongs to.
  const outside = () =>
    titles.evaluateAll((all) =>
      all
        .filter((title) => {
          const box = title.parentElement!.getBoundingClientRect();
          return title.getBoundingClientRect().right > box.right + 1;
        })
        .map((title) => title.textContent),
    );
  for (const [width, height] of [
    [390, 844],
    [844, 390],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await expect.poll(outside, `${width} px`).toEqual([]);
    await expectNoSideways(page);
  }
});

// Safari scrolls to what gets the focus a moment later, and not at all once the page got shorter (`focusInView`).
test.describe("by touch, when what was below is gone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  const toEnd = async (page: Page) => {
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    expect(await page.evaluate(() => scrollY)).toBeGreaterThan(300);
  };

  test("a closed tool leads back to its menu", async ({ page }) => {
    await reading(page);
    await fromMenu(page, "Units and measurements");
    const tool = page.getByRole("group", { name: "Units and measurements" });
    await expect(tool).toBeFocused();
    await toEnd(page);
    await tap(button(tool, "Close"));
    await expect(tool).toHaveCount(0);
    await expect(button(page, "More actions")).toBeFocused();
    await expect(button(page, "More actions")).toBeInViewport();
  });

  test("a saved choice says so in view", async ({ page }) => {
    await register(page);
    const learned = (n: number) => ({
      ...{ subject: `food:${n}`, subject_name: `Food ${n}` },
      ...{ value: `food:${n}`, value_name: `Food ${n}`, origin: "manual" },
      ...{ reason: "", confidence: 0, candidate: null },
      counts: { deliberate: 0, passive: 0 },
    });
    await page.route("**/api/learning/**", (route) =>
      route.fulfill({
        json:
          route.request().method() === "POST"
            ? {}
            : {
                ...{ capability: "food.choice", scope: "personal" },
                ...{ enabled: true, active_version: 1 },
                versions: [{ version: 1, rule: {} }],
                preferences: Array.from({ length: 9 }, (_, n) => learned(n)),
              },
      }),
    );
    await page.goto("/settings");
    await tap(page.getByRole("link", { name: "Open what the app learned" }));
    await tap(button(page, "Reset Food 8"));
    await toEnd(page);
    await tap(button(page.getByRole("dialog"), "Reset"));
    const said = page.getByText("Food 8 was reset.");
    await expect(said).toBeVisible();
    await expect(said).toBeInViewport();
  });
});

test("large text does not scroll sideways", async ({ page }) => {
  test.slow();
  await page.setViewportSize(SCREENS.phone);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await register(page, { chef: true });
  const [garden, market] = await scallions.seed(page);
  // One of two foods stands further in, so it has the least room.
  const { id } = await makeRecipe(page, {
    title: "Pancakes",
    ingredients: [{ text: "1 cup milk or cream" }],
    steps: [{ text: "Mix." }],
  });
  const field = (name: string | RegExp) =>
    page.getByRole("textbox", { name, exact: true });
  /** Each of these fields and the page, with the text as it is and twice as large. */
  const fits = async (...fields: Locator[]) => {
    for (const each of fields)
      expect((await each.boundingBox())!.width).toBeGreaterThanOrEqual(160);
    const large = await page.addStyleTag({
      content: "html { font-size: 200%; }",
    });
    for (const each of fields) {
      await expect(each).toBeVisible();
      const { x, width } = (await each.boundingBox())!;
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x + width).toBeLessThanOrEqual(SCREENS.phone.width);
    }
    await expectNoSideways(page);
    await large.evaluate((node: HTMLElement) => node.remove());
  };

  await page.goto(`/recipes/${id}/edit`);
  await button(page, "Details of 1 cup milk or cream").click();
  await page.getByText("Choose from your foods").first().click();
  await fits(field(/^Search foods/).first());
  // The longest words of a list are wider than its box.
  await page.getByText("Packages and other measures").first().click();
  await fits(page.getByLabel("Measured of").first());

  await page.goto("/foods");
  await page.locator("summary").filter({ hasText: "Categories" }).click();
  await fits(field("Food name"), field("New category"));

  await page.goto("/foods/" + garden);
  await button(page, "Merge into another food").click();
  await fits(field("Another name"), field(/^Search foods/).first());

  // Food that came after the merge, so its shares are asked for before the merge is undone.
  await scallions.merge(page, [garden, market]);
  await scallions.send(
    page,
    "/stock/change",
    scallions.bought(market, "50", 4),
  );
  await page.goto("/foods/" + garden);
  await button(page, "Past merges").click();
  const name = "Garden scallions into Market scallions";
  await button(page, "Preview the undo of " + name).click();
  await button(page, "Split " + name).click();
  await fits(
    ...["Garden scallions", "Market scallions"].map((food) =>
      field(food + ", share of stock in g"),
    ),
  );
});

test("the head for the Home Screen", async ({ page, request }) => {
  const server = await (
    await request.get("/", { headers: { accept: "text/html" } })
  ).text();
  expect(server).toContain("<title>Stockpot</title>");
  await page.goto("/");
  const head = (selector: string, attribute: string) =>
    page.locator("head " + selector).getAttribute(attribute);
  // Safari names the app after this, and not after the page that was open.
  expect(await head("meta[name=apple-mobile-web-app-title]", "content")).toBe(
    "Stockpot",
  );
  const address = (await head("link[rel=apple-touch-icon]", "href"))!;
  expect(address).toMatch(/^\/assets\/[^/]+\.png$/);
  // Nobody is signed in here.
  const icon = await request.get(address);
  expect(icon.headers()["content-type"]).toBe("image/png");
  const bytes = await icon.body();
  // The size, 8 bits a color, and colors without transparency.
  expect(bytes.subarray(1, 4).toString()).toBe("PNG");
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([180, 180]);
  expect([bytes[24], bytes[25]]).toEqual([8, 2]);
  await register(page);
  await openLibrary(page);
  await expect(page).toHaveTitle("Recipes · Stockpot");
});

test.describe("every way to use it", () => {
  const TEXT = "The text of the image";
  const chooser = (page: Page) => page.getByLabel(/^Photo, screenshot/);
  const preview = (page: Page) =>
    page.getByRole("img", { name: "Preview of the chosen image" });
  /** A cook with an own timer to start, on its page. */
  async function cooking(page: Page) {
    const now = await cook(page, [chain("Rice", [butter("10")], ["Boil"])]);
    const { id } = await now();
    await page.goto("/cooking/" + id);
    return now;
  }
  const timers = (page: Page) => page.getByRole("region", { name: "Timers" });
  const opener = (page: Page) =>
    timers(page).locator("summary").filter({ hasText: "Start a timer" });

  /** Chooses the photo through the button of the browser, uploads it, and closes it once shown. */
  async function goesUp(
    page: Page,
    press: (control: Locator) => Promise<void>,
  ) {
    const large = lying(await photo(page, 5712, 4284));
    await page.goto("/images");
    const asked = page.waitForEvent("filechooser");
    await press(chooser(page));
    await (
      await asked
    ).setFiles({ name: "page.jpg", mimeType: "image/jpeg", buffer: large });
    await expect(preview(page)).toBeVisible({ timeout: 30_000 });
    await press(button(page, "Upload image"));
    await expect(page.getByLabel(TEXT)).toBeVisible();
  }

  test("by keyboard", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await register(page, { chef: true });
    const key = async (control: Locator) => {
      await pressEnter(control);
    };
    const shown = async (control: Locator) => {
      await control.focus();
      await expect(control).toBeFocused();
      await expectFocusShown(control);
      await key(control);
    };
    // Any key first, so that the browser shows the focus.
    await page.keyboard.press("Tab");
    await goesUp(page, shown);

    const now = await cooking(page);
    await page.keyboard.press("Tab");
    await shown(opener(page));
    await page.getByLabel("Timer name").focus();
    await page.keyboard.type("Eggs");
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Minutes", { exact: true })).toBeFocused();
    await page.keyboard.type("8");
    await page.keyboard.press("Enter");
    await expect(timers(page).getByRole("listitem")).toContainText("Eggs");
    await expect(page.getByLabel("Timer name")).toBeFocused();
    expect((await now()).timers).toHaveLength(1);

    // After a Back the focus goes where it goes after “Close”.
    const { id } = await makeRecipe(page, curry());
    await page.goto("/recipes/" + id);
    await recipeLoaded(page);
    const line = page.getByRole("button", { name: CLOVES }).first();
    for (const close of [
      () => key(button(page, "Close").first()),
      () => page.goBack(),
    ]) {
      await shown(line);
      await settled(page, 1);
      await close();
      await settled(page, 0);
      await expect(line).toBeFocused();
    }
  });

  test.describe("on a phone", () => {
    test.use({ viewport: SCREENS.phone, hasTouch: true });
    test("a large photo by touch", async ({ page }) => {
      await register(page, { chef: true });
      await goesUp(page, tap);
    });
  });

  test("offline", async ({ page, context }) => {
    await register(page, { chef: true });
    const now = await cooking(page);
    await opener(page).click();
    await page.getByLabel("Timer name").fill("Eggs");
    await page.getByLabel("Minutes", { exact: true }).fill("8");
    await context.setOffline(true);
    await button(page, "Start timer").click();
    await expect(timers(page).getByRole("alert")).toHaveText(
      "There is no connection, so nothing was sent.",
    );
    await expect(page.getByLabel("Timer name")).toHaveValue("Eggs");
    await context.setOffline(false);
    await button(page, "Start timer").click();
    await expect(timers(page).getByRole("listitem")).toContainText("Eggs");
    expect((await now()).timers).toHaveLength(1);

    const large = await photo(page, 5712, 4284);
    await page.goto("/images");
    await chooser(page).setInputFiles({
      ...{ name: "page.jpg", mimeType: "image/jpeg", buffer: large },
    });
    await expect(preview(page)).toBeVisible({ timeout: 30_000 });
    // Not before that: Playwright's WebKit then reads no files either.
    await context.setOffline(true);
    await button(page, "Upload image").click();
    await expect(page.getByRole("alert").first()).toBeVisible();
    await expect(preview(page)).toBeVisible();
    await context.setOffline(false);
    await button(page, "Upload image").click();
    await expect(page.getByLabel(TEXT)).toBeVisible();
  });

  test("every size, light and dark, without motion", async ({ page }) => {
    test.setTimeout(240_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await register(page, { chef: true });
    const { id } = await makeRecipe(page, curry());
    const check = async (stage: string) => {
      await test.step(stage, async () => {
        for (const width of [390, 768, 1280]) {
          await page.setViewportSize({ width, height: 844 });
          await expectNoSideways(page);
          await expectTouchable(page);
          if (width !== 768) await expectReadable(page);
          expect(
            await page.evaluate(
              () =>
                document
                  .getAnimations()
                  .filter(({ playState }) => playState === "running").length,
            ),
          ).toBe(0);
        }
        await page.setViewportSize(SCREENS.phone);
        const large = await page.addStyleTag({
          content: "html { font-size: 200%; }",
        });
        await expectNoSideways(page);
        await large.evaluate((node: HTMLElement) => node.remove());
        const words = await page.locator("body").innerText();
        // The name of the test's own cook has one.
        expect(words.replace(/fixture_\S+/g, "")).not.toMatch(
          /[0-9a-f]{8}-[0-9a-f]{4}|[0-9a-f]{32}/,
        );
      });
    };

    const large = await photo(page, 5712, 4284);
    await page.goto("/images");
    await chooser(page).setInputFiles({
      ...{ name: "page.jpg", mimeType: "image/jpeg", buffer: large },
    });
    await expect(preview(page)).toBeVisible({ timeout: 30_000 });
    await check("a photo that was made smaller");
    await chooser(page).setInputFiles({
      ...{ name: "page.jpg", mimeType: "image/jpeg" },
      buffer: large.subarray(0, large.length - 5000),
    });
    await expect(page.getByRole("alert")).toBeVisible();
    await check("a damaged photo");

    await cooking(page);
    await opener(page).click();
    await page.getByLabel("Timer name").fill("Eggs");
    await page.getByLabel("Minutes", { exact: true }).fill("8");
    await page.route(/\/timers$/, (route) => route.abort("failed"));
    await button(page, "Start timer").click();
    await expect(timers(page).getByRole("alert")).toBeVisible();
    await check("a timer without an answer");

    // As on an iPhone.
    await page.addInitScript(() => {
      delete (Element.prototype as { requestFullscreen?: unknown })
        .requestFullscreen;
    });
    await page.goto("/recipes/" + id);
    await recipeLoaded(page);
    await openLine(page, CLOVES);
    await check("a sheet");
    await page.goBack();
    await settled(page, 0);
    await fromMenu(page, "Kitchen view");
    await expect(button(page, "Exit kitchen view")).toBeVisible();
    await expect(page.getByText(/fullscreen/i)).toHaveCount(0);
    await check("kitchen view without fullscreen");
  });
});
