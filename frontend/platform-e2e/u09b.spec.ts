import { expect, type Locator, type Page } from "@playwright/test";
import { call, press, seed, tabTo, type Seeded } from "./dinners";
import { register, SCREENS, storedText, tap, test } from "./fixtures";
import { imported, recipePage, saveImport } from "./imports";
import { recipeLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

type Act = (control: Locator) => Promise<void>;
type Draft = {
  id: string;
  version: number;
  state: string;
  document: {
    engineering: { actions: Array<{ id: string; prerequisites: string[] }> };
  };
};
const click: Act = (control) => control.click();
// The answer comes through the queue and the poll of the page.
const SOON = { timeout: 30_000 };
const STEPS = [
  "Melt 60 g butter in a wide pan.",
  "Stir in the rest of the butter.",
  "Rest the sauce for 5 minutes.",
];
const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
const region = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });
/** One recipe step of the check, with all that stands beside it. */
const step = (page: Page, n: number) =>
  region(page, "Step by step")
    .locator("> ol > li")
    .nth(n - 1);
const change = (n: number) => `Change what step ${n} happens after`;
const remove = (from: number, n: number) =>
  `Remove step ${from} from what step ${n} happens after`;

/** Saves an import. With “Suggested” in its title the server makes a diagram of it. */
async function saved(page: Page, title: string) {
  const made = await imported(
    page,
    recipePage({ title, ingredients: ["100 g butter"], steps: STEPS }),
  );
  await page.goto("/imports/" + made.id);
  await saveImport(page);
  await recipeLoaded(page);
  return new URL(page.url()).pathname;
}
/** Opens the check of a diagram that the server just made. */
async function check(page: Page, title: string, act = click) {
  const recipe = await saved(page, "Suggested " + title);
  // The list has it once the model answered, and the recipe shows it when it opens.
  const ready = async () => {
    const list = recipe + "/engineering-conversions";
    const { engineering_conversions: all } = await call<{
      engineering_conversions: Array<{ answer_ready: boolean }>;
    }>(page, "GET", list);
    return all.some((each) => each.answer_ready);
  };
  await expect.poll(ready, SOON).toBe(true);
  await page.reload();
  await recipeLoaded(page);
  await act(button(page, "Check it"));
  await expect(page).toHaveURL(/\/diagram\/[^/]+$/);
  await expect(button(page, "Accept")).toBeVisible();
  const path = new URL(page.url()).pathname;
  return { recipe, path, draft: path.split("/").at(-1)! };
}
const review = (page: Page, draft: string) =>
  call<Draft>(page, "GET", "/engineering-conversions/" + draft);
/** Another device changes the last step so that it waits for nothing. */
async function elsewhere(page: Page, draft: string) {
  const { version, document } = await review(page, draft);
  document.engineering.actions.at(-1)!.prerequisites = [];
  await call(page, "PATCH", "/engineering-conversions/" + draft, {
    version,
    document,
  });
}
/** Every write that the page sends from now on. */
function writes(page: Page) {
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/") && request.method() !== "GET")
      sent.push(
        request.method() + " " + request.url().replace(/^.*\/api\//, ""),
      );
  });
  return sent;
}
const large = (page: Page) =>
  page.addStyleTag({ content: "html { font-size: 200%; }" });

test("accept in one press", async ({ page }) => {
  await register(page, { chef: true });
  const { recipe } = await check(page, "butter sauce");
  await expect(page.getByText(/things? to look at/)).toHaveCount(0);
  await button(page, "Accept").click();
  await expect(page.getByText("The diagram is saved")).toBeVisible();
  await expect(page).toHaveURL(recipe);
  await expect(page.getByRole("tab", { name: "Diagram" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    page.getByRole("article", { name: "Melt", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("A diagram is ready to check")).toHaveCount(0);
  // Back does not lead to the check again.
  await page.goBack();
  await expect(page).toHaveURL(/\/recipes$/);
});

test("no checkbox and no ID in chef mode", async ({ page }) => {
  await register(page, { chef: true });
  const { draft } = await check(page, "Branch sauce");
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(button(page, "Open the full review")).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText(draft);
  await expect(page.locator("main")).not.toContainText(
    /[0-9a-f]{8}-|prerequisite|allocation|\ba[0-2]\b/i,
  );
});

test("each step beside what the diagram does", async ({ page }) => {
  await register(page, { chef: true });
  await check(page, "Shared sauce");
  await expect(step(page, 1)).toContainText(STEPS[0]);
  await expect(step(page, 1)).toContainText("60 g of 100 g butter");
  await expect(step(page, 2)).toContainText("the rest of 100 g butter");
  await expect(step(page, 3)).toContainText("Base from step 1");
  await expect(step(page, 3)).toContainText("5 min waiting");
  const places = async () => {
    const [text, done] = await Promise.all(
      [
        step(page, 1).getByText(STEPS[0]),
        step(page, 1).getByRole("list", { name: /does in step 1/ }),
      ].map((each) => each.boundingBox()),
    );
    return { text: text!, done: done! };
  };
  await page.setViewportSize(SCREENS.desktop);
  await expect(async () => {
    const { text, done } = await places();
    expect(done.x).toBeGreaterThan(text.x + text.width);
    expect(Math.abs(done.y - text.y)).toBeLessThan(20);
  }).toPass();
  await page.setViewportSize(SCREENS.phone);
  await expect(async () => {
    const { text, done } = await places();
    expect(done.y).toBeGreaterThanOrEqual(text.y + text.height);
    expect(done.y - text.y - text.height).toBeLessThan(60);
  }).toPass();
});

test("tapping a doubt", async ({ page }) => {
  await register(page, { chef: true });
  await check(page, "Shared sauce");
  const sent = writes(page);
  const things = region(page, "1 thing to look at");
  await things.getByRole("button").click();
  await expect(step(page, 2)).toBeFocused();
  await expect(step(page, 2)).toContainText("Look here");
  await expect(step(page, 2)).toBeInViewport();
  await button(page, "Accept").click();
  const asked = region(page, "Before you can accept this");
  await expect(asked).toContainText("nothing says how much");
  await expect(asked.getByRole("heading").first()).toBeFocused();
  expect(sent).toEqual([]);
  // The way out that the words give.
  await button(page, change(3)).click();
  await button(page, remove(1, 3)).click();
  await page.getByLabel("Add a step").selectOption({ index: 1 });
  await button(page, "Save step").click();
  await expect(page.getByText(/to look at|Before you can/)).toHaveCount(0);
  await button(page, "Accept").click();
  await expect(page.getByText("The diagram is saved")).toBeVisible();
});

test("checking writes nothing", async ({ page }) => {
  await register(page, { chef: true });
  const { path } = await check(page, "Branch sauce");
  const sent = writes(page);
  await page.goto(path);
  await region(page, "1 thing to look at").getByRole("button").click();
  await button(page, change(3)).click();
  await button(page, remove(2, 3)).click();
  await button(page, "Accept").click();
  await expect(
    page.getByText("Save or cancel your change to step 3 first."),
  ).toBeVisible();
  await page.reload();
  // The change is still there.
  await expect(button(page, "Save step")).toBeEnabled();
  await button(page, "Cancel").click();
  await expect(step(page, 3)).toContainText("Happens after step 1 and step 2");
  expect(sent).toEqual([]);
});

test("a change survives a conflict and a reload", async ({ page }) => {
  await register(page, { chef: true });
  const { draft } = await check(page, "butter sauce");
  await button(page, change(2)).click();
  await button(page, remove(1, 2)).click();
  await elsewhere(page, draft);
  await button(page, "Save step").click();
  const changed = page.getByText(
    "Someone changed this diagram. Look at it again.",
  );
  await expect(changed).toBeVisible();
  await expect(step(page, 3)).toContainText("Happens after Nothing");
  await page.reload();
  await expect(
    page.getByText("Your change is not saved. Step 2 happens after: Nothing"),
  ).toBeVisible();
  await button(page, "Keep mine").click();
  await button(page, "Save step").click();
  await expect(changed).toHaveCount(0);
  await expect(button(page, change(2))).toBeVisible();
  const { version, document } = await review(page, draft);
  expect(version).toBe(4);
  expect(
    document.engineering.actions.map((each) => each.prerequisites),
  ).toEqual([[], [], []]);
  expect(await storedText(page)).not.toContain(STEPS[1]);
});

test("corrections go to the latest recipe", async ({ page }) => {
  await register(page, { chef: true });
  const { recipe, path } = await check(page, "butter sauce");
  await button(page, change(3)).click();
  await button(page, remove(2, 3)).click();
  await button(page, "Save step").click();
  await expect(button(page, change(3))).toBeVisible();
  // Meanwhile another device rewrites the second step.
  const now = await call<Seeded>(page, "GET", recipe);
  const steps = now.document.steps as Array<{ text: string }>;
  steps[1].text = "Whisk in the rest of the butter.";
  await call(page, "PUT", recipe, {
    base_revision: now.revision_id,
    document: now.document,
  });
  await button(page, "Accept").click();
  await expect(page.getByText("The recipe changed.")).toBeVisible();
  await button(page, "Use the latest recipe").click();
  await expect(page).not.toHaveURL(path);
  await expect(step(page, 2)).toContainText("Whisk in the rest");
  await expect(step(page, 2)).toContainText(
    "The recipe changed here, so this was left out: Stir",
  );
  await expect(step(page, 3)).toContainText("Happens after Nothing");
  await button(page, "Put it back: Stir").click();
  await expect(step(page, 2)).toContainText("the rest of 100 g butter");
  await button(page, "Accept").click();
  await expect(page.getByText("The diagram is saved")).toBeVisible();
  // The earlier draft is closed.
  await page.goto(path);
  await expect(
    page.getByText("The recipe changed, so this diagram no longer fits."),
  ).toBeVisible();
});

test("what a new version left out comes back with its result", async ({
  page,
}) => {
  await register(page, { chef: true });
  // Steps 2 and 3 take the base that step 1 makes. A cook leaves it to step 2.
  const { recipe } = await check(page, "Shared sauce");
  await button(page, change(3)).click();
  await button(page, remove(1, 3)).click();
  await button(page, "Save step").click();
  await expect(button(page, change(3))).toBeVisible();
  const now = await call<Seeded>(page, "GET", recipe);
  const steps = now.document.steps as Array<{ text: string }>;
  steps[0].text = "Melt 60 g butter in a small pan.";
  await call(page, "PUT", recipe, {
    base_revision: now.revision_id,
    document: now.document,
  });
  await button(page, "Accept").click();
  await button(page, "Use the latest recipe").click();
  await expect(step(page, 1)).toContainText("in a small pan");
  await expect(step(page, 2)).toContainText("something that is gone");
  await button(page, "Accept").click();
  const asked = region(page, "Before you can accept this");
  await expect(asked).toContainText("this was left out: Melt");
  await expect(asked).not.toContainText("This cannot be fixed here");
  await button(page, "Put it back: Melt").click();
  await expect(step(page, 2)).toContainText("Base from step 1");
  await button(page, "Accept").click();
  await expect(page.getByText("The diagram is saved")).toBeVisible();
});

test("reject in one press, with a reason", async ({ page }) => {
  await register(page, { chef: true });
  const { recipe, path } = await check(page, "butter sauce");
  await page
    .getByLabel("Why (optional)")
    .selectOption({ label: "Something is missing" });
  const sending = page.waitForRequest(/\/reject$/);
  await button(page, "Reject").click();
  expect((await sending).postDataJSON()).toMatchObject({
    reason: "missing_content",
  });
  await expect(page.getByText("The diagram was rejected")).toBeVisible();
  await expect(page).toHaveURL(recipe);
  await expect(page.getByText("A diagram is ready to check")).toHaveCount(0);
  await page.goto(path);
  await expect(page.getByText("Someone rejected this diagram.")).toBeVisible();
  await expect(button(page, "Accept")).toHaveCount(0);
  await page.goto("/recipes/nope/diagram/" + path.split("/").at(-1));
  await expect(
    page.getByRole("heading", { name: "Page not found" }),
  ).toBeVisible();
});

test("make one, wait and stop", async ({ page }) => {
  await register(page, { chef: true });
  const made = (title: string, last: string) =>
    seed(page, {
      title,
      ingredients: [{ text: "100 g butter" }],
      steps: [...STEPS.slice(0, 2), last].map((text) => ({ text })),
    });
  const tab = page.getByRole("tab", { name: "Diagram" });
  const make = button(page, "Make a diagram");
  const held = await made("Waiting sauce", "HOLD the sauce.");
  await page.goto("/recipes/" + held.id);
  await tab.click();
  await make.click();
  const waiting = page.getByText("The model is making a diagram.");
  await expect(waiting).toBeVisible();
  await page.reload();
  await tab.click();
  await expect(waiting).toBeVisible();
  await button(page, "Stop waiting").click();
  await expect(make).toBeVisible();
  // One that nobody can tell, and one that comes.
  const puzzle = await made("Puzzle sauce", STEPS[2]);
  await page.goto("/recipes/" + puzzle.id);
  await tab.click();
  await make.click();
  await expect(
    page.getByText("The model could not tell how these steps fit together."),
  ).toBeVisible(SOON);
  await button(page, "Leave it").click();
  await expect(make).toBeVisible();
  const quick = await made("Quick sauce", STEPS[2]);
  await page.goto("/recipes/" + quick.id);
  await tab.click();
  await make.click();
  await expect(button(page, "Check it")).toBeVisible(SOON);
});

test("the full review stays in dev mode", async ({ page }) => {
  await register(page);
  const { recipe, path } = await check(page, "butter sauce");
  await button(page, "Open the full review").click();
  await expect(page).toHaveURL(recipe + "/convert");
  await expect(region(page, "Source")).toBeVisible();
  await expect(page.getByLabel("Complete graph")).toBeVisible();
  await expect(button(page, "Reject draft")).toBeVisible();
  await expect(page.getByLabel("Why (optional)")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(path);
  await expect(button(page, "Accept")).toBeVisible();
});

test("a late list moves nothing", async ({ page }) => {
  await register(page, { chef: true });
  const { recipe } = await check(page, "butter sauce");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let asked = 0;
  await page.route(/\/engineering-conversions$/, async (route) => {
    asked++;
    await gate;
    await route.continue();
  });
  await page.goto(recipe);
  await recipeLoaded(page);
  await expect.poll(() => asked).toBeGreaterThan(0);
  const heading = page.getByRole("heading", { name: "Ingredients" });
  await expect(heading).toBeVisible();
  const before = await heading.boundingBox();
  const answered = page.waitForResponse(/\/engineering-conversions$/);
  release();
  await (await answered).finished();
  const line = page.getByText("A diagram is ready to check");
  // Two frames, so that the page had the time to draw it.
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  await expect(line).toHaveCount(0);
  const after = await heading.boundingBox();
  expect(after!.y).toBeCloseTo(before!.y, 0);
  // It takes its place with the next press on a tab.
  await page.getByRole("tab", { name: "Diagram" }).click();
  await expect(line).toBeVisible();
});

// One diagram for all of it, because the server takes long to make it.
for (const [device, viewport] of Object.entries(SCREENS))
  test(`each look · ${device}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await register(page, { chef: true });
    const { recipe, path } = await check(page, "Shared sauce");
    await test.step("contrast, focus, names and target sizes", async () => {
      await expectReadable(page);
      await expectTouchable(page);
      await button(page, change(3)).click();
      await expectReadable(page);
      await expectTouchable(page);
      await button(page, "Accept").click();
      await tabTo(page, button(page, "Reject"));
    });
    await test.step("light and dark on a phone and a desktop", async () => {
      const color = () =>
        page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      await page.emulateMedia({ colorScheme: "light" });
      const light = await color();
      await page.emulateMedia({ colorScheme: "dark" });
      await expect.poll(color).not.toBe(light);
      await page.goto(recipe);
      await expect(button(page, "Check it")).toBeVisible();
      await expectReadable(page);
    });
    await test.step("reduced motion", async () => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(path);
      await region(page, "1 thing to look at").getByRole("button").click();
      await expect(step(page, 2)).toBeFocused();
      const moving = await page.evaluate(
        () =>
          document.getAnimations().filter((a) => a.playState === "running")
            .length,
      );
      expect(moving).toBe(0);
    });
  });

test("does not scroll sideways", async ({ page }) => {
  await register(page, { chef: true });
  // A name of this length once ran out of the recipe page, beside its drawing.
  const { recipe, path } = await check(page, "Branch butter sauce");
  await page.setViewportSize(SCREENS.phone);
  await page.goto(recipe);
  await recipeLoaded(page);
  await expect(button(page, "Check it")).toBeVisible();
  await expectNoSideways(page);
  const title = page.getByRole("heading", { level: 1 });
  expect(
    await title.evaluate((each) => each.scrollWidth - each.clientWidth),
  ).toBeLessThanOrEqual(0);
  await page.goto(path);
  await button(page, change(3)).click();
  for (const viewport of [
    SCREENS.desktop,
    { width: 768, height: 1024 },
    SCREENS.phone,
  ]) {
    await page.setViewportSize(viewport);
    await expectNoSideways(page);
  }
  await large(page);
  await expectNoSideways(page);
});

/** The whole journey, with one way to press. */
async function journey(page: Page, act: Act, openDiagram: () => Promise<void>) {
  await check(page, "Shared sauce", act);
  await act(region(page, "1 thing to look at").getByRole("button"));
  await expect(step(page, 2)).toBeFocused();
  await act(button(page, change(3)));
  await act(button(page, remove(1, 3)));
  await expect(button(page, remove(1, 3))).toHaveCount(0);
  await act(button(page, "Save step"));
  await expect(button(page, change(3))).toBeVisible();
  await act(button(page, "Accept"));
  await expect(page.getByText("The diagram is saved")).toBeVisible();
  await check(page, "butter sauce", act);
  await act(button(page, "Reject"));
  await expect(page.getByText("The diagram was rejected")).toBeVisible();
  await openDiagram();
  await act(button(page, "Make a diagram"));
  await expect(button(page, "Check it")).toBeVisible(SOON);
}
test("by keyboard", async ({ page }) => {
  await register(page, { chef: true });
  await journey(
    page,
    (control) => press(page, control),
    async () => {
      await tabTo(page, page.getByRole("tab", { name: "Recipe" }));
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("Enter");
    },
  );
});
test.describe("a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("by touch", async ({ page }) => {
    await register(page, { chef: true });
    await journey(page, tap, () =>
      tap(page.getByRole("tab", { name: "Diagram" })),
    );
  });
});
