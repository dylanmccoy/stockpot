import { randomUUID } from "node:crypto";
import {
  expect,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";
import type { Reply } from "../src/platform/api";
import { cook, press } from "./cooking";
import { BUTTER, call, chain, line, seed, tabTo } from "./dinners";
import {
  inWebKit,
  openLibrary,
  register,
  SCREENS,
  signOut,
  storedText,
  tabToken,
  tap,
  test,
} from "./fixtures";
import { expectFocusShown } from "./keyboard";
import { fromMenu, recipeLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

// “Change picture” on the recipe page. Every photo is made here, never taken from a person.

type Summary = Reply<"ScaledSummary">;
type Color = "red" | "green" | "blue" | "yellow" | "white";

const button = (part: Page | Locator, name: string | RegExp) =>
  part.getByRole("button", { name, exact: true });
const sheet = (page: Page) =>
  page.getByRole("dialog", { name: "Change picture" });
const frame = (page: Page) => sheet(page).getByRole("application");
const band = (page: Page) => page.locator("article header");
const said = (page: Page, words: string) =>
  // The message of an earlier save can still be there.
  expect(page.getByText(words, { exact: true }).first()).toBeVisible();
const read = (page: Page, id: string) =>
  call<Summary>(page, "GET", "/recipe-summaries/" + id);
const soup = () => ({
  ...chain(
    "Soup",
    [line("butter", "100 g butter", "100", BUTTER)],
    ["Melt 100 g butter"],
  ),
  servings: 4,
});
/** A recipe of a new cook, with its page open. */
async function start(page: Page) {
  await register(page, { chef: true });
  // A sheet that still slides in has no place yet.
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { id } = await seed(page, soup());
  await page.goto("/recipes/" + id);
  await recipeLoaded(page);
  return id;
}
const openSheet = async (
  page: Page,
  act?: (control: Locator) => Promise<void>,
) => {
  await fromMenu(page, "Change picture", act);
  await expect(button(sheet(page), "Pick a drawing")).toBeVisible();
};
/** Saves a drawing or removes the picture, as somebody else does. */
const elsewhere = async (page: Page, id: string, dish_type: string) =>
  call<Reply<"RecipePicture">>(page, "PUT", `/recipes/${id}/picture/drawing`, {
    ...{ version: (await read(page, id)).picture.version, dish_type },
    ...{ color: "pink", ingredients: ["cherry"] },
  });

/** A photo with another color in each quarter: red and green above, blue and yellow below. */
async function photo(
  page: Page,
  [width, height] = [1600, 1200],
  type: "jpeg" | "png" | "webp" = "jpeg",
  clear = false,
) {
  const data = await page.evaluate(
    ([width, height, type, clear]) => {
      const canvas = document.createElement("canvas");
      Object.assign(canvas, { width, height });
      const pen = canvas.getContext("2d")!;
      const [w, h] = [width / 2, height / 2];
      ["red", "lime", "blue", "yellow"].forEach((color, i) => {
        if (clear && !i) return;
        pen.fillStyle = color;
        pen.fillRect((i % 2) * w, Math.floor(i / 2) * h, w, h);
      });
      return canvas.toDataURL("image/" + type).split(",")[1];
    },
    [width, height, type, clear] as const,
  );
  return {
    name: "soup." + type,
    mimeType: "image/" + type,
    buffer: Buffer.from(data, "base64"),
  };
}
const choose = async (page: Page, file: Awaited<ReturnType<typeof photo>>) => {
  await sheet(page)
    .locator("input[type=file]:not([capture])")
    .setInputFiles(file);
};
/** The colors of the four corners of a picture, near its edges. */
const corners = (page: Page, bytes: Buffer) =>
  page.evaluate(async (data) => {
    const image = await createImageBitmap(
      await (await fetch("data:image/jpeg;base64," + data)).blob(),
    );
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const pen = canvas.getContext("2d")!;
    pen.drawImage(image, 0, 0);
    const names: Record<string, string> = {
      ...{ "255,0,0": "red", "0,255,0": "green", "0,0,255": "blue" },
      ...{ "255,255,0": "yellow", "255,255,255": "white" },
    };
    const at = (x: number, y: number) => {
      const [r, g, b] = pen.getImageData(
        Math.floor(x * (image.width - 1)),
        Math.floor(y * (image.height - 1)),
        1,
        1,
      ).data;
      const key = [r, g, b].map((n) => (n > 128 ? 255 : 0)).join();
      return names[key] ?? key;
    };
    return {
      size: [image.width, image.height],
      colors: [at(0.02, 0.02), at(0.98, 0.02), at(0.02, 0.98), at(0.98, 0.98)],
    };
  }, bytes.toString("base64"));
const FOUR: Color[] = ["red", "green", "blue", "yellow"];

/** Every request that changes something, from now on. */
function writes(page: Page) {
  const sent: Request[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && !request.url().includes("/preview"))
      sent.push(request);
  });
  return sent;
}
/** Where the controls of the band are. */
const places = (page: Page) =>
  band(page)
    .locator("button, [role=tab], h1")
    .evaluateAll((all) =>
      all.map((each) => {
        const { x, y } = each.getBoundingClientRect();
        return [Math.round(x), Math.round(y)];
      }),
    );
/** Holds each reply that this matches until the test lets it go. */
async function holdBack(page: Page, url: string) {
  let release!: () => void;
  let asked!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const waiting = new Promise<void>((resolve) => (asked = resolve));
  await page.route(url, async (route) => {
    asked();
    await gate;
    await route.continue();
  });
  return { release, waiting };
}

test.describe("on a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true });

  test("take a photo to the page", async ({ page }) => {
    const id = await start(page);
    await tap(button(page, "More servings"));
    await expect(page.getByText("125 g butter").first()).toBeVisible();
    await openSheet(page, tap);
    // The camera, which gives a file like any other.
    const camera = page.waitForEvent("filechooser");
    await tap(button(sheet(page), "Take a photo"));
    await expect(
      sheet(page).locator("input[capture=environment]"),
    ).toBeAttached();
    await (await camera).setFiles(await photo(page));
    await expect(frame(page)).toBeFocused();
    const held = await holdBack(page, "**/api/recipe-summaries/" + id + "?*");
    await tap(button(sheet(page), "Save photo"));
    await said(page, "Photo saved");
    await expect(sheet(page)).toHaveCount(0);
    await expect(button(page, "More actions")).toBeFocused();
    await held.waiting;
    // The room for the photo is there before the page has read anything.
    const image = band(page).locator("img");
    await expect(image).toBeVisible();
    const before = await places(page);
    held.release();
    await expect(page.getByText("Looking at what you have…")).toHaveCount(0);
    expect(await places(page)).toEqual(before);
    await expect(page.getByText("125 g butter").first()).toBeVisible();
    await page.reload();
    await recipeLoaded(page);
    for (const [width, ...place] of [
      [390, 0, 390, 219],
      [768, 430, 338, 190],
      [1280, 717, 563, 317],
      [1920, 1280, 640, 360],
    ]) {
      await page.setViewportSize({ width, height: 844 });
      const box = (await image.boundingBox())!;
      [box.x, box.width, box.height].forEach((is, i) =>
        expect(Math.abs(is - place[i])).toBeLessThanOrEqual(1),
      );
    }
    expect(
      await image.evaluate((node: HTMLImageElement) => [
        node.naturalWidth,
        node.naturalHeight,
      ]),
    ).toEqual([1600, 900]);
  });

  test("everything by touch at 390 px", async ({ page }) => {
    const id = await start(page);
    await openSheet(page, tap);
    await choose(page, await photo(page));
    await expect(frame(page)).toBeVisible();
    // So low that the sheet scrolls.
    await page.setViewportSize({ width: 390, height: 560 });
    if (inWebKit(page)) {
      // Playwright moves a finger, and pinches with two, only in Chromium. Here the mouse drags.
      await expect(frame(page)).toHaveCSS("touch-action", "none");
      const photo = frame(page).locator("> div");
      const { x, y, width, height } = (await frame(page).boundingBox())!;
      const from = (await photo.boundingBox())!.y;
      await page.mouse.move(x + width / 2, y + height / 2);
      await page.mouse.down();
      await page.mouse.move(x + width / 2, y + height / 2 + 20, { steps: 4 });
      await page.mouse.up();
      const moved = async () => (await photo.boundingBox())!.y - from;
      await expect.poll(moved).toBeCloseTo(20, 0);
      await tap(button(sheet(page), "Larger"));
    } else {
      const touch = await page.context().newCDPSession(page);
      const finger = (type: string, ...points: number[][]) =>
        touch.send("Input.dispatchTouchEvent", {
          type: type as "touchStart",
          touchPoints: points.map(([x, y], id) => ({ x, y, id })),
        });
      const inner = frame(page).locator("> div");
      const style = (name: "top" | "width") =>
        inner.evaluate(
          (node: HTMLElement, name) => parseFloat(node.style[name]),
          name,
        );
      const box = (await frame(page).boundingBox())!;
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      expect(await style("width")).toBe(100);
      const top = await style("top");
      await finger("touchStart", [x, y]);
      await finger("touchMove", [x, y + 5]);
      await finger("touchMove", [x, y + 20]);
      await finger("touchEnd");
      await expect
        .poll(() => style("top"))
        .toBeCloseTo(top + (20 / box.height) * 100, 0);
      // Nothing behind the finger scrolled.
      const scrolled = () => sheet(page).evaluate((node) => node.scrollTop);
      expect(await scrolled()).toBe(0);
      await finger("touchStart", [x - 40, y], [x + 40, y]);
      await finger("touchMove", [x - 60, y], [x + 60, y]);
      await finger("touchMove", [x - 80, y], [x + 80, y]);
      await finger("touchEnd");
      await expect.poll(() => style("width")).toBeCloseTo(200, 0);
      // A drag beside the frame does scroll.
      expect(await scrolled()).toBe(0);
      const below = box.y + box.height + 40;
      await finger("touchStart", [x, below]);
      for (const by of [20, 40, 60, 80])
        await finger("touchMove", [x, below - by]);
      await finger("touchEnd");
      await expect.poll(scrolled).toBeGreaterThan(20);
    }
    for (const name of ["Smaller", "Larger", "Turn"])
      await tap(button(sheet(page), name));
    await tap(button(sheet(page), "Save photo"));
    await said(page, "Photo saved");
    await openSheet(page, tap);
    await tap(button(sheet(page), "Remove photo"));
    await tap(button(page, "Remove"));
    await said(page, "Photo removed");
    await openSheet(page, tap);
    await tap(button(sheet(page), "Pick a drawing"));
    await sheet(page).getByLabel("Dish").selectOption("salad");
    await tap(button(sheet(page), "Lime"));
    await tap(button(sheet(page), "Save drawing"));
    await said(page, "Drawing saved");
    expect((await read(page, id)).drawing!.dish_type).toBe("salad");
  });
});

test("crop by mouse", async ({ page }) => {
  const id = await start(page);
  await openSheet(page);
  await expect(button(sheet(page), "Take a photo")).toHaveCount(0);
  await choose(page, await photo(page, [1600, 1200]));
  // Four times as large, and moved until the blue corner fills the frame.
  for (let i = 0; i < 6; i++) await button(sheet(page), "Larger").click();
  const box = (await frame(page).boundingBox())!;
  for (let i = 0; i < 4; i++) {
    await page.mouse.move(box.x + 5, box.y + box.height - 5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 5, box.y + 5, { steps: 3 });
    await page.mouse.up();
  }
  const sent = page.waitForRequest((request) => request.method() === "PUT");
  await button(sheet(page), "Save photo").click();
  const bytes = (await sent).postDataBuffer()!;
  await said(page, "Photo saved");
  // 1600 / 1.25⁶ is 419 px wide, so 26 times 16 px.
  expect(await corners(page, bytes)).toEqual({
    size: [416, 234],
    colors: ["blue", "blue", "blue", "blue"],
  });
  expect((await read(page, id)).picture.photo).toMatchObject({
    ...{ width: 416, height: 234, media_type: "image/jpeg" },
  });
});

test("everything by keyboard", async ({ page }) => {
  await start(page);
  const act = (control: Locator) => press(page, control);
  await openSheet(page, act);
  const chooser = page.waitForEvent("filechooser");
  await act(button(sheet(page), "Choose a photo"));
  await (await chooser).setFiles(await photo(page));
  await expect(frame(page)).toBeFocused();
  await expectFocusShown(frame(page));
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("+");
  await act(button(sheet(page), "Turn"));
  await act(button(sheet(page), "Save photo"));
  await said(page, "Photo saved");
  await expect(button(page, "More actions")).toBeFocused();
  await openSheet(page, act);
  await act(button(sheet(page), "Remove photo"));
  await act(button(page, "Remove"));
  await said(page, "Photo removed");
  await expect(button(page, "More actions")).toBeFocused();
  await openSheet(page, act);
  await act(button(sheet(page), "Pick a drawing"));
  await expect
    .poll(() => page.evaluate(() => document.activeElement !== document.body))
    .toBe(true);
  await tabTo(page, sheet(page).getByLabel("Dish"));
  await page.keyboard.press("p");
  // The presses at the end lie over a long sheet, and never over what has the focus.
  await page.setViewportSize({ width: 1280, height: 520 });
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press("Tab");
    const inSight = await page.evaluate(() => {
      const control = document.activeElement!;
      const { left, right, top, bottom } = control.getBoundingClientRect();
      const across = (left + right) / 2;
      return [top + 2, bottom - 2].every((down) =>
        control.contains(document.elementFromPoint(across, down)),
      );
    });
    expect(inSight).toBe(true);
  }
  await act(button(sheet(page), "Lime"));
  await page.keyboard.press("Escape");
  const asks = page.getByRole("dialog", { name: "Close without saving?" });
  await act(button(asks, "Keep it open"));
  await act(button(sheet(page), "Save drawing"));
  await said(page, "Drawing saved");
  await expect(button(page, "More actions")).toBeFocused();
});

test("pick a drawing, then remove it and a photo", async ({ page }) => {
  const id = await start(page);
  const drawing = () => band(page).locator("svg").first().innerHTML();
  const inList = async () => {
    await openLibrary(page);
    const cards = page.getByRole("list", { name: "Recipes", exact: true });
    await expect(cards.locator("svg path").first()).toBeAttached();
    return cards.locator("svg").first().innerHTML();
  };
  const back = async () => {
    await page.goto("/recipes/" + id);
    await recipeLoaded(page);
  };
  const byRule = await drawing();
  const steady = await places(page);
  await openSheet(page);
  await button(sheet(page), "Pick a drawing").click();
  await sheet(page).getByLabel("Dish").selectOption({ label: "Stir fry" });
  await sheet(page).getByLabel("Color").selectOption({ label: "Dark brown" });
  await button(sheet(page), "Sweet potato").click();
  const preview = await sheet(page).locator("svg").first().innerHTML();
  await button(sheet(page), "Save drawing").click();
  await said(page, "Drawing saved");
  await expect.poll(drawing).toBe(preview);
  expect(await inList()).toContain('data-word="sweet_potato"');
  await back();
  expect(await drawing()).toBe(preview);
  await openSheet(page);
  await button(sheet(page), "Remove drawing").click();
  await said(page, "Drawing removed");
  await expect.poll(drawing).toBe(byRule);
  expect(await places(page)).toEqual(steady);

  await openSheet(page);
  await choose(page, await photo(page));
  await button(sheet(page), "Save photo").click();
  await said(page, "Photo saved");
  await expect(band(page).locator("img")).toBeVisible();
  await openSheet(page);
  await button(sheet(page), "Remove photo").click();
  await button(page, "Remove").click();
  await said(page, "Photo removed");
  await expect.poll(drawing).toBe(byRule);
  await back();
  expect(await drawing()).toBe(byRule);
  expect(await inList()).not.toContain("sweet_potato");
});

test("a file that is no photo", async ({ page }) => {
  await start(page);
  await openSheet(page);
  const good = await photo(page, [320, 180]);
  const no = async (file: typeof good, words: string | RegExp) => {
    await choose(page, file);
    await expect(sheet(page).getByRole("alert")).toContainText(words);
  };
  const file = (name: string, mimeType: string, text: string) => ({
    ...{ name, mimeType, buffer: Buffer.from(text) },
  });
  const cannot =
    "This browser cannot open this file as a photo. Use a JPEG or PNG.";
  await no(file("soup.jpg", "image/jpeg", "This is only text"), cannot);
  await no(file("soup.pdf", "application/pdf", "%PDF-1.4"), "HEIC");
  await no(
    file(
      ...(["soup.svg", "image/svg+xml"] as const),
      '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"/>',
    ),
    cannot,
  );
  await no(await photo(page, [319, 1000]), "This photo is too small");
  await choose(page, good);
  await expect(frame(page)).toBeVisible();
  await no(file("soup.jpg", "image/jpeg", "This is only text"), cannot);
  await expect(frame(page)).toBeVisible();
  // The crop cannot get narrower than the whole photo.
  for (const name of ["Larger", "Smaller"])
    await expect(button(sheet(page), name)).toBeDisabled();
  await expect(button(sheet(page), "Turn")).toHaveAccessibleDescription(
    /too narrow/,
  );
});

/** A JPEG as a phone writes it: held upright, so turned by its EXIF, with a place and a comment. */
function fromPhone(jpeg: Buffer) {
  const exif = Buffer.from(
    "4578696600004d4d002a00000008" + // “Exif”, big-endian, first list at 8
      "0002" +
      "01120003000000010006" +
      "0000" + // turned: the top of the scene is at the right of the file
      "010f0002000000080000002600000000" + // the maker's name, at 38
      Buffer.from("SECRET1\0").toString("hex"),
    "hex",
  );
  const part = (mark: number, body: Buffer) => {
    const head = Buffer.from([0xff, mark, 0, 0]);
    head.writeUInt16BE(body.length + 2, 2);
    return Buffer.concat([head, body]);
  };
  return Buffer.concat([
    ...[jpeg.subarray(0, 2), part(0xe1, exif)],
    ...[part(0xfe, Buffer.from("SECRET2")), jpeg.subarray(2)],
  ]);
}

test("large, turned and see-through photos", async ({ page }) => {
  const id = await start(page);
  const save = async (file: Awaited<ReturnType<typeof photo>>) => {
    await openSheet(page);
    await choose(page, file);
    await expect(frame(page)).toBeVisible();
    const shown = await frame(page).screenshot({ type: "jpeg", quality: 100 });
    const sent = page.waitForRequest((request) => request.method() === "PUT");
    await button(sheet(page), "Save photo").click();
    const bytes = (await sent).postDataBuffer()!;
    await said(page, "Photo saved");
    await expect(sheet(page)).toHaveCount(0);
    return { shown: (await corners(page, shown)).colors, bytes };
  };
  const large = await photo(page, [6000, 4000]);
  large.buffer = Buffer.concat([large.buffer], 12_000_000);
  const first = await save(large);
  expect(first.shown).toEqual(FOUR);
  expect(await corners(page, first.bytes)).toEqual({
    ...{ size: [1600, 900], colors: FOUR },
  });

  const turned = await photo(page, [1200, 900]);
  turned.buffer = fromPhone(turned.buffer);
  expect(turned.buffer.toString("latin1")).toContain("SECRET1");
  const second = await save(turned);
  // A quarter to the right: what was at the left below is at the left above.
  const upright = ["blue", "red", "yellow", "green"];
  expect(second.shown).toEqual(upright);
  expect(await corners(page, second.bytes)).toEqual({
    ...{ size: [896, 504], colors: upright },
  });
  expect(second.bytes.toString("latin1")).not.toMatch(/SECRET|Exif/);

  for (const type of ["png", "webp"] as const) {
    const clear = await save(await photo(page, [1600, 900], type, true));
    const white = ["white", ...FOUR.slice(1)];
    expect(clear.shown).toEqual(white);
    expect((await corners(page, clear.bytes)).colors).toEqual(white);
  }
  expect((await read(page, id)).picture.version).toBeGreaterThan(0);
});

test("a lost reply saves once", async ({ page }) => {
  const id = await start(page);
  await openSheet(page);
  await choose(page, await photo(page));
  const sent = writes(page);
  await page.route(
    "**/picture/photo",
    async (route) => {
      await route.fetch();
      await route.abort("failed");
    },
    { times: 1 },
  );
  await button(sheet(page), "Save photo").click();
  await expect(sheet(page).getByRole("alert")).toContainText(
    "may be saved already",
  );
  const { picture } = await read(page, id);
  // Somebody replaces it before the cook presses again.
  await elsewhere(page, id, "cake");
  await button(sheet(page), "Save photo").click();
  await said(page, "Photo saved");
  const [first, second] = sent;
  const key = (request: Request) => request.headers()["x-operation-key"];
  expect(sent).toHaveLength(2);
  expect(key(second)).toBe(key(first));
  expect(second.postDataBuffer()!.equals(first.postDataBuffer()!)).toBe(true);
  // One photo, and the page shows what is there now.
  const now = await read(page, id);
  expect(picture.kind).toBe("photo");
  expect(now.picture.kind).toBe("drawing");
  await expect(
    band(page).locator("svg [data-word=cherry]").first(),
  ).toBeAttached();
  await expect(band(page).locator("img")).toHaveCount(0);
});

test("two people change one picture", async ({ page }) => {
  const id = await start(page);
  await openSheet(page);
  await choose(page, await photo(page));
  await elsewhere(page, id, "cake");
  // Also from the end of a long sheet, what happened is in view.
  await page.setViewportSize({ width: 390, height: 500 });
  await sheet(page).evaluate((node) => (node.scrollTop = node.scrollHeight));
  await button(sheet(page), "Save photo").click();
  const notice = sheet(page).getByText(/^The picture changed meanwhile/);
  await expect(notice).toBeInViewport();
  await expect(
    sheet(page).locator("svg [data-word=cherry]").first(),
  ).toBeAttached();
  await expect(frame(page)).toBeVisible();
  expect((await read(page, id)).picture.kind).toBe("drawing");
  await button(sheet(page), "Save photo").click();
  await said(page, "Photo saved");
  expect((await read(page, id)).picture.kind).toBe("photo");
});

test("Back closes the sheet once", async ({ page }) => {
  await start(page);
  await openLibrary(page);
  await page.getByRole("link", { name: "Soup", exact: true }).click();
  await recipeLoaded(page);
  const there = page.url();
  await openSheet(page);
  await page.goBack();
  await expect(sheet(page)).toHaveCount(0);
  expect(page.url()).toBe(there);
  await openSheet(page);
  await page.mouse.click(5, 400);
  await expect(sheet(page)).toHaveCount(0);
  // With something unsaved it asks, and Back again answers “no”.
  await openSheet(page);
  await choose(page, await photo(page));
  await expect(frame(page)).toBeVisible();
  await page.goBack();
  const asks = page.getByRole("dialog", { name: "Close without saving?" });
  await expect(asks).toBeVisible();
  await page.goBack();
  await expect(asks).toHaveCount(0);
  await expect(frame(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await button(asks, "Close without saving").click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(button(page, "More actions")).toBeFocused();
  // A reload closes the sheet as well.
  await openSheet(page);
  await page.reload();
  await recipeLoaded(page);
  // No extra press: the next one leaves the recipe.
  await page.goBack();
  await expect(button(page, "New recipe")).toBeVisible();
});

test("a photo that is known late", async ({ page }) => {
  await page.setViewportSize(SCREENS.phone);
  const id = await start(page);
  const saved = await page.request.put(`/api/recipes/${id}/picture/photo`, {
    data: (await photo(page)).buffer,
    headers: {
      Authorization: "Bearer " + (await tabToken(page)),
      ...{ "Content-Type": "image/jpeg", "X-Picture-Version": "0" },
      "X-Operation-Key": randomUUID(),
    },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  const held = await holdBack(page, "**/api/recipe-summaries/" + id + "?*");
  await page.reload();
  // The page opens without it after two seconds.
  await expect(button(page, "More actions")).toBeEnabled();
  const before = await places(page);
  held.release();
  const image = band(page).locator("img");
  await expect(image).toBeVisible();
  expect(await places(page)).toEqual(before);
  const box = (await image.boundingBox())!;
  expect(box.width / box.height).toBeCloseTo(16 / 9, 1);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  const title = (await band(page).getByRole("heading").boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(title.y);
});

test("looking changes nothing, also while cooking", async ({ page }) => {
  await register(page, { chef: true });
  await cook(page, [soup()]);
  await openLibrary(page);
  await page.getByRole("link", { name: "Soup", exact: true }).click();
  await recipeLoaded(page);
  const id = page.url().split("/").pop()!.split("?")[0];
  const running = () => call<object>(page, "GET", "/cook-sessions");
  const [cooks, recipe] = [
    await running(),
    await call(page, "GET", "/recipes/" + id),
  ];
  const sent = writes(page);
  await openSheet(page);
  await choose(page, await photo(page));
  for (const name of [
    "Larger",
    "Turn",
    "Back",
    "Go back without saving",
    "Pick a drawing",
    "Lime",
  ])
    await button(page, name).click();
  // No name of the inside of the app, in any part of the sheet.
  await expect(sheet(page)).not.toContainText(
    /[0-9a-f]{8}|\b\w+_\w+\b|revision|digest|undefined|null/i,
  );
  // A reload keeps the drawing, and only this person's.
  await page.reload();
  await recipeLoaded(page);
  await fromMenu(page, "Change picture");
  await expect(sheet(page).getByText(/your drawing from before/)).toBeVisible();
  await expect(button(sheet(page), "Lime")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(sent.map((each) => each.url())).toEqual([]);
  await button(sheet(page), "Save drawing").click();
  await said(page, "Drawing saved");
  expect(await running()).toEqual({ ...cooks, read_at: expect.any(String) });
  expect((await call(page, "GET", "/recipes/" + id)).revision_id).toBe(
    recipe.revision_id,
  );
  await openSheet(page);
  await button(sheet(page), "Pick a drawing").click();
  await button(sheet(page), "Corn").click();
  expect(await storedText(page)).toContain("corn");
  await page.reload();
  await recipeLoaded(page);
  await signOut(page);
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(await storedText(page)).not.toContain("corn");
});

for (const [device, viewport] of Object.entries(SCREENS))
  test(`readable, reachable and not sideways · ${device}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const id = await start(page);
    const check = async () => {
      await expectReadable(page);
      await expectTouchable(page);
      await expectNoSideways(page);
      const large = await page.addStyleTag({
        content: "html { font-size: 200%; }",
      });
      await expectNoSideways(page);
      await large.evaluate((node: Element) => node.remove());
      for (const control of await sheet(page)
        .locator("button, select, [role=application]")
        .filter({ visible: true })
        .all())
        await expect(control).toHaveAccessibleName(/\S/);
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(
        0,
      );
    };
    await openSheet(page);
    await check();
    await button(sheet(page), "Pick a drawing").click();
    await check();
    await button(sheet(page), "Corn").click();
    await button(sheet(page), "Back").click();
    // axe cannot measure what lies half under a question, so u02.spec.ts checks the question itself.
    await expectNoSideways(page);
    await button(page, "Go back without saving").click();
    await choose(page, await photo(page));
    await expect(frame(page)).toHaveAccessibleDescription(/arrow keys move it/);
    await elsewhere(page, id, "cake");
    await button(sheet(page), "Save photo").click();
    await expect(sheet(page).getByText(/^The picture changed/)).toBeVisible();
    await check();
    await page.setViewportSize({ width: 768, height: 844 });
    await expectNoSideways(page);
    await page.setViewportSize(SCREENS.phone);
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    await expectNoSideways(page);
    await button(sheet(page), "Save photo").click();
    await said(page, "Photo saved");
    await expect(sheet(page)).toHaveCount(0);
    await expectNoSideways(page);
  });
