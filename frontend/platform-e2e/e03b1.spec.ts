import { readFileSync } from "node:fs";
import { expect, type Locator, type Page } from "@playwright/test";
import { openLibrary, openMore, test } from "./fixtures";
import { openTools, saveImport } from "./imports";
import { fromMenu, recipeLoaded } from "./loaded";
import { expectNoSideways } from "./looks";

const file = (name: string) => "platform-e2e/images/" + name;
const recipe =
  "Pancakes\nServes 4\nIngredients\n½ cup sugar\n2 eggs\nSteps\nMix";
const picker = (page: Page) => page.getByLabel(/^Photo, screenshot/);
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const picture = (page: Page, name: string) => page.getByRole("img", { name });
const box = (page: Page) => page.getByLabel("The text of the image");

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
  await openMore(page);
  await button(page, "Recipe from an image").click();
  await expect(page.getByText("No images yet")).toBeVisible();
}

test("photo to recipe", async ({ signedInPage: page }) => {
  const requests = watch(page);
  await open(page);
  const writes = () => requests.filter((item) => item.method !== "GET");

  // The preview is upright, private to this tab, and can be cancelled.
  const preview = picture(page, "Preview of the chosen image");
  await picker(page).setInputFiles(file("rotated-photo.jpg"));
  expect(await drawn(preview)).toEqual([1200, 1600]);
  await button(page, "Cancel").click();
  await expect(preview).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("No images yet")).toBeVisible();
  expect(writes()).toEqual([]);

  await picker(page).setInputFiles(file("rotated-photo.jpg"));
  await page.getByLabel("Who it is from (optional)").fill("Nan’s ½ card");
  await button(page, "Upload image").click();
  expect(await drawn(picture(page, "The saved image"))).toEqual([1200, 1600]);
  await expect(page.getByText("From Nan’s ½ card")).toBeVisible();
  const sent = writes()[0];
  expect(
    decodeURIComponent(JSON.stringify(sent.headers) + sent.url),
  ).not.toContain("rotated-photo");
  await box(page).fill(recipe);
  await button(page, "Use this text").click();
  await expect(button(page, "Edit ½ cup sugar")).toBeVisible();

  // The list leads to what the server holds.
  await openLibrary(page);
  await openMore(page);
  await button(page, "Recipe from an image").click();
  const card = page.getByRole("listitem").filter({ hasText: "Nan’s ½ card" });
  await expect(card).toContainText("Not saved as a recipe yet");
  await card.getByRole("link").click();
  await button(page, "Change the text").click();
  await expect(box(page)).toHaveValue(recipe);
  await button(page, "Cancel").click();
  await saveImport(page);
  await expect(page.getByRole("heading", { name: "Pancakes" })).toBeVisible();
  await recipeLoaded(page);
  await fromMenu(page, "Where it came from");
  await expect(page.getByText("Attribution · Nan’s ½ card")).toBeVisible();
  await expect(page.getByRole("article")).toContainText("½ cup sugar");
  await button(page, "View source image").click();
  await expect(picture(page, "The saved image")).toBeVisible();
  await openTools(page);
  await page.getByRole("link", { name: "Convert to engineering" }).click();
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
  await page.getByRole("link", { name: "Enter recipe by hand" }).click();
  await expect(page.getByRole("heading", { name: "New recipe" })).toBeVisible();
});

for (const [name, size] of [
  ["screenshot.png", [900, 700]],
  ["scanned-page.png", [1240, 900]],
] as const)
  test(`${name} stays legible beside its text`, async ({
    signedInPage: page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await open(page);
    await picker(page).setInputFiles(file(name));
    await button(page, "Upload image").click();
    const image = picture(page, "The saved image");
    expect(await drawn(image)).toEqual(size);
    const [left, right] = [
      await image.boundingBox(),
      await box(page).boundingBox(),
    ];
    expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x);
    expect(Math.abs(left!.y - right!.y)).toBeLessThan(200);
    await button(page, "Enlarge").click();
    await expect
      .poll(async () => (await image.boundingBox())!.width)
      .toBeGreaterThanOrEqual(size[0]);
    // The enlarged picture scrolls in its own box, and the text keeps its half of the page.
    expect((await box(page).boundingBox())!.width).toBe(right!.width);
    await expectNoSideways(page);
  });
