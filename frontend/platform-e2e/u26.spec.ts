import { expect, type Locator, type Page } from "@playwright/test";
import type { Document } from "../src/platform/api";
import { button, call, tabTo } from "./dinners";
import {
  openLibrary,
  openMore,
  register,
  SCREENS,
  signOut,
  storedText,
  tap,
  test,
} from "./fixtures";
import { correctLine, imported, recipePage, saveImport } from "./imports";
import { expectFocusShown } from "./keyboard";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import { storedImage } from "./page-image";

const STEPS = [
  "Fry the onion in the butter for 10 minutes.",
  "Add the cream and simmer for 5 minutes.",
];
const SOUP = recipePage({
  title: "Onion soup",
  ingredients: [
    "1 medium onion (, chopped)",
    "2 tablespoons butter",
    "½ cup cream",
  ],
  steps: STEPS,
  extra:
    "<p>Serves 4</p><p>Total time: 35 minutes</p><p>I used 3 cups cream and it was too much.</p>",
});
const answer = (cream = "1/2 cup cream", steps = STEPS) =>
  [
    "Sure! Here it is:",
    "Recipe: Onion soup",
    "Servings: 4",
    "Total time: 35 minutes",
    "Ingredients",
    "- 1 medium onion, chopped",
    "- **2 tbsp** butter",
    `- ${cream}`,
    "Steps",
    ...steps.map((text, at) => `${at + 1}. ${text}`),
    "End of recipe",
    "Enjoy!",
  ].join("\n");
const GOOD = {
  title: "Onion soup",
  servings: 4,
  total_minutes: 35,
  ingredients: ["1 medium onion, chopped", "2 tbsp butter", "1/2 cup cream"],
  steps: STEPS,
};

const HELP = "Let ChatGPT or Claude read it";
const PHOTO = "Let ChatGPT or Claude read the photo";
const TEXT = "Let ChatGPT or Claude read a photo, link or text";
const summary = (page: Page, words: string) =>
  page.locator("summary").filter({ hasText: words });
const answerBox = (page: Page) => page.getByLabel("The answer of the chat");
const click = (control: Locator) => control.click();

/** Copies as a browser does, and says what it was asked to copy and whether that was during a press. */
async function watchCopy(page: Page, refuse = false) {
  await page.addInitScript((no) => {
    const copies: unknown[] = [];
    Object.assign(window, { copies });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText(text: string) {
          copies.push([text, navigator.userActivation.isActive]);
          return no ? Promise.reject(new Error("no")) : Promise.resolve();
        },
      },
    });
  }, refuse);
  return () =>
    page.evaluate(
      () => (window as unknown as { copies: Array<[string, boolean]> }).copies,
    );
}
async function check(page: Page, html = SOUP, press = click) {
  await register(page, { chef: true });
  return open(page, html, press);
}
async function open(page: Page, html = SOUP, press = click) {
  const item = await imported(page, html, {
    origin: "https://example.com/soup",
  });
  await page.goto("/imports/" + item.id);
  await press(button(page, "Show original").first());
  await press(summary(page, HELP));
  return item;
}
/** Pastes an answer and has its recipe shown. */
async function use(page: Page, text: string, press = click) {
  await answerBox(page).fill(text);
  await press(button(page, "Use this answer"));
}
async function saved(page: Page, press = click) {
  await saveImport(page, press);
  const { document } = await call<{ document: Document }>(
    page,
    "GET",
    new URL(page.url()).pathname,
  );
  const { title, servings, total_minutes, ingredients, steps } = document;
  const texts = (lines: Document["steps"]) => lines.map(({ text }) => text);
  return {
    title,
    servings,
    total_minutes,
    ingredients: texts(ingredients),
    steps: texts(steps),
  };
}
const recipes = async (page: Page) =>
  (await call<{ recipes: object[] }>(page, "GET", "/recipes")).recipes;
const inUse = (page: Page) =>
  page.getByRole("region", { name: "From the answer of a chat" });

test("one press copies the request", async ({ page }) => {
  const copies = await watchCopy(page);
  const { id } = await check(page);
  await button(page, "Copy the request").click();
  await expect(page.getByText(/^Copied\./)).toBeVisible();
  const { text } = await call<{ text: string }>(
    page,
    "GET",
    `/imports/${id}/chat-request`,
  );
  expect(await copies()).toEqual([[text, true]]);
  for (const words of ["2 tablespoons butter", "I used 3 cups cream"])
    expect(text).toContain(words);
});

test("a browser that refuses to copy", async ({ page }) => {
  await watchCopy(page, true);
  await check(page);
  await button(page, "Copy the request").click();
  await expect(page.getByRole("alert")).toContainText("copy them by hand");
  const words = page.getByRole("textbox", { name: "The request" });
  await expect(words).toBeFocused();
  expect(
    await words.evaluate((box: HTMLTextAreaElement) =>
      box.value.slice(box.selectionStart, box.selectionEnd),
    ),
  ).toBe(await words.inputValue());
});

test("nothing goes to another address", async ({ page }) => {
  await watchCopy(page);
  const others: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (/^http/.test(url.protocol) && url.hostname !== "127.0.0.1")
      others.push(request.url());
  });
  await check(page);
  await button(page, "Copy the request").click();
  await use(page, answer() + '\n<img src="https://bad.example/x">');
  await expect(inUse(page)).toBeVisible();
  expect(await saved(page)).toEqual(GOOD);
  expect(others).toEqual([]);
});

test("what is in the request stands beside the button", async ({ page }) => {
  await check(page);
  const help = page.locator("details").filter({ has: summary(page, HELP) });
  await expect(help).toContainText("Stockpot sends nothing itself");
  await expect(help).toContainText("holds the words of this page");
  await expect(help).toContainText("the chat you paste it into gets them");
  await summary(page, "Read the request").click();
  await expect(page.getByRole("region", { name: "The request" })).toContainText(
    "I used 3 cups cream",
  );
});

test("an answer that is no recipe stays in its box", async ({ page }) => {
  await check(page);
  await use(page, "I cannot open links.");
  await expect(page.getByRole("alert")).toContainText("has no recipe");
  await expect(answerBox(page)).toHaveValue("I cannot open links.");
  await expect(inUse(page)).toHaveCount(0);
  await answerBox(page).fill("x".repeat(100_001));
  await button(page, "Use this answer").click();
  await expect(page.getByRole("alert")).toContainText("100,000 characters");
});

test("Save waits for the lines that the original lacks", async ({ page }) => {
  await check(page);
  await use(
    page,
    answer("3 cups cream", [...STEPS, "Blend the soup until smooth."]),
  );
  await expect(inUse(page)).toBeVisible();
  await button(page, "Save recipe").click();
  await expect(page.getByRole("alert")).toContainText(
    "2 lines need an answer first",
  );
  const cream = page.getByRole("group", {
    name: /^No line of the original.*nearest/,
  });
  await expect(cream).toBeFocused();
  expect(await recipes(page)).toEqual([]);
  await button(page, "Use this: ½ cup cream").click();
  await button(page, "Remove it: Blend the soup until smooth.").click();
  expect(await saved(page)).toEqual({
    ...GOOD,
    ingredients: [...GOOD.ingredients.slice(0, 2), "½ cup cream"],
  });
});

test("edits stay until the cook agrees, and come back", async ({ page }) => {
  await check(page);
  await correctLine(page, /^Edit step 1/, "Fry the onion slowly.");
  await use(page, answer());
  const question = page.getByRole("dialog", { name: "Replace your edits?" });
  await question.getByRole("button", { name: "Keep it" }).click();
  await expect(button(page, /Fry the onion slowly/)).toBeVisible();
  await expect(inUse(page)).toHaveCount(0);
  await button(page, "Use this answer").click();
  await question.getByRole("button", { name: "Replace them" }).click();
  await expect(inUse(page)).toBeVisible();
  await button(page, "Undo").click();
  await expect(button(page, /Fry the onion slowly/)).toBeVisible();
  await expect(inUse(page)).toHaveCount(0);
});

test("a reload keeps the answer and the way back", async ({ page }) => {
  const { id } = await check(page);
  await correctLine(page, /^Edit step 1/, "Fry the onion slowly.");
  await use(page, answer("3 cups cream"));
  await button(page, "Replace them").click();
  await button(page, "Keep it: 3 cups cream").click();
  await correctLine(page, /^Edit step 2/, "Add the cream.");
  const before = await call(page, "GET", "/imports/" + id);
  await page.reload();
  await expect(button(page, /^Edit 3 cups cream/)).toBeVisible();
  await expect(button(page, /^Edit step 2.*Add the cream\./)).toBeVisible();
  await expect(page.getByText("No line of the original")).toHaveCount(0);
  await button(page, "Show original").first().click();
  await expect(answerBox(page)).toHaveValue(answer("3 cups cream"));
  await button(page, "Go back to the recipe before the answer").click();
  await button(page, "Go back").last().click();
  await expect(button(page, /Fry the onion slowly/)).toBeVisible();
  await expect(inUse(page)).toHaveCount(0);
  expect(await call(page, "GET", "/imports/" + id)).toEqual(before);
});

test("the next person sees nothing of it", async ({ page }) => {
  await check(page);
  await correctLine(page, /^Edit step 1/, "Fry the onion slowly.");
  await use(page, answer("3 cups cream"));
  await button(page, "Replace them").click();
  await expect(inUse(page)).toBeVisible();
  expect(await storedText(page)).toContain("3 cups cream");
  await button(page, "Close the original").click();
  await signOut(page);
  await expect(page.getByLabel("Username")).toBeVisible();
  const stored = await storedText(page);
  for (const words of ["3 cups cream", "slowly", "Sure!"])
    expect(stored).not.toContain(words);
});

test("a photo read by a chat, up to the recipe", async ({ page }) => {
  const copies = await watchCopy(page);
  await register(page, { chef: true });
  const id = await storedImage(page);
  await page.goto("/images/" + id);
  await summary(page, PHOTO).click();
  await expect(
    page.getByText(/^Stockpot does not send the photo/),
  ).toBeVisible();
  await button(page, "Copy the request").click();
  await expect(page.getByText(/^Copied\./)).toBeVisible();
  expect((await copies())[0][0]).toContain("photo, link or text");
  await use(page, answer());
  const text = page.getByLabel("The text of the image");
  await expect(text).toHaveValue(/^Recipe: Onion soup\nServings: 4\n/);
  await expect(text).not.toHaveValue(/Sure|Enjoy|\*/);
  await button(page, "Use this text").click();
  await expect(page.getByText(/^A chat wrote this/)).toBeVisible();
  expect(await saved(page)).toEqual(GOOD);
});

test("a pasted answer without a page", async ({ page }) => {
  await register(page, { chef: true });
  await openMore(page);
  await button(page, "Paste or upload a recipe").click();
  const text = page.getByLabel("Text of the recipe");
  await text.fill("My own words");
  await summary(page, TEXT).click();
  await use(page, answer());
  await button(page, "Replace it").click();
  await expect(text).toHaveValue(/^Recipe: Onion soup\n/);
  await button(page, "Undo").click();
  await expect(text).toHaveValue("My own words");
  await button(page, "Use this answer").click();
  await button(page, "Replace it").click();
  await button(page, "Import").click();
  await expect(page.getByText(/^A chat wrote this/)).toBeVisible();
  expect(await saved(page)).toEqual(GOOD);
});

test.describe("by touch", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("by touch at 390 px", async ({ page }) => {
    const copies = await watchCopy(page);
    await check(page, SOUP, tap);
    await tap(button(page, "Copy the request"));
    await expect(page.getByText(/^Copied\./)).toBeVisible();
    expect((await copies())[0][1]).toBe(true);
    await use(page, answer("3 cups cream", STEPS.slice(0, 1)), tap);
    await expect(page.getByRole("dialog", { name: "Original" })).toHaveCount(0);
    await expect(inUse(page)).toBeVisible();
    await tap(button(page, "Save recipe"));
    await expect(page.getByRole("alert")).toContainText("1 line needs");
    await tap(button(page, "Use this: ½ cup cream"));
    await tap(button(page, "Add it: " + STEPS[1]));
    expect(await saved(page, tap)).toMatchObject({ servings: 4, steps: STEPS });
  });
});

test("by keyboard", async ({ page }) => {
  await watchCopy(page);
  await register(page, { chef: true });
  const item = await imported(page, SOUP);
  await page.goto("/imports/" + item.id);
  const enter = async (control: Locator) => {
    await tabTo(page, control);
    await expectFocusShown(control);
    await page.keyboard.press("Enter");
  };
  await enter(button(page, "Show original").first());
  await enter(summary(page, HELP));
  await expect(button(page, "Copy the request")).toBeEnabled();
  await enter(button(page, "Copy the request"));
  await expect(page.getByText(/^Copied\./)).toBeVisible();
  await tabTo(page, answerBox(page));
  await page.keyboard.insertText(answer("3 cups cream"));
  await enter(button(page, "Use this answer"));
  await expect(inUse(page)).toBeVisible();
  await enter(button(page, "Go back to the recipe before the answer"));
  await expect(inUse(page)).toHaveCount(0);
  await enter(button(page, "Use this answer"));
  await enter(button(page, "Keep it: 3 cups cream"));
  await enter(button(page, "Save recipe"));
  await page.waitForURL(/\/recipes\/(?!new)[^/]+$/);
});

for (const [name, viewport, percent] of [
  ["390 px", SCREENS.phone, 100],
  ["390 px with 200% text", SCREENS.phone, 200],
  ["768 px", { width: 768, height: 1024 }, 100],
  ["1280 px", SCREENS.desktop, 100],
] as const)
  test(`every size, light and dark, without motion · ${name}`, async ({
    page,
  }) => {
    test.slow();
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const shot = (what: string) =>
      percent === 100 && viewport.width !== 768
        ? page.screenshot({
            path: `shots/u26/after-${what}-${viewport.width}.png`,
          })
        : null;
    const looks = async (what: string) => {
      await shot(what);
      await expectNoSideways(page);
      await expectTouchable(page);
      // Light and dark.
      await expectReadable(page);
      if (viewport.width === 390) {
        await page.emulateMedia({
          colorScheme: "dark",
          reducedMotion: "reduce",
        });
        await shot(what + "-dark");
      }
      await page.emulateMedia({
        colorScheme: "light",
        reducedMotion: "reduce",
      });
      expect(
        await page.evaluate(
          () =>
            document
              .getAnimations()
              .filter(({ playState }) => playState === "running").length,
        ),
      ).toBe(0);
    };
    const large = () =>
      percent === 200
        ? page.addStyleTag({ content: "html { font-size: 200%; }" })
        : null;
    await register(page, { chef: true });
    const photo = await storedImage(page);
    await open(page);
    await large();
    await expect(button(page, "Copy the request")).toBeEnabled();
    await looks("original");
    await use(
      page,
      answer("3 cups cream\n- 5 cups salt", []).replace(
        "Servings: 4",
        "Servings: 6",
      ),
    );
    await expect(inUse(page)).toBeVisible();
    await button(page, "Save recipe").click();
    await expect(page.getByRole("alert").first()).toBeVisible();
    // Its message lies over the page.
    await button(page, "Close message").click();
    await looks("answer");
    await page.goto("/images/" + photo);
    await large();
    await summary(page, PHOTO).click();
    await expect(button(page, "Copy the request")).toBeEnabled();
    await button(page, "Copy the request").scrollIntoViewIfNeeded();
    await looks("photo");
    await page.goto("/platform.html");
    await openLibrary(page);
    await large();
    await openMore(page);
    await button(page, "Paste or upload a recipe").click();
    await summary(page, TEXT).click();
    await expect(button(page, "Copy the request")).toBeEnabled();
    await looks("paste");
  });
