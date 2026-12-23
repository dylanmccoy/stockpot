import { readFileSync } from "node:fs";
import { expect, type Locator, type Page } from "@playwright/test";
import { apiUrl } from "./api-url";
import { register, test } from "./fixtures";

const file = (name: string) => "platform-e2e/images/" + name;
const recipe =
  "Pancakes\nServes 4\nIngredients\n½ cup sugar\n2 eggs\nSteps\nMix";
const picker = (page: Page) => page.getByLabel(/^Photo, screenshot/);
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const picture = (page: Page, name: string) => page.getByRole("img", { name });
const fits = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );

/** Every request the page makes, so one that leaves the app cannot hide. */
function watch(page: Page) {
  const seen: Array<{
    method: string;
    url: URL;
    headers: Record<string, string>;
  }> = [];
  page.on("request", (request) => {
    if (!/^(blob|data):/.test(request.url()))
      seen.push({
        method: request.method(),
        url: new URL(request.url()),
        headers: request.headers(),
      });
  });
  return seen;
}

/** The size the browser draws at, after it has applied any orientation. */
async function drawn(image: Locator) {
  await expect(image).toBeVisible();
  return image.evaluate(async (element: HTMLImageElement) => {
    await element.decode();
    return [element.naturalWidth, element.naturalHeight];
  });
}

async function open(page: Page) {
  await button(page, "Recipe from an image").click();
  await expect(page.getByText("No saved images.")).toBeVisible();
}

async function upload(page: Page, name: string) {
  await picker(page).setInputFiles(file(name));
  await button(page, "Upload image").click();
  await expect(picture(page, "Stored source image")).toBeVisible();
}

test("photo to recipe", async ({ signedInPage: page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const requests = watch(page);
  await open(page);
  const writes = () => requests.filter((item) => item.method !== "GET");

  // The preview is upright, private to this tab, and can be cancelled.
  await picker(page).setInputFiles(file("rotated-photo.jpg"));
  expect(await drawn(picture(page, "Preview of the chosen image"))).toEqual([
    1200, 1600,
  ]);
  expect(writes()).toEqual([]);
  await page.screenshot({
    path: testInfo.outputPath("preview.png"),
    fullPage: true,
  });
  await button(page, "Cancel preview").click();
  await expect(picture(page, "Preview of the chosen image")).toHaveCount(0);
  await page.reload();
  await button(page, "Recipe from an image").click();
  await expect(page.getByText("No saved images.")).toBeVisible();
  expect(writes()).toEqual([]);

  await picker(page).setInputFiles(file("rotated-photo.jpg"));
  await page.getByLabel("Attribution (optional)").fill("Nan’s ½ card");
  await button(page, "Upload image").click();
  expect(await drawn(picture(page, "Stored source image"))).toEqual([
    1200, 1600,
  ]);
  await expect(page.getByText("Attribution · Nan’s ½ card")).toBeVisible();
  const sent = writes()[0];
  expect(
    decodeURIComponent(JSON.stringify(sent.headers) + sent.url),
  ).not.toContain("rotated-photo");

  await page.getByLabel("Transcription").fill(recipe);
  await expect(
    page.getByText("Save your text before approving."),
  ).toBeVisible();
  await expect(button(page, "Approve and save recipe")).toBeDisabled();
  await button(page, "Save text").click();
  const preview = page.getByRole("region", { name: "Recipe preview" });
  await expect(preview).toContainText("½ cup sugar");
  await expect(preview.getByRole("list", { name: "Unused lines" })).toHaveText(
    "Serves 4",
  );
  await page.screenshot({
    path: testInfo.outputPath("review-desktop.png"),
    fullPage: true,
  });

  // Reload shows what the server holds.
  await page.reload();
  await button(page, "Recipe from an image").click();
  await page
    .getByRole("button", { name: /Nan’s ½ card .* open draft/ })
    .click();
  await expect(page.getByLabel("Transcription")).toHaveValue(recipe);
  await expect(
    page.getByText("Saved version 2", { exact: true }),
  ).toBeVisible();
  await button(page, "Approve and save recipe").click();
  await expect(page.getByText("Approved text · version 2")).toBeVisible();
  await page.reload();
  await button(page, "Recipe from an image").click();
  await page.getByRole("button", { name: /approved/ }).click();
  await expect(page.getByText("Approved text · version 2")).toBeVisible();

  await button(page, "Open recipe").click();
  await expect(page.getByRole("heading", { name: "Pancakes" })).toBeVisible();
  await expect(page.getByText("Attribution · Nan’s ½ card")).toBeVisible();
  await expect(page.getByRole("article")).toContainText("½ cup sugar");
  await button(page, "View source image").click();
  await expect(picture(page, "Stored source image")).toBeVisible();
  await button(page, "Convert to engineering").click();
  await button(page, "Start conversion draft").click();
  const facts = page.getByLabel("Image provenance");
  await expect(facts).toContainText("Nan’s ½ card");
  await expect(facts).toContainText("Transcript version2");

  // Nothing left the app, and no recognition or provider route was called.
  const app = new URL(page.url()).origin;
  expect([...new Set(requests.map((item) => item.url.origin))]).toEqual([app]);
  expect(
    writes().map(
      (item) =>
        item.method + " " + item.url.pathname.replace(/[0-9a-f-]{36}/, "{id}"),
    ),
  ).toEqual([
    "POST /api/image-sources",
    "PATCH /api/image-sources/{id}/transcript",
    "POST /api/image-sources/{id}/approve",
    "POST /api/recipes/{id}/engineering-conversions",
  ]);
});

test("a PDF and a wide image lead to manual entry", async ({
  signedInPage: page,
}) => {
  await open(page);
  const requests = watch(page);
  const header = readFileSync(file("screenshot.png"));
  header.writeUInt32BE(5001, 16);
  header.writeUInt32BE(4000, 20);
  for (const [chosen, reason] of [
    [file("page.pdf"), "PDF files are not supported"],
    [
      { name: "wide.png", mimeType: "image/png", buffer: header },
      "20 megapixels",
    ],
  ] as const) {
    await picker(page).setInputFiles(chosen as string);
    await expect(page.getByRole("alert")).toContainText(reason);
    await expect(page.getByRole("img")).toHaveCount(0);
  }
  expect(requests).toEqual([]);
  await button(page, "Enter recipe by hand").click();
  await expect(page.getByRole("heading", { name: "New recipe" })).toBeVisible();
});

for (const [name, size] of [
  ["screenshot.png", [900, 700]],
  ["scanned-page.png", [1240, 900]],
] as const) {
  test(`${name} stays legible beside its transcription`, async ({
    signedInPage: page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await open(page);
    await upload(page, name);
    await page.getByLabel("Transcription").fill(recipe);
    const image = picture(page, "Stored source image");
    expect(await drawn(image)).toEqual(size);
    const [left, right] = [
      await image.boundingBox(),
      await page.getByLabel("Transcription").boundingBox(),
    ];
    expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x);
    expect(Math.abs(left!.y - right!.y)).toBeLessThan(200);
    await page.screenshot({
      path: testInfo.outputPath("beside.png"),
      fullPage: true,
    });
    await button(page, "Enlarge image").click();
    expect((await image.boundingBox())!.width).toBe(size[0]);
    // The enlarged picture scrolls in its own box; the text keeps its half of the page.
    expect((await page.getByLabel("Transcription").boundingBox())!.width).toBe(
      right!.width,
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(1280);
    await page.screenshot({
      path: testInfo.outputPath("enlarged.png"),
      fullPage: true,
    });
  });
}

test("two devices", async ({ signedInPage: page, browser }, testInfo) => {
  await open(page);
  await upload(page, "screenshot.png");
  await page.getByLabel("Transcription").fill("Pancakes");
  await button(page, "Save text").click();
  await expect(page.getByText("Text saved.")).toBeVisible();

  const context = await browser.newContext();
  const other = await context.newPage();
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  await other.addInitScript(
    (value) => sessionStorage.setItem("platform-token", value!),
    token,
  );
  await other.goto(page.url());
  await button(other, "Recipe from an image").click();
  await other.getByRole("button", { name: /open draft/ }).click();
  await expect(
    other.getByText("Saved version 2", { exact: true }),
  ).toBeVisible();
  await expect(other.getByLabel("Transcription")).toHaveValue("Pancakes");

  await page.getByLabel("Transcription").fill("Pancakes from A");
  await button(page, "Save text").click();
  await expect(page.getByText("Text saved.")).toBeVisible();
  await other.getByLabel("Transcription").fill("Pancakes from B");
  await button(other, "Save text").click();
  const conflict = other.getByRole("group", { name: "Text changed elsewhere" });
  await expect(conflict).toContainText("Pancakes from A");
  await expect(other.getByLabel("Transcription")).toHaveValue(
    "Pancakes from B",
  );
  await other.screenshot({
    path: testInfo.outputPath("conflict.png"),
    fullPage: true,
  });
  await other.reload();
  await button(other, "Recipe from an image").click();
  await other.getByRole("button", { name: /open draft/ }).click();
  await expect(conflict).toContainText("Pancakes from A");
  await expect(other.getByLabel("Transcription")).toHaveValue(
    "Pancakes from B",
  );
  await button(other, "Keep my text").click();

  // A rejects the draft B is editing.
  page.once("dialog", (dialog) => void dialog.accept());
  await button(page, "Reject image").click();
  await expect(page.getByText("No saved images.")).toBeVisible();
  await button(other, "Save text").click();
  await expect(other.getByRole("alert")).toContainText(
    "removed on another device",
  );
  await expect(other.getByLabel("Transcription")).toHaveValue(
    "Pancakes from B",
  );
  const left = await page.request.get(apiUrl + "/api/image-sources", {
    headers: { Authorization: "Bearer " + token },
  });
  expect(await left.json()).toEqual({ image_sources: [] });
  await context.close();
});

/** Reach a control with Tab alone and confirm the focus ring can be seen. */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeEnabled();
  for (let i = 0; i < 100; i++) {
    if (await target.evaluate((element) => element === document.activeElement))
      break;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
  expect(
    await target.evaluate(
      (element) =>
        element.matches(":focus-visible") &&
        getComputedStyle(element).outlineStyle !== "none",
    ),
  ).toBe(true);
}

for (const input of ["keyboard", "touch"] as const) {
  test.describe(input, () => {
    test.use({
      viewport: { width: 390, height: 844 },
      hasTouch: input === "touch",
    });

    test(
      input === "touch" ? "by touch at 390 px" : "by keyboard",
      async ({ page }, testInfo) => {
        await register(page);
        const press = async (target: Locator) => {
          if (input === "touch") return target.tap();
          await tabTo(page, target);
          await page.keyboard.press("Enter");
        };
        await press(button(page, "Recipe from an image"));
        await expect(page.getByText("No saved images.")).toBeVisible(); // The form is disabled until the list loads.
        const chooser = page.waitForEvent("filechooser");
        if (input === "touch") await picker(page).tap();
        else {
          await tabTo(page, picker(page));
          await page.keyboard.press("Enter");
        }
        await (await chooser).setFiles(file("rotated-photo.jpg"));
        expect(
          await drawn(picture(page, "Preview of the chosen image")),
        ).toEqual([1200, 1600]);
        await press(button(page, "Upload image"));

        const view = page.getByRole("region", { name: "Stored source image" });
        await expect(view).toBeVisible();
        expect(await fits(page)).toBe(true);
        await page.screenshot({
          path: testInfo.outputPath("phone.png"),
          fullPage: true,
        });
        await press(button(page, "Enlarge image"));
        expect(
          (await picture(page, "Stored source image").boundingBox())!.width,
        ).toBe(1200);
        await expect(
          page.getByText("Saved version 1", { exact: true }),
        ).toBeVisible();
        if (input === "keyboard") {
          await tabTo(page, view);
          await page.keyboard.press("ArrowRight");
        } else await view.evaluate((element) => element.scrollBy(200, 200));
        await expect
          .poll(() => view.evaluate((element) => element.scrollLeft))
          .toBeGreaterThan(0);
        expect(await fits(page)).toBe(true);
        await page.screenshot({
          path: testInfo.outputPath("phone-enlarged.png"),
          fullPage: true,
        });

        const text = page.getByLabel("Transcription");
        if (input === "touch") await text.tap();
        else await tabTo(page, text);
        await page.keyboard.insertText(recipe);
        await press(button(page, "Save text"));
        await expect(
          page.getByRole("region", { name: "Recipe preview" }),
        ).toContainText("½ cup sugar");
        expect(await fits(page)).toBe(true);
        await page.screenshot({
          path: testInfo.outputPath("phone-ready.png"),
          fullPage: true,
        });
        await press(button(page, "Approve and save recipe"));
        await expect(page.getByText("Approved text · version 2")).toBeVisible();
        await press(button(page, "Open recipe"));
        await expect(page.getByText("Revision 1")).toBeVisible();
      },
    );
  });
}

test("signing out clears the transcript and the image", async ({
  signedInPage: page,
}) => {
  await open(page);
  await upload(page, "screenshot.png");
  await page.getByLabel("Transcription").fill("Private soup");
  await expect
    .poll(() => page.evaluate(() => JSON.stringify(sessionStorage)))
    .toContain("Private soup");
  await button(page, "Sign out").click();
  await expect(page.getByLabel("Username")).toBeVisible();
  await expect(page.getByRole("img")).toHaveCount(0);
  expect(
    await page.evaluate(() => JSON.stringify([sessionStorage, localStorage])),
  ).toBe("[{},{}]");
});
