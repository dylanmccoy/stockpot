import { expect, type Locator, type Page } from "@playwright/test";
import { recipeLoaded } from "./loaded";
import { apiUrl } from "./api-url";
import { register, test, openLibrary, openMore } from "./fixtures";

const accepted = [
  "Lemon cake",
  "Ingredients",
  "½ cup sugar",
  "[unreadable] cup milk",
  "Steps",
  "Add half of the sugar",
  "Bake 35 minutes",
].join("\n");
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const choice = (page: Page, name: string) => page.getByRole("radio", { name });
const part = (page: Page, number: number) =>
  page.getByRole("group", { name: `Part ${number} ·` });
const shot = (name: string) => `shots/e03b2-${name}.png`;
const fits = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );

async function upload(page: Page, name: string) {
  await openMore(page);
  await button(page, "Recipe from an image").click();
  await page
    .getByLabel(/^Photo, screenshot/)
    .setInputFiles("platform-e2e/images/" + name);
  await button(page, "Upload image").click();
  await expect(
    page.getByRole("img", { name: "Stored source image" }),
  ).toBeVisible();
}

/** Opens the only saved image again after a reload. */
async function reopen(page: Page, state = "open draft") {
  await page.reload();
  await openLibrary(page);
  await openMore(page);
  await button(page, "Recipe from an image").click();
  await page.getByRole("button", { name: new RegExp(state) }).click();
}

async function request(page: Page, path: string) {
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const response = await page.request.get(apiUrl + "/api" + path, {
    headers: { Authorization: "Bearer " + token },
  });
  return response.json();
}

// Also run with PLATFORM_TEST_PROVIDER=off, where the household has no local queue.
test("typing works without recognition", async ({ signedInPage: page }) => {
  await upload(page, "disputed-page.png");
  if (process.env.PLATFORM_TEST_PROVIDER === "off") {
    await expect(button(page, "Read this page")).toBeDisabled();
    await expect(
      page.getByText("Request unavailable: Local AI is not configured"),
    ).toBeVisible();
    await page.screenshot({ path: shot("no-provider"), fullPage: true });
  }
  await page.getByLabel("Transcription").fill(accepted);
  await button(page, "Save text").click();
  await button(page, "Approve and save recipe").click();
  await expect(page.getByText("Approved text · version 2")).toBeVisible();
});

test.describe("with the local queue", () => {
  test.skip(process.env.PLATFORM_TEST_PROVIDER === "off", "Needs the queue");

  test("correct a disputed page and approve", async ({
    signedInPage: page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await upload(page, "disputed-page.png");
    const panel = page.getByRole("region", { name: "Local reading" });
    await expect(panel.getByText(/^Destination: http:\/\/127/)).toBeVisible();
    await page.screenshot({ path: shot("before-request"), fullPage: true });
    await button(page, "Read this page").click();
    await expect(page.getByText(/^The page was read/)).toBeVisible();
    await expect(page.getByLabel("Transcription")).toHaveValue("");
    await expect(
      page.getByText("Accept unavailable: Decide parts 3, 5, 9, 12 first."),
    ).toBeVisible();
    await page.screenshot({ path: shot("reading-desktop"), fullPage: true });

    // Even a box at the top edge of the page has room for its number.
    const spare = await page.locator(".stored-picture").evaluate((node) => {
      const number = node.querySelector(".picture-mark b")!;
      return (
        parseFloat(getComputedStyle(node).marginTop) -
        number.getBoundingClientRect().height
      );
    });
    expect(spare).toBeGreaterThanOrEqual(0);

    // The picture shows the full width and a tenth of the page above and below the box.
    const strip = await part(page, 3).getByRole("img").boundingBox();
    expect(strip!.width / strip!.height).toBeCloseTo(1200 / 368, 1);
    await part(page, 3).screenshot({ path: shot("part-3") });

    await choice(page, "Correct it for part 3").check();
    await page.getByLabel("Correct text for part 3").fill("½");
    await choice(page, "Mark as unreadable for part 5").check();
    await choice(page, "Keep this reading for part 9").check();
    await choice(page, "Correct it for part 12").check();
    await page.getByLabel("Correct text for part 12").fill("35 minutes");
    // Unsent decisions outlive a reload.
    await reopen(page);
    await expect(page.getByLabel("Correct text for part 12")).toHaveValue(
      "35 minutes",
    );
    const next = page.getByLabel("Text that would replace it", { exact: true });
    await expect.poll(() => next.textContent()).toBe(accepted);
    await page.screenshot({ path: shot("decided-desktop"), fullPage: true });
    await button(page, "Accept this reading").click();
    await expect(page.getByText("Accepted as text version 2.")).toBeVisible();
    await expect(page.getByLabel("Transcription")).toHaveValue(accepted);
    expect((await request(page, "/recipes")).recipes ?? []).toEqual([]);

    await reopen(page);
    await expect(page.getByText("Accepted as text version 2.")).toBeVisible();
    await button(page, "Approve and save recipe").click();
    await expect(page.getByText("Approved text · version 2")).toBeVisible();
    await expect(page.getByText(/Nothing is saved/)).toHaveCount(0);
    await page.screenshot({ path: shot("approved"), fullPage: true });
    await button(page, "Open recipe").click();
    await expect(
      page.getByRole("button", { name: "[unreadable] cup milk" }),
    ).toBeVisible();
    await recipeLoaded(page);
    await expect(
      page.getByRole("region", { name: "Image source" }),
    ).toContainText("No attribution recorded.");

    // A conversion starts from what was decided, and keeps where it came from.
    await button(page, "Convert to engineering").click();
    await button(page, "Start conversion draft").click();
    const source = page.getByRole("region", { name: "Source" });
    await expect(source).toContainText("½ cup sugar");
    await expect(source).toContainText("[unreadable] cup milk");
    await expect(source).toContainText("Bake 35 minutes");
    await expect(page.getByLabel("Image provenance")).toBeVisible();
  });

  test("typing during the wait, then cancelling", async ({
    signedInPage: page,
  }) => {
    await upload(page, "scanned-page.png");
    await button(page, "Read this page").click();
    await expect(page.getByText("Waiting in the local queue.")).toBeVisible();
    await expect(
      page.getByText("Request unavailable: A request is already running."),
    ).toBeVisible();
    await page.getByLabel("Transcription").fill("Soup\nIngredients\nSalt");
    await page.screenshot({ path: shot("waiting"), fullPage: true });
    await button(page, "Cancel the local request").click();
    await expect(page.getByText(/^Request cancelled/)).toBeVisible();
    await expect(page.getByLabel("Transcription")).toHaveValue(
      "Soup\nIngredients\nSalt",
    );
    await button(page, "Save text").click();
    await expect(
      page.getByText("Saved version 2", { exact: true }),
    ).toBeVisible();
  });

  test("by keyboard", async ({ signedInPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await upload(page, "disputed-page.png");
    const reach = async (target: Locator) => {
      for (let i = 0; i < 80; i++) {
        if (await target.evaluate((node) => node === document.activeElement)) {
          const style = await target.evaluate((node) => {
            const { outlineStyle, outlineWidth } = getComputedStyle(node);
            return outlineStyle + outlineWidth;
          });
          expect(style).toBe("solid3px");
          return;
        }
        await page.keyboard.press("Tab");
      }
      throw new Error("Not reached by Tab");
    };
    await page.getByLabel("Transcription").focus();
    await reach(button(page, "Read this page"));
    await page.keyboard.press("Enter");
    await expect(page.getByText(/^The page was read/)).toBeVisible();
    await page.getByLabel("Transcription").focus();
    await reach(choice(page, "Keep this reading for part 3"));
    await page.keyboard.press("ArrowDown");
    await expect(choice(page, "Correct it for part 3")).toBeChecked();
    await reach(page.getByLabel("Correct text for part 3"));
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("½");
    await part(page, 3).screenshot({ path: shot("keyboard-focus") });
    await reach(choice(page, "Correct it for part 5"));
    await page.keyboard.press("ArrowDown");
    await expect(choice(page, "Mark as unreadable for part 5")).toBeChecked();
    for (const number of [9, 12]) {
      await reach(choice(page, `Keep this reading for part ${number}`));
      await page.keyboard.press("Space");
    }
    await reach(button(page, "Accept this reading"));
    await page.keyboard.press("Enter");
    await expect(page.getByText("Accepted as text version 2.")).toBeVisible();
    await expect(page.getByLabel("Transcription")).toHaveValue(
      accepted.replace("35", "25"),
    );
  });

  test.describe("on a phone", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
    test("by touch at 390 px", async ({ page }) => {
      await register(page);
      await upload(page, "disputed-page.png");
      await button(page, "Read this page").tap();
      await expect(page.getByText(/^The page was read/)).toBeVisible();
      expect(await fits(page)).toBe(true);
      // The words stay large enough to read, so the picture scrolls instead of shrinking.
      const strip = await part(page, 12).getByRole("img").boundingBox();
      expect(strip!.width).toBeGreaterThanOrEqual(570);
      await part(page, 12).screenshot({ path: shot("part-12-390") });
      const label = page.locator("label", {
        has: choice(page, "Mark as unreadable for part 5"),
      });
      expect((await label.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await page.screenshot({ path: shot("reading-390"), fullPage: true });
      await label.tap();
      await choice(page, "Correct it for part 3").tap();
      await page.getByLabel("Correct text for part 3").tap();
      await page.getByLabel("Correct text for part 3").fill("½");
      await choice(page, "Keep this reading for part 9").tap();
      await choice(page, "Keep this reading for part 12").tap();
      expect(await fits(page)).toBe(true);
      await page.screenshot({ path: shot("decided-390"), fullPage: true });
      await button(page, "Accept this reading").tap();
      await expect(page.getByText("Accepted as text version 2.")).toBeVisible();
      expect(await fits(page)).toBe(true);
    });
  });
});
