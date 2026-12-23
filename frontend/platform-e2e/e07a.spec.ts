import { randomUUID } from "node:crypto";
import {
  expect,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import { register, test } from "./fixtures";
import { pressEnter } from "./keyboard";

type Seeded = {
  id: string;
  revision_id: string;
  document: { outputs?: Array<{ id: string }> };
};

const token = (page: Page) =>
  page.evaluate(() => sessionStorage.getItem("platform-token"));

/** Calls the API as the signed-in user, for the parts of a journey that are not under test. */
async function call<T = Seeded>(
  page: Page,
  method: string,
  path: string,
  body?: object,
) {
  const response = await page.request.fetch("/api" + path, {
    method,
    data: body && { operation_id: randomUUID(), ...body },
    headers: { Authorization: "Bearer " + (await token(page)) },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as T;
}

/** 50 g of butter, melted in a small pan for five minutes. */
const mash = {
  title: "Mash",
  ingredients: [
    {
      id: "temp:butter",
      text: "50 g butter",
      interpretation: {
        requirements: [
          {
            choices: [
              {
                food: "butter",
                food_id: "food:butter",
                amount: { value: "50", unit: "g" },
              },
            ],
          },
        ],
      },
    },
  ],
  steps: [
    { id: "temp:melt", text: "Melt the butter." },
    { id: "temp:rest", text: "Let it rest." },
  ],
  engineering: {
    complete: true,
    totals: [],
    actions: [
      {
        id: "melt",
        step_id: "temp:melt",
        label: "Melt",
        equipment: "Small pan",
        active_minutes: "5",
        inputs: [{ source: "ingredient", source_id: "temp:butter" }],
        outputs: [{ id: "melted", label: "Melted butter" }],
      },
      {
        id: "rest",
        step_id: "temp:rest",
        label: "Rest",
        passive_minutes: "10",
        inputs: [{ source: "output", source_id: "melted" }],
      },
    ],
  },
};
const make = (page: Page, document: object) =>
  call(page, "POST", "/recipes", { document });
const dish = (made: Seeded, factor = "1") => ({
  recipe_id: made.id,
  revision_id: made.revision_id,
  factor,
  included: true,
});
/** Two dishes of one recipe and a pasta over its own sauce. */
async function dinner(page: Page) {
  const sauce = await make(page, {
    title: "Sauce",
    ingredients: [{ text: "Tomatoes" }],
    steps: [{ text: "Stir until smooth." }],
    outputs: [{ label: "Red sauce", yield: { amount: "400", unit: "g" } }],
  });
  const pasta = await make(page, {
    title: "Pasta",
    steps: [{ text: "Boil the pasta." }],
    components: [
      {
        label: "Sauce",
        recipe_id: sauce.id,
        revision_id: sauce.revision_id,
        output_id: sauce.document.outputs![0].id,
        amount: "200",
        unit: "g",
      },
    ],
  });
  const potatoes = await make(page, mash);
  await call(page, "POST", "/meals", {
    name: "Dinner",
    multiplier: "1",
    dishes: [dish(potatoes, "2"), dish(potatoes), dish(pasta)],
  });
  return potatoes;
}

/** Two devices of one cook, each signed in on its own. */
async function twoDevices(browser: Browser, page: Page) {
  const username = "cook_" + randomUUID().replaceAll("-", "").slice(0, 20);
  const enter = async (device: Page, register: boolean) => {
    await device.goto("/platform.html");
    await device.getByLabel("Username").fill(username);
    await device.getByLabel("Password").fill("password123");
    if (register)
      await device.getByLabel("Registration code").fill("p01-fixture");
    await pressEnter(
      device.getByRole("button", { name: register ? "Register" : "Sign in" }),
    );
    await device.getByRole("button", { name: "New recipe" }).waitFor();
  };
  await enter(page, true);
  const other = await (await browser.newContext()).newPage();
  await enter(other, false);
  return other;
}

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name });
const box = (page: Page, name: string) => page.getByRole("checkbox", { name });
const melt = "Step 1 of Dish 1: Mash: Melt the butter.";
const rest = "Step 2 of Dish 1: Mash: Let it rest.";
const focusShows = (page: Page) =>
  page.evaluate(
    () => getComputedStyle(document.activeElement!).outlineStyle !== "none",
  );
/** Reaches a control with Tab alone, checks that its focus shows and presses Enter. */
async function press(page: Page, control: Locator) {
  await expect(control).toBeEnabled();
  for (let i = 0; i < 300; i++) {
    if (await control.evaluate((node) => node === document.activeElement)) {
      expect(await focusShows(page)).toBe(true);
      await page.keyboard.press("Enter");
      return;
    }
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached " + control.toString());
}
const resume = async (page: Page) => {
  await press(page, button(page, "Resume cooking"));
  await press(page, button(page, /^Resume Dinner: Mash, Mash, Pasta/));
  await expect(page.getByRole("heading", { level: 3 })).toBeVisible();
};
const changes = async (page: Page) => ({
  stock: await call<object>(page, "GET", "/stock"),
  recipes: await call<object>(page, "GET", "/recipes"),
});

test("two devices cook one dinner by keyboard, and the losing check is applied again after a reload", async ({
  browser,
  page,
}) => {
  const other = await twoDevices(browser, page);
  const potatoes = await dinner(page);
  const before = await changes(page);
  const sent: string[] = [];
  for (const device of [page, other])
    device.on("request", (request) => {
      if (request.method() !== "GET")
        sent.push(
          new URL(request.url()).pathname.replace(/[0-9a-f-]{36}/, ":id"),
        );
    });
  await press(page, page.getByRole("button", { name: "Meals", exact: true }));
  await press(page, button(page, "Dinner (3 dishes)"));
  await expect(button(page, "Start cooking")).toBeDisabled();
  await expect(
    page.getByText("Show the totals before you start."),
  ).toBeVisible();
  await press(page, button(page, "Show totals"));
  await press(page, button(page, "Start cooking"));
  await expect(
    page.getByRole("heading", { name: "Cooking Dinner" }),
  ).toBeVisible();

  await resume(other);
  // The recipe moves on. Both devices keep what was pinned.
  const current = await call<{ document: { steps: object[] } }>(
    page,
    "GET",
    "/recipes/" + potatoes.id,
  );
  await call(page, "PUT", "/recipes/" + potatoes.id, {
    base_revision: potatoes.revision_id,
    document: { ...current.document, title: "Burnt mash" },
  });
  const revised = await changes(page);

  await box(page, melt).focus();
  await page.keyboard.press("Space");
  await expect(button(page, "Dish 1: Mash · 1 of 3 checked")).toBeVisible();
  expect(await focusShows(page)).toBe(true);
  await expect(box(page, melt)).toBeFocused();

  await box(other, rest).focus();
  await other.keyboard.press("Space");
  const conflict = other.getByRole("region", {
    name: "Changed on another device",
  });
  await expect(conflict).toContainText("Check “Let it rest.” in Dish 1: Mash");
  await expect(box(other, melt)).toBeChecked();
  await expect(box(other, rest)).not.toBeChecked();
  await other.screenshot({ path: "shots/e07a/conflict.png", fullPage: true });
  await other.reload();
  await resume(other);
  await expect(conflict).toContainText("Check “Let it rest.” in Dish 1: Mash");
  await press(other, button(other, "Apply my changes again"));
  await expect(button(other, "Dish 1: Mash · 2 of 3 checked")).toBeVisible();
  await expect(box(other, rest)).toBeFocused();
  expect(await focusShows(other)).toBe(true);

  // An uncheck on one device shows on the other, in the engineering format too.
  await other.keyboard.press("Space");
  await expect(button(other, "Dish 1: Mash · 1 of 3 checked")).toBeVisible();
  await page.reload();
  await resume(page);
  await expect(box(page, rest)).not.toBeChecked();
  await press(page, button(page, "Engineering"));
  await expect(page.getByText("Small pan").first()).toBeVisible();
  await expect(box(page, melt)).toBeChecked();
  await expect(page.getByText("Plan: 100 g butter").last()).toBeVisible();
  await page.screenshot({ path: "shots/e07a/engineering.png", fullPage: true });
  await press(page, button(page, "Dish 2: Mash · 0 of 3 checked"));
  await expect(
    box(page, "Step 1 of Dish 2: Mash: Melt the butter."),
  ).not.toBeChecked();
  await press(page, button(page, /^Sauce batch for Sauce in Dish 3: Pasta/));
  await expect(page.getByText("Stir until smooth.")).toBeVisible();

  await press(page, button(page, "Abandon cook session"));
  await press(page, button(page, "Confirm abandon"));
  await expect(page.getByText("Abandoned.", { exact: true })).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await box(other, rest).focus();
  await other.keyboard.press("Space");
  await expect(other.getByText(/was already abandoned/)).toBeVisible();
  await press(other, button(other, "All cook sessions"));
  await expect(other.getByText(/Nothing is being cooked/)).toBeVisible();

  const after = await changes(page);
  expect(after).toEqual(revised);
  expect(after.stock).toEqual(before.stock);
  // Cooking sends nothing but previews and its own progress.
  expect([...new Set(sent)].sort()).toEqual([
    "/api/cook-sessions",
    "/api/cook-sessions/:id",
    "/api/cook-sessions/:id/abandon",
    "/api/meals/preview",
    "/api/meals/review",
  ]);
  await other.context().close();
});

test.describe("on a touch phone", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });

  test("a saved cooking plan is reviewed, cooked and abandoned by touch", async ({
    page,
  }) => {
    await register(page);
    await make(page, mash);
    await page.reload();
    await button(page, "Load library").tap();
    await button(page, "Mash").tap();
    await button(page, "Open cooking plan").tap();
    await page.getByRole("textbox", { name: "Cooking scale" }).fill("2");
    await expect(
      page.getByText("Save the cooking plan first. It has unsaved changes."),
    ).toBeVisible();
    await button(page, "Save cooking plan").tap();
    await expect(page.getByText("Cooking plan saved.")).toBeVisible();
    await button(page, "Review before cooking").tap();
    const review = page.getByRole("region", { name: "Cook this plan" });
    await expect(review).toContainText("Amounts at 2×");
    await expect(review).toContainText("100 g butter");
    expect(await call<object>(page, "GET", "/cook-sessions")).toEqual({
      cook_sessions: [],
    });
    await review.screenshot({ path: "shots/e07a/review-touch.png" });
    await button(page, "Start cooking").tap();
    await expect(
      page.getByRole("heading", { name: "Cooking Mash" }),
    ).toBeVisible();

    const line = page.getByText("50 g butter").last();
    await line.tap();
    await expect(
      box(page, "Ingredient 1 of Dish 1: Mash: 50 g butter"),
    ).toBeChecked();
    await expect(page.getByText("Plan: 100 g butter").last()).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);
    await page.screenshot({ path: "shots/e07a/touch.png", fullPage: true });
    await button(page, "Engineering").tap();
    await expect(page.getByText("Phase 1")).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);

    await button(page, "Abandon cook session").tap();
    await button(page, "Confirm abandon").tap();
    await expect(page.getByText("Abandoned.", { exact: true })).toBeVisible();
    await page.screenshot({
      path: "shots/e07a/abandoned-touch.png",
      fullPage: true,
    });
    await button(page, "Back to recipes").tap();
    await expect(
      button(page, "Close cooking plan").or(button(page, "Open cooking plan")),
    ).toBeVisible();
  });
});
