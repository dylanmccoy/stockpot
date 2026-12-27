import {
  expect,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import type { Document } from "../src/platform/api";
import { button, call, tabTo } from "./dinners";
import {
  register,
  SCREENS,
  settings,
  signOut,
  storedText,
  tabToken,
  tap,
  test,
} from "./fixtures";
import { correctLine, openTools, saveImport } from "./imports";
import { expectFocusShown } from "./keyboard";
import { fromMenu, recipeLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import {
  CURRY,
  imageOf,
  pageImage,
  READ,
  saveText,
  storedImage,
  textOf,
} from "./page-image";

const TEXT = CURRY.join("\n");
/** What the worked page of E03B2 says with its decisions. */
const CAKE = [
  "Lemon cake",
  "Ingredients",
  "½ cup sugar",
  "[unreadable] cup milk",
  "Steps",
  "Add half of the sugar",
  "Bake 35 minutes",
];

/** Opens the check of an image with this text, in chef mode. */
async function check(page: Page, text = TEXT, chef = true) {
  await register(page, { chef });
  return open(page, text);
}
async function open(page: Page, text = TEXT) {
  const id = await storedImage(page, { text });
  await page.goto("/images/" + id);
  await expect(button(page, "Save recipe")).toBeVisible();
  return id;
}
/** Opens an image that the test server's local AI has read, with nothing typed. */
async function openReading(page: Page, press = click) {
  const id = await storedImage(page, { lines: CAKE, size: READ });
  await page.goto("/images/" + id);
  await press(button(page, "Read it for me"));
  await expect(count(page, "4 things")).toBeVisible();
  return id;
}
const click = (control: Locator) => control.click();
async function decideAll(page: Page) {
  await choice(page, "Keep this reading for part 3").check();
  await choice(page, "Mark as unreadable for part 5").check();
  await choice(page, "Keep this reading for part 9").check();
  await choice(page, "Keep this reading for part 12").check();
  await expect(nothingLeft(page)).toBeVisible();
}
const title = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true, level: 1 });
const count = (page: Page, words: string) => button(page, words + " to check");
const nothingLeft = (page: Page) => page.getByText("Nothing left to check");
const lineOf = (page: Page, text: string) =>
  page.getByRole("button", { name: new RegExp("^Edit (step \\d+ )?" + text) });
const box = (page: Page) => page.getByLabel("The text of the image");
const picture = (page: Page) =>
  page.getByRole("img", { name: "The saved image" });
const original = (page: Page) =>
  page.getByRole("complementary", { name: "Original" });
const part = (page: Page, number: number) =>
  page.getByRole("group", { name: `Part ${number} ·` });
const choice = (page: Page, name: string) =>
  page.getByRole("radio", { name, exact: true });
const at = (page: Page) => new URL(page.url()).pathname;
const section = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });

type Recipe = { id: string; revision_id: string; document: Document };
const recipesOf = async (page: Page) =>
  (await call<{ recipes: Array<{ id: string }> }>(page, "GET", "/recipes"))
    .recipes;
/** Each line, with “?” where nobody was sure. */
const told = ({ title, ingredients, steps }: Document) => {
  const words = (lines: Document["steps"]) =>
    lines.map(({ text, unresolved }) => text + (unresolved ? " ?" : ""));
  return { title, ingredients: words(ingredients), steps: words(steps) };
};
/** Presses Save and reads the recipe that the server made. */
async function saved(page: Page, press = click) {
  await saveImport(page, press);
  return told((await call<Recipe>(page, "GET", at(page))).document);
}
const STEPS = CURRY.slice(7);

test("saved in one press with doubts open", async ({ page }) => {
  await check(page);
  await expect(count(page, "3 things")).toBeVisible();
  expect(await saved(page)).toEqual({
    title: "Weeknight curry",
    ingredients: [
      "2 cups flour ?",
      "1 lb chicken",
      "Salt and pepper, to taste ?",
    ],
    steps: STEPS,
  });
  await expect(page.getByText("Weeknight curry is saved")).toBeVisible();
  await expect(button(page, "Undo")).toHaveCount(0);
});

test("nothing is saved before the press", async ({ page }) => {
  const id = await check(page);
  const before = await imageOf(page, id);
  await button(page, "Keep it: 2 cups flour").click();
  await button(page, /^It is fine/).click();
  await correctLine(page, /^Edit step 1/, "Brown it.");
  await button(page, "Show original").first().click();
  await expect(picture(page)).toBeVisible();
  await button(page, "Reject").click();
  await button(page, "Keep it").click();
  await expect(count(page, "1 thing")).toBeVisible();
  expect(await imageOf(page, id)).toEqual(before);
  expect(await textOf(page, id)).toBe(TEXT);
  expect(await recipesOf(page)).toEqual([]);
  const reading = await openReading(page);
  await choice(page, "Keep this reading for part 3").check();
  await expect(count(page, "3 things")).toBeVisible();
  expect(await textOf(page, reading)).toBe("");
  expect(await recipesOf(page)).toEqual([]);
});

// Also run with PLATFORM_TEST_PROVIDER=off, where the household has no local AI.
test("typed and saved without a model", async ({ page }) => {
  await register(page, { chef: true });
  await page.goto("/images");
  await expect(page.getByText("No images yet")).toBeVisible();
  await page
    .getByLabel(/^Photo, screenshot/)
    .setInputFiles(await pageImage(page));
  await button(page, "Upload image").click();
  await expect(picture(page)).toBeVisible();
  const id = at(page).split("/")[2];
  if (process.env.PLATFORM_TEST_PROVIDER === "off")
    await expect(page.getByText(/local AI/)).toHaveCount(0);
  const typed = TEXT.replace("2 cups", "  ½ cup") + "\n\n";
  await box(page).fill(typed);
  await button(page, "Use this text").click();
  await expect(title(page, "Weeknight curry")).toBeVisible();
  expect(await textOf(page, id)).toBe(typed);
  expect(await recipesOf(page)).toEqual([]);
  expect((await saved(page)).ingredients[0]).toBe("½ cup flour ?");
});

test("one main button and no checkbox", async ({ page }) => {
  await register(page, { chef: true });
  const only = async (name: string) => {
    await expect(page.locator("main :is(button, a).bg-accent")).toHaveText([
      name,
    ]);
    await expect(page.getByRole("checkbox")).toHaveCount(0);
    await expect(page.locator("summary", { hasText: "Tools" })).toHaveCount(0);
  };
  await openReading(page);
  await decideAll(page);
  await only("Use this text");
  const id = await storedImage(page);
  await page.goto("/images/" + id);
  await box(page).fill("Curry");
  await only("Use this text");
  await box(page).fill("");
  await saveText(page, id, TEXT);
  await page.reload();
  await expect(count(page, "3 things")).toBeVisible();
  await only("Save recipe");
  await button(page, "Change the text").click();
  await expect(box(page)).toHaveValue(TEXT);
  await only("Use this text");
  await button(page, "Cancel").click();
  await saveImport(page);
  await page.goto("/images/" + id);
  await expect(
    page.getByRole("link", { name: "Open the recipe" }),
  ).toBeVisible();
  await only("Open the recipe");
  await expect(button(page, /^(Edit|Add |Reject|Remove)/)).toHaveCount(0);
});

test("each thing to check, up to the saved recipe", async ({ page }) => {
  await check(page);
  await button(page, "Remove it: 2 cups flour").click();
  await expect(count(page, "2 things")).toBeVisible();
  await button(page, /^Split them/).click();
  await expect(count(page, "1 thing")).toBeVisible();
  await button(page, /^It is fine/).click();
  await expect(nothingLeft(page)).toBeVisible();
  expect(await saved(page)).toEqual({
    title: "Weeknight curry",
    ingredients: ["1 lb chicken", "Salt, to taste", "Pepper, to taste"],
    steps: STEPS,
  });
});

test("the text changes under the edits", async ({ page }) => {
  const id = await check(page);
  await button(page, "Keep it: 2 cups flour").click();
  await correctLine(page, /^Edit 1 lb chicken/, "1 lb chicken thighs");
  await button(page, "Change the text").click();
  await box(page).fill(TEXT.replace("2 cups", "1 egg\n2 cups"));
  await button(page, "Use this text").click();
  await expect(section(page, "Your edits")).toContainText(
    "1 lb chicken thighs",
  );
  await expect(section(page, "The newer version")).toContainText("1 egg");
  await button(page, "Keep my edits").click();
  expect((await saved(page)).ingredients).toEqual([
    "2 cups flour",
    "1 lb chicken thighs",
    "Salt and pepper, to taste ?",
  ]);
  expect(await textOf(page, id)).toContain("1 egg");

  // A line that the new text words otherwise was never checked.
  await open(page);
  await correctLine(page, /^Edit 1 lb chicken/, "1 lb chicken thighs");
  await button(page, "Change the text").click();
  await box(page).fill(TEXT.replace("2 cups", "3 cups"));
  await button(page, "Use this text").click();
  await button(page, "Keep my edits").click();
  await expect(button(page, "Keep it: 2 cups flour")).toBeVisible();
  expect((await saved(page)).ingredients).toEqual([
    "2 cups flour ?",
    "1 lb chicken thighs",
    "Salt and pepper, to taste ?",
  ]);

  // Unless a step of these edits uses it.
  await open(page);
  await correctLine(page, /^Edit step 1/, "Brown the chicken in the flour.");
  await expect(button(page, "Keep it: 2 cups flour")).toHaveCount(0);
  await button(page, "Change the text").click();
  await box(page).fill(TEXT.replace("2 cups", "3 cups"));
  await button(page, "Use this text").click();
  await button(page, "Keep my edits").click();
  await expect(count(page, "2 things")).toBeVisible();
  expect((await saved(page)).ingredients).toEqual([
    "2 cups flour",
    "1 lb chicken",
    "Salt and pepper, to taste ?",
  ]);

  // Without an edit there is nothing to choose.
  await open(page);
  await button(page, "Change the text").click();
  await box(page).fill(TEXT.replace("2 cups", "1 egg\n2 cups"));
  await button(page, "Use this text").click();
  await expect(lineOf(page, "1 egg")).toBeVisible();
  await expect(button(page, "Keep my edits")).toHaveCount(0);
});

test("nothing is sent before the press", async ({ page }) => {
  await register(page, { chef: true });
  const asked: string[] = [];
  page.on("request", (request) => {
    if (/recognize|availability/.test(request.url())) asked.push(request.url());
  });
  await page.goto("/images");
  await page
    .getByLabel(/^Photo, screenshot/)
    .setInputFiles(await pageImage(page));
  await button(page, "Upload image").click();
  await expect(button(page, "Read it for me")).toHaveAccessibleDescription(
    "This sends the whole image to the local AI on the computer that runs Stockpot, which may keep a copy. Nothing you typed is sent.",
  );
  await box(page).fill(TEXT);
  await button(page, "Use this text").click();
  await expect(count(page, "3 things")).toBeVisible();
  const id = at(page).split("/")[2];
  expect((await imageOf(page, id)).recognition).toBeNull();
  expect(asked).toEqual([]);
  await button(page, "Change the text").click();
  await button(page, "Read it for me").click();
  // The test server's local AI leaves a page of this size waiting.
  await expect(
    page.getByText(/^The local AI is reading the image\./),
  ).toBeVisible();
  await box(page).fill("Mine");
  await button(page, "Stop reading").click();
  await expect(page.getByText("The reading was stopped.")).toBeVisible();
  await expect(box(page)).toHaveValue("Mine");
  expect(await textOf(page, id)).toBe(TEXT);
});

test("a disputed page, part by part, up to the recipe", async ({ page }) => {
  await register(page, { chef: true });
  const id = await openReading(page);
  const use = button(page, "Use this text");
  await expect(use).toHaveAccessibleDescription("Decide 4 more parts first.");
  await expect(section(page, "The saved text")).toContainText(
    "No text is saved yet.",
  );
  // The picture of a part has the full width, and a tenth of the page above and below it.
  const strip = (await part(page, 3).getByRole("img").boundingBox())!;
  expect(strip.width / strip.height).toBeCloseTo(1200 / 368, 1);
  for (const n of [3, 5, 9, 12, 3]) {
    await button(page, /things to check$/).click();
    await expect(part(page, n)).toBeFocused();
    await expect(part(page, n)).toBeInViewport();
  }
  await choice(page, "Correct it for part 3").check();
  await page.getByLabel("Correct text for part 3").fill("½");
  await expect(use).toHaveAccessibleDescription("Decide 3 more parts first.");
  await choice(page, "Mark as unreadable for part 5").check();
  await expect(count(page, "2 things")).toBeVisible();
  await choice(page, "Keep this reading for part 9").check();
  await expect(use).toHaveAccessibleDescription("Decide 1 more part first.");
  await choice(page, "Correct it for part 12").check();
  await page.getByLabel("Correct text for part 12").fill("35 minutes");
  await expect(nothingLeft(page)).toBeVisible();
  await expect(section(page, "The text it makes").locator("p")).toHaveText(
    CAKE.join("\n"),
    { useInnerText: true },
  );
  await use.click();
  await expect(title(page, "Lemon cake")).toBeVisible();
  expect(await textOf(page, id)).toBe(CAKE.join("\n"));
  expect(await recipesOf(page)).toEqual([]);
  const recipe = await saved(page);
  expect(recipe.title).toBe("Lemon cake");
  expect(recipe.steps).toEqual(CAKE.slice(5));
  expect(recipe.ingredients.map((each) => each.replace(/ \?$/, ""))).toEqual([
    "½ cup sugar",
    "[unreadable] cup milk",
  ]);
});

test("the image and its text beside the recipe and over it", async ({
  page,
}) => {
  await page.setViewportSize(SCREENS.desktop);
  await check(page);
  await lineOf(page, "1 lb chicken").click();
  await button(page, "Show original").first().click();
  const beside = original(page);
  const recipe = section(page, "Ingredients");
  expect((await beside.boundingBox())!.x).toBeGreaterThan(
    (await recipe.boundingBox())!.x + 100,
  );
  await expect(beside.getByRole("listitem")).toHaveText([
    "Weeknight curry",
    /^Serves 4\s*Not in the recipe$/,
    "Ingredients",
    "2 cups flour",
    /^The line you tapped\s*1 lb chicken$/,
    "Salt and pepper, to taste",
    "Steps",
    ...STEPS,
  ]);
  const image = beside.getByRole("img", { name: "The saved image" });
  const [above, line] = [
    await image.boundingBox(),
    await beside.getByText("Weeknight curry").boundingBox(),
  ];
  expect(above!.y).toBeLessThan(line!.y);
  await beside.getByRole("button", { name: "Enlarge" }).click();
  await expect
    .poll(async () => (await image.boundingBox())!.width)
    .toBeGreaterThanOrEqual(900);
  await beside.getByRole("button", { name: "Fit" }).click();
  await beside.getByRole("button", { name: "Turn" }).click();
  await expect
    .poll(async () => {
      const { width, height } = (await image.boundingBox())!;
      return height > width;
    })
    .toBe(true);
  await expectNoSideways(page);
  await page.setViewportSize(SCREENS.phone);
  const sheet = page.getByRole("dialog", { name: "Original" });
  await expect(sheet).toContainText("Not in the recipe");
  await expect(
    sheet.getByRole("img", { name: "The saved image" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});

test("the original stays after corrections", async ({ page }) => {
  const id = await check(page);
  const bytes = async () => {
    const reply = await page.request.get(`/api/image-sources/${id}/image`, {
      headers: { Authorization: "Bearer " + (await tabToken(page)) },
    });
    return (await reply.body()).toString("base64");
  };
  const before = await bytes();
  await correctLine(page, /^Edit 1 lb chicken/, "2 lb chicken");
  await button(page, "Show original").first().click();
  await expect(original(page)).toContainText("1 lb chicken");
  await original(page).getByRole("button", { name: "Turn" }).click();
  expect((await saved(page)).ingredients).toContain("2 lb chicken");
  const { version, state } = await imageOf(page, id);
  expect([version, state]).toEqual([2, "approved"]);
  expect(await textOf(page, id)).toBe(TEXT);
  expect(await bytes()).toBe(before);
  const recipe = await call<Recipe>(page, "GET", at(page));
  await call(page, "PUT", at(page), {
    base_revision: recipe.revision_id,
    document: { ...recipe.document, title: "Our curry" },
  });
  await page.reload();
  await expect(title(page, "Our curry")).toBeVisible();
  await recipeLoaded(page);
  await fromMenu(page, "Where it came from");
  await button(page, "View source image").click();
  await expect(picture(page)).toBeVisible();
  await expect.poll(() => at(page)).toBe("/images/" + id);
  await expect(page.getByText("1 lb chicken", { exact: true })).toBeVisible();
});

const LONG_NAME =
  "A curry with a name that is far too long for one line of a small phone";
for (const [name, viewport, size] of [
  ["390 px", SCREENS.phone, 100],
  ["390 px with 200% text", SCREENS.phone, 200],
  ["768 px", { width: 768, height: 1024 }, 100],
  ["1280 px", SCREENS.desktop, 100],
] as const)
  test(`readable, reachable and not sideways · ${name}`, async ({ page }) => {
    test.slow();
    await page.setViewportSize(viewport);
    await register(page, { chef: true });
    const looks = async () => {
      if (size !== 100)
        await page.addStyleTag({ content: `html { font-size: ${size}%; }` });
      await expectNoSideways(page);
      await expectReadable(page);
      await expectTouchable(page);
    };
    const id = await openReading(page);
    await choice(page, "Correct it for part 3").check();
    await looks();
    await page.goto("/images");
    await page
      .getByLabel(/^Photo, screenshot/)
      .setInputFiles(await pageImage(page));
    await expect(button(page, "Upload image")).toBeVisible();
    await looks();
    await page.goto("/images/" + id);
    await expect(count(page, "3 things")).toBeVisible();
    await button(page, "Type the text instead").click();
    await expect(box(page)).toBeVisible();
    await looks();
    await box(page).fill(TEXT.replace("Weeknight curry", LONG_NAME));
    await button(page, "Use this text").click();
    await expect(count(page, "3 things")).toBeVisible();
    await looks();
    await button(page, "Show original").first().click();
    await expect(page.getByText("Not in the recipe")).toBeVisible();
    // Axe cannot tell the background of lines that the panel beside the recipe cuts off.
    if (viewport === SCREENS.desktop)
      await page
        .locator("[data-original]")
        .evaluate((node) => node.scrollTo(0, node.scrollHeight));
    await looks();
    if (viewport === SCREENS.phone) await page.keyboard.press("Escape");
    else await button(page, "Close the original").click();
    await button(page, "Reject").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await looks();
    await button(page, "Keep it").click();
    await saveImport(page);
    await page.goto("/images/" + id);
    await expect(
      page.getByRole("link", { name: "Open the recipe" }),
    ).toBeVisible();
    await looks();
  });

test("nothing moves with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(SCREENS.phone);
  const still = async () =>
    expect(
      await page.evaluate(
        () =>
          document
            .getAnimations()
            .filter((each) => Number(each.effect?.getTiming().duration) > 1)
            .length,
      ),
    ).toBe(0);
  await check(page);
  await button(page, "Show original").first().click();
  await expect(page.getByRole("dialog", { name: "Original" })).toBeVisible();
  await button(page, "Turn").click();
  await still();
  await page.keyboard.press("Escape");
  await button(page, "Reject").click();
  await expect(
    page.getByRole("dialog", { name: "Reject this image?" }),
  ).toBeVisible();
  await still();
});

test("offline", async ({ page, context }) => {
  const id = await check(page);
  await correctLine(page, /^Edit step 1/, "Brown it.");
  await context.setOffline(true);
  await button(page, "Save recipe").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(lineOf(page, "Brown it.")).toBeVisible();
  await context.setOffline(false);
  expect((await saved(page)).steps[0]).toBe("Brown it.");
  const other = await storedImage(page);
  await page.goto("/images/" + other);
  await box(page).fill("Mine");
  await context.setOffline(true);
  await button(page, "Use this text").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(box(page)).toHaveValue("Mine");
  await context.setOffline(false);
  await button(page, "Use this text").click();
  await expect(title(page, "Mine")).toBeVisible();
  expect(id).not.toBe(other);
});

test("no ID in chef mode", async ({ page }) => {
  await register(page, { chef: true });
  const plain = async (...ids: string[]) => {
    const words = await page.locator("main").innerText();
    const names = await page
      .locator("main [aria-label]")
      .evaluateAll((all) => all.map((each) => each.ariaLabel));
    const all = words + names.join();
    for (const id of ids) expect(all).not.toContain(id.slice(0, 8));
    expect(all).not.toMatch(
      /[0-9a-f]{16}|digest|draft|temp:|[a-z]_[a-z]|doubt|span|evidence|transcript|version \d|queue/i,
    );
  };
  const id = await openReading(page);
  const { digest, transcript_id, recognition } = await imageOf(page, id);
  const ids = [id, digest, transcript_id, recognition!.job_id];
  await plain(...ids);
  await button(page, "Type the text instead").click();
  await expect(box(page)).toBeVisible();
  await plain(...ids);
  const second = await open(page);
  await button(page, "Show original").first().click();
  await plain(second);
  await saveImport(page);
  await page.goto("/images/" + second);
  await expect(
    page.getByRole("link", { name: "Open the recipe" }),
  ).toBeVisible();
  await plain(second);
});

/** The same person in another browser. */
async function secondDevice(browser: Browser, page: Page) {
  const other = await (await browser.newContext()).newPage();
  const token = await tabToken(page);
  await other.goto("/platform.html");
  await other.evaluate(
    (value) => sessionStorage.setItem("platform-token", value!),
    token,
  );
  return other;
}
/** Archives a recipe and removes it for good, which keeps its image. */
async function removeForGood(page: Page, recipe: string) {
  const { revision_id: base_revision } = await call(page, "GET", recipe);
  await call(page, "POST", recipe + "/archive", { base_revision });
  const { preview_digest } = await call<{ preview_digest: string }>(
    page,
    "POST",
    recipe + "/purge/preview",
    { base_revision },
  );
  await call(page, "POST", recipe + "/purge", {
    base_revision,
    preview_digest,
  });
}

test("two devices", async ({ page, browser }) => {
  test.slow();
  await check(page);
  const other = await secondDevice(browser, page);
  const link = page.getByRole("link", { name: "Open the recipe" });
  const mine = section(page, "Your edits that were not saved");
  const begin = async () => {
    const id = await open(page);
    await correctLine(page, /^Edit 1 lb chicken/, "Mine");
    await other.goto("/images/" + id);
    return id;
  };
  // Another text.
  const id = await begin();
  await saveText(other, id, TEXT.replace("Weeknight", "Red"));
  await button(page, "Save recipe").click();
  await expect(section(page, "The newer version")).toContainText("Red curry");
  await expect(section(page, "Your edits")).toContainText("Mine");
  expect(await recipesOf(page)).toEqual([]);
  await button(page, "Keep my edits").click();
  const { title: name, ingredients } = await saved(page);
  expect([name, ingredients[1]]).toEqual(["Red curry", "Mine"]);

  await begin();
  await saveImport(other);
  await button(page, "Save recipe").click();
  await expect(page.getByText(/^This was saved before\. Change/)).toBeVisible();
  await expect(mine).toContainText("Mine");
  await expect(link).toBeVisible();

  const gone = await begin();
  await saveImport(other);
  await removeForGood(other, at(other));
  await button(page, "Save recipe").click();
  await expect(
    page.getByText(/^This was saved before, and its recipe was removed/),
  ).toBeVisible();
  await expect(mine).toContainText("Mine");
  await expect(link).toHaveCount(0);
  await button(page, "Remove the image").click();
  await button(page, "Delete it").click();
  await expect(page.getByText("The image was deleted.")).toBeVisible();
  const reply = await page.request.get("/api/image-sources/" + gone, {
    headers: { Authorization: "Bearer " + (await tabToken(page)) },
  });
  expect(reply.status()).toBe(404);

  await begin();
  await button(other, "Reject").click();
  await button(other, "Delete it").click();
  await expect(
    other.getByText("The image was deleted. No recipe was saved."),
  ).toBeVisible();
  await button(page, "Save recipe").click();
  await expect(
    page.getByText(
      "This image was removed on another device. Your edits are still here, so copy what you need.",
    ),
  ).toBeVisible();
  await expect(lineOf(page, "Mine")).toBeVisible();
  expect(await recipesOf(page)).toHaveLength(2);
  await other.context().close();
});

test("two texts to choose from", async ({ page }) => {
  const id = await check(page);
  await button(page, "Change the text").click();
  await box(page).fill("Mine");
  await saveText(page, id, "Theirs");
  await button(page, "Use this text").click();
  await expect(section(page, "The saved text")).toHaveText("Theirs");
  await expect(box(page)).toHaveValue("Mine");
  await page.reload();
  await expect(section(page, "The saved text")).toHaveText("Theirs");
  await expect(box(page)).toHaveValue("Mine");
  await button(page, "Keep my text").click();
  await button(page, "Use this text").click();
  await expect(title(page, "Mine")).toBeVisible();
  expect(await textOf(page, id)).toBe("Mine");
  await button(page, "Change the text").click();
  await box(page).fill("Mine again");
  await saveText(page, id, "Theirs again");
  await button(page, "Use this text").click();
  await button(page, "Use the saved text").click();
  await expect(box(page)).toHaveValue("Theirs again");
  expect(await textOf(page, id)).toBe("Theirs again");
});

/** Lets the next request arrive and drops its reply. */
const loseReply = (page: Page, path: RegExp, method = "POST") =>
  page.route(
    path,
    async (route) => {
      if (route.request().method() !== method) return route.fallback();
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );

test("a lost reply", async ({ page }) => {
  await register(page, { chef: true });
  const id = await storedImage(page);
  await page.goto("/images/" + id);
  await box(page).fill(TEXT);
  await loseReply(page, /\/transcript$/, "PATCH");
  await button(page, "Use this text").click();
  await expect(
    page.getByText(/^It is not known whether your text arrived/),
  ).toBeVisible();
  await button(page, "Use this text").click();
  await expect(count(page, "3 things")).toBeVisible();
  // Saved once.
  expect((await imageOf(page, id)).version).toBe(2);

  await loseReply(page, /\/approve$/);
  await button(page, "Save recipe").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await saveImport(page);
  expect(await recipesOf(page)).toHaveLength(1);

  // The same after a reload, and with an edit since.
  await open(page);
  await loseReply(page, /\/approve$/);
  await button(page, "Save recipe").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await correctLine(page, /^Edit 1 lb chicken/, "Mine");
  await button(page, "Save recipe").click();
  await expect(
    page.getByText(/^The recipe was saved without your last edits/),
  ).toBeVisible();
  await expect(section(page, "Your edits that were not saved")).toContainText(
    "Mine",
  );
  await expect(
    page.getByRole("link", { name: "Open the recipe" }),
  ).toBeVisible();
  expect(await recipesOf(page)).toHaveLength(2);
  await open(page);
  await loseReply(page, /\/approve$/);
  await button(page, "Save recipe").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.reload();
  await expect(page.getByText(/^This was saved before\. Change/)).toBeVisible();
  await expect(section(page, "Your edits that were not saved")).toHaveCount(0);
  expect(await recipesOf(page)).toHaveLength(3);

  const last = await open(page);
  await loseReply(page, new RegExp(last + "$"), "DELETE");
  await button(page, "Reject").click();
  await button(page, "Delete it").click();
  await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
  await button(page, "Delete it").click();
  await expect(
    page.getByText(/^The image was (already )?deleted/),
  ).toBeVisible();
  await expect.poll(() => at(page)).toBe("/images");
});

test("a reload keeps everything", async ({ page }) => {
  await register(page, { chef: true });
  const id = await openReading(page);
  await choice(page, "Correct it for part 3").check();
  await page.getByLabel("Correct text for part 3").fill("½");
  await page.reload();
  await expect(page.getByLabel("Correct text for part 3")).toHaveValue("½");
  await expect(count(page, "3 things")).toBeVisible();
  await button(page, "Type the text instead").click();
  await box(page).fill(TEXT);
  await page.reload();
  await expect(box(page)).toHaveValue(TEXT);
  await button(page, "Use this text").click();
  await button(page, "Keep it: 2 cups flour").click();
  await button(page, /^It is fine/).click();
  await correctLine(page, /^Edit step 1/, "Brown it.");
  await lineOf(page, "1 lb chicken").click();
  const line = page.getByLabel("Ingredient", { exact: true });
  await line.fill("2 lb chick");
  await page.reload();
  await expect(line).toHaveValue("2 lb chick");
  await expect(lineOf(page, "Brown it.")).toBeVisible();
  await expect(count(page, "1 thing")).toBeVisible();
  // A reading that nobody used is still there, with its decision.
  await button(page, "Look at it").click();
  await expect(page.getByLabel("Correct text for part 3")).toHaveValue("½");
  expect(await textOf(page, id)).toBe(TEXT);
});

test("the next person sees nothing of it", async ({ page }) => {
  const id = await check(page);
  await correctLine(page, /^Edit 2 cups flour/, "Private flour");
  await button(page, "Change the text").click();
  await box(page).fill("Private text");
  expect(await storedText(page)).toContain("Private text");
  await settings(page).click();
  await signOut(page);
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(await storedText(page)).not.toContain("Private");
  await expect(picture(page)).toHaveCount(0);
  await register(page, { chef: true });
  await page.goto("/images/" + id);
  await expect(title(page, "Page not found")).toBeVisible();
  await expect(page.getByText(/curry|flour|chicken|Private/)).toHaveCount(0);
});

test("the tools in dev mode", async ({ page }) => {
  await register(page);
  const id = await openReading(page);
  await openTools(page);
  const tools = section(page, "Local reading");
  await expect(tools.getByText(/^Destination: http:\/\/127/)).toBeVisible();
  await button(page, "Test connection to the local queue").click();
  await expect(tools.getByRole("status")).not.toHaveCount(0);
  await expect(tools).toContainText("Not sent: your text");
  await expect(tools).toContainText(/Retries left/i);
  await page.getByText("Where each part stands").click();
  await expect(page.locator("[data-mark]")).toHaveCount(12);
  await expect(page.getByText(/^Part 3 · amount · line 3/)).toBeVisible();
  await decideAll(page);
  await button(page, "Use this text").click();
  await expect(title(page, "Lemon cake")).toBeVisible();
  await saveImport(page);
  await page.goto("/images/" + id);
  await openTools(page);
  await page.getByText("Where each part stands").click();
  await expect(page.getByText(/^Used as text version 2\./)).toBeVisible();
  await expect(
    page.getByText(/^Part 5 .* Decision: Mark as unreadable$/),
  ).toBeVisible();
  await page.getByRole("link", { name: "Convert to engineering" }).click();
  await expect(
    page.getByRole("heading", { name: "Convert Lemon cake" }),
  ).toBeVisible();
});

test("by keyboard", async ({ page }) => {
  test.slow();
  await register(page, { chef: true });
  const enter = async (control: Locator) => {
    await tabTo(page, control);
    await expectFocusShown(control);
    await page.keyboard.press("Enter");
  };
  await page.goto("/images");
  const photo = page.getByLabel(/^Photo, screenshot/);
  const chooser = page.waitForEvent("filechooser");
  await enter(photo);
  await (await chooser).setFiles(await pageImage(page, CAKE, READ));
  await enter(button(page, "Upload image"));
  await enter(button(page, "Read it for me"));
  await expect(title(page, "Recipe from an image")).toBeFocused();
  await enter(count(page, "4 things"));
  await expect(part(page, 3)).toBeFocused();
  await expectFocusShown(part(page, 3));
  await tabTo(page, choice(page, "Keep this reading for part 3"));
  await page.keyboard.press("ArrowDown");
  await expect(choice(page, "Correct it for part 3")).toBeChecked();
  await tabTo(page, page.getByLabel("Correct text for part 3"));
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("½");
  for (const n of [5, 9, 12]) {
    const first = part(page, n).getByRole("radio").first();
    await tabTo(page, first);
    await page.keyboard.press("Space");
    await expect(first).toBeChecked();
  }
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await tabTo(page, page.getByLabel("Correct text for part 5"));
  await page.keyboard.type("1");
  await enter(button(page, "Use this text"));
  await expect(title(page, "Lemon cake")).toBeFocused();
  await enter(button(page, "Change the text"));
  await tabTo(page, box(page));
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText(TEXT);
  await enter(button(page, "Use this text"));
  await expect(title(page, "Weeknight curry")).toBeFocused();
  await enter(button(page, "Keep it: 2 cups flour"));
  await expect(
    page.getByRole("group", { name: /^Two ingredients on one line/ }),
  ).toBeFocused();
  await enter(button(page, "Show original").last());
  await enter(original(page).getByRole("button", { name: "Enlarge" }));
  const view = original(page).getByRole("region", { name: "The saved image" });
  await tabTo(page, view);
  await expectFocusShown(view);
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(() => view.evaluate((node) => node.scrollLeft))
    .toBeGreaterThan(0);
  await enter(button(page, "Close the original"));
  await expect(button(page, "Show original").last()).toBeFocused();
  await enter(button(page, "Reject"));
  await expect(
    page.getByRole("dialog", { name: "Reject this image?" }),
  ).toBeVisible();
  await enter(button(page, "Keep it"));
  await expect(button(page, "Reject")).toBeFocused();
  await enter(button(page, "Save recipe"));
  await page.waitForURL(/\/recipes\/.+/);
  await open(page);
  await enter(button(page, "Reject"));
  await enter(button(page, "Delete it"));
  await expect(
    page.getByText("The image was deleted. No recipe was saved."),
  ).toBeVisible();
});

test.describe("by touch at 390 px", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("by touch at 390 px", async ({ page }) => {
    await register(page, { chef: true });
    await page.goto("/images");
    await page
      .getByLabel(/^Photo, screenshot/)
      .setInputFiles(await pageImage(page, CAKE, READ));
    await button(page, "Upload image").tap();
    await button(page, "Read it for me").tap();
    await count(page, "4 things").tap();
    // The words stay large enough to read, so the picture scrolls instead of shrinking.
    const strip = await part(page, 12).getByRole("img").boundingBox();
    expect(strip!.width).toBeGreaterThanOrEqual(570);
    const pick = (name: string) =>
      page.locator("label", { has: choice(page, name) }).tap();
    await pick("Correct it for part 3");
    await page.getByLabel("Correct text for part 3").fill("½");
    await pick("Mark as unreadable for part 5");
    await pick("Keep this reading for part 9");
    await pick("Keep this reading for part 12");
    await expect(nothingLeft(page)).toBeVisible();
    await button(page, "Use this text").tap();
    await expect(title(page, "Lemon cake")).toBeVisible();
    await button(page, "Change the text").tap();
    await box(page).fill(TEXT);
    await button(page, "Use this text").tap();
    await button(page, "Remove it: 2 cups flour").tap();
    await button(page, /^Split them/).tap();
    await button(page, "Show original").first().tap();
    const sheet = page.getByRole("dialog", { name: "Original" });
    await sheet.getByRole("button", { name: "Enlarge" }).tap();
    await sheet.getByRole("button", { name: "Close" }).tap();
    expect((await saved(page, tap)).ingredients).toEqual([
      "1 lb chicken",
      "Salt, to taste",
      "Pepper, to taste",
    ]);
    await open(page);
    await button(page, "Reject").tap();
    await button(page, "Delete it").tap();
    await expect(
      page.getByText("The image was deleted. No recipe was saved."),
    ).toBeVisible();
  });
});
