import { expect, type Locator, type Page } from "@playwright/test";
import { button, call, chain, dish, line, press, seed } from "./dinners";
import {
  DEVICES,
  inWebKit,
  onEachDevice,
  register,
  SCREENS,
  signOut,
  storedText,
  tap,
  test,
} from "./fixtures";
import { recipeLoaded } from "./loaded";
import { pressEnter } from "./keyboard";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import { counted, dayFromNow } from "./pantry";
import { housemate, listed, said } from "./shopping";
import { BUTTER, kitchen, plan, planned, RICE, supper } from "./week";

// Meals, as a cook in chef mode meets it: ideas for tonight, the week and its plans.

const heading = (page: Page, name: string | RegExp) =>
  page.getByRole("heading", { name, exact: true });
/** The name of the day this many days from now. */
const dayName = (days: number) => {
  const day = new Date();
  day.setDate(day.getDate() + days);
  return day.toLocaleDateString("en-US", { weekday: "long" });
};
const rowOf = (page: Page, days: number) =>
  page.locator("li").filter({ has: page.locator("#day-" + dayFromNow(days)) });
const small = (page: Page, name: string | RegExp) =>
  page.getByRole("list", { name: "All ideas" }).getByRole("button", { name });
const current = (page: Page) =>
  page.getByRole("list", { name: "All ideas" }).locator("[aria-current]");
/** The idea in the card. The others lie below it and cannot be seen. */
const card = (page: Page) =>
  page.getByRole("region", { name: "Ideas for tonight" });
const undo = (page: Page, words: string | RegExp) =>
  said(page, words).getByRole("button", { name: "Undo" });
const topOf = async (control: Locator) =>
  Math.round((await control.boundingBox())!.y);
const status = (page: Page, title: string) => async () =>
  (await planned(page)).find((each) => each.title === title)?.status;

/** Meals once the ideas and the week are in. */
async function openWeek(page: Page) {
  await page.goto("/meals");
  await expect(rowOf(page, 0)).toBeVisible();
  await expect(
    card(page).or(page.getByText(/There are no ideas/)),
  ).toBeVisible();
}
/** Three quick recipes that can all be cooked tonight. */
async function few(page: Page) {
  await register(page, { chef: true });
  await counted(page, RICE[0], "2000");
  const made = [];
  for (const title of ["Green curry", "Egg fried rice", "Rice soup"])
    made.push(
      await supper(page, title, { minutes: 20, servings: 4, needs: [RICE] }),
    );
  return made;
}

test("a turn moves nothing below it", async ({ page }) => {
  await register(page, { chef: true });
  await kitchen(page);
  // It comes first and is all here, so it has one reason. It has no time either.
  const long =
    "A slow roasted tomato, white bean and rosemary stew with lemon and garlic crumbs";
  await supper(page, "Hot soup", { minutes: 20, needs: [RICE] });
  await supper(page, long, { needs: [RICE] });
  const { ideas } = await call<{
    ideas: Array<{
      reasons: string[];
      recipe: { title: string; total_minutes: number | null };
    }>;
  }>(
    page,
    "GET",
    `/dinner-ideas?planned_on=${dayFromNow(0)}&time_zone=America%2FNew_York`,
  );
  // Both lengths of a title and of the reasons, and one without “Start by”.
  const titles = ideas.map(({ recipe }) => recipe.title);
  expect(titles).toEqual(expect.arrayContaining(["Hot soup", long]));
  expect(titles.map(({ length }) => length)).toContain(80);
  expect(new Set(ideas.map(({ reasons }) => reasons.length))).toEqual(
    new Set([1, 2]),
  );
  expect(ideas.some(({ recipe }) => !recipe.total_minutes)).toBe(true);

  /** Where the small dishes, the week and all below it are on the page. */
  const places = () =>
    page
      .getByRole("main")
      .locator("[aria-label='All ideas'] li, #week, [id^=day-], [href$=saved]")
      .evaluateAll((all) =>
        all.map((each) => {
          const { left, top } = each.getBoundingClientRect();
          return [left, top + window.scrollY].map(Math.round);
        }),
      );
  const large = { ...SCREENS.phone, text: "200%" };
  for (const { text = "100%", ...viewport } of [
    ...Object.values(DEVICES),
    large,
  ] as Array<{ width: number; height: number; text?: string }>) {
    await page.setViewportSize(viewport);
    await openWeek(page);
    await page.addStyleTag({ content: `html { font-size: ${text}; }` });
    const before = await places();
    expect(before.length).toBe(titles.length + 9);
    if (text === "200%") {
      // It turns by itself after 7 seconds.
      await expect(small(page, titles[0])).not.toHaveAttribute(
        "aria-current",
        /./,
        { timeout: 15_000 },
      );
      expect(await places()).toEqual(before);
    }
    for (const title of titles) {
      await small(page, title).click();
      await expect(small(page, title)).toHaveAttribute("aria-current", "true");
      expect(await places(), `${title} at ${viewport.width}`).toEqual(before);
    }
  }
});

test("late ideas move nothing under a finger", async ({ page }) => {
  await few(page);
  let release!: () => void;
  const gate = new Promise<void>((go) => (release = go));
  await page.route(/\/api\/dinner-ideas/, async (route) => {
    await gate;
    await route.continue().catch(() => {});
  });
  await page.setViewportSize(SCREENS.phone);
  await page.goto("/meals");
  await expect(page.getByText("Looking for ideas for tonight…")).toBeVisible();
  const add = button(page, "Add to today");
  await add.focus();
  const before = await topOf(add);
  release();
  await expect(card(page)).toBeVisible();
  expect(Math.abs((await topOf(add)) - before)).toBeLessThanOrEqual(1);
});

test("pick for me and Undo", async ({ page }) => {
  await few(page);
  await openWeek(page);
  await button(page, "Pick for me, today").click();
  await button(page, `Pick for me, ${dayName(1)}`).click();
  const titles = async () => (await planned(page)).map(({ title }) => title);
  await expect.poll(async () => (await titles()).length).toBe(2);
  expect(new Set(await titles()).size).toBe(2);
  await expect(rowOf(page, 1).getByRole("link")).toBeVisible();
  await undo(page, `on ${dayName(1)}`).click();
  await expect(button(page, `Pick for me, ${dayName(1)}`)).toBeVisible();
  expect(await planned(page)).toHaveLength(1);
});

test("other weeks by button, address, reload and Back", async ({ page }) => {
  await register(page, { chef: true });
  const soup = await supper(page, "Rice soup");
  await plan(page, 8, { recipe_id: soup.id });
  await openWeek(page);
  const week = page.getByRole("list", { name: "This week", exact: true });
  await expect(week.getByRole("listitem")).toHaveCount(7);
  await expect(week.getByRole("link")).toHaveCount(0);
  await page.getByRole("link", { name: "Next week" }).click();
  await expect(page).toHaveURL("/meals?from=" + dayFromNow(7));
  await expect(rowOf(page, 8).getByRole("link")).toHaveText("Rice soup");
  await page.reload();
  await expect(rowOf(page, 8).getByRole("link")).toHaveText("Rice soup");
  await page.goBack();
  await expect(heading(page, "This week")).toBeVisible();
  await page.goto("/meals?from=2026-02-30");
  await expect(heading(page, "This week")).toBeVisible();
  await expect(rowOf(page, 0)).toBeVisible();
});

test("a dinner of the week cooks, on two devices, until it is cooked", async ({
  page,
  browser,
}) => {
  const [curry] = await few(page);
  await plan(page, 0, { recipe_id: curry.id, scale: "2" });
  const other = await housemate(browser, page);
  await openWeek(page);
  await openWeek(other);
  const name = `Cook Green curry, ${dayName(0)} dinner`;
  await button(page, name).click();
  await expect(page).toHaveURL("/recipes/" + curry.id);
  await expect(page.getByRole("region", { name: "Now cooking" })).toBeVisible();
  const { cook_sessions } = await call<{
    cook_sessions: Array<{ parts: Array<{ scale: string }> }>;
  }>(page, "GET", "/cook-sessions");
  expect(cook_sessions.map(({ parts }) => parts[0].scale)).toEqual(["2"]);
  // The other one hears of it without a reload.
  await expect(rowOf(other, 0)).toContainText("Cooking now");
  await other.getByRole("link", { name: /^Go on cooking Green curry/ }).click();
  await expect(other).toHaveURL(/\/cooking\//);
  await other.goBack();

  await button(page, "Finish").click();
  await button(page, "Done").click();
  await expect.poll(status(page, "Green curry")).toBe("cooked");
  await expect(rowOf(other, 0)).toContainText("Cooked");
});

test("a saved meal of the week cooks at its scale", async ({ page }) => {
  const [curry, rice] = await few(page);
  const meal = await call<{ id: string }>(page, "POST", "/meals", {
    ...{ name: "Feast", multiplier: "2" },
    dishes: [curry, rice].map(({ id, revision_id }) => ({
      ...{ recipe_id: id, revision_id, factor: "1" },
    })),
  });
  await plan(page, 0, { meal_id: meal.id, scale: "3/2" });
  await openWeek(page);
  await expect(rowOf(page, 0)).toContainText("2 dishes");
  await button(page, `Cook Feast, ${dayName(0)} dinner`).click();
  await expect(page).toHaveURL(/\/cooking\//);
  const { cook_sessions } = await call<{
    cook_sessions: Array<{ parts: Array<{ scale: string }> }>;
  }>(page, "GET", "/cook-sessions");
  expect(cook_sessions[0].parts.map(({ scale }) => scale)).toEqual(["3", "3"]);
  expect(await status(page, "Feast")()).toBe("cooking");
});

test("deleting a meal that is in the week twice", async ({ page }) => {
  const [curry] = await few(page);
  const meal = await call<{ id: string }>(page, "POST", "/meals", {
    ...{ name: "Feast", multiplier: "1" },
    dishes: [{ ...dish(curry as never) }],
  });
  await plan(page, 0, { meal_id: meal.id });
  await plan(page, 1, { meal_id: meal.id });
  await page.goto("/meals/" + meal.id);
  await button(page, "Delete meal").click();
  await expect(
    page.getByRole("group", { name: "Delete “Feast”?" }),
  ).toContainText("Its planned meals go too.");
  await button(page, "Confirm delete meal").click();
  await expect(
    page.getByText("“Feast” was deleted, and 2 planned meals with it."),
  ).toBeVisible();
  expect(await planned(page)).toEqual([]);
});

test("a choice survives a conflict and a reload", async ({ page }) => {
  const [curry] = await few(page);
  const made = await plan(page, 0, { recipe_id: curry.id });
  await openWeek(page);
  await button(page, /^More for Green curry/).click();
  await page.getByRole("menuitem", { name: /^Change day/ }).click();
  const servings = page.getByLabel("Servings");
  await servings.fill("6");
  await page.reload();
  await expect(servings).toHaveValue("6");
  await call(page, "PATCH", "/planned-meals/" + made.id, {
    ...{ version: made.version, slot: "lunch" },
  });
  await button(page, "Save").click();
  await expect(
    page.getByText(/^Green curry was changed meanwhile/),
  ).toBeVisible();
  await expect(page.getByText(/Green curry, lunch today/)).toBeVisible();
  await expect(servings).toHaveValue("6");
  await button(page, "Save").click();
  await expect(said(page, "Green curry is changed")).toBeVisible();
  expect(await planned(page)).toMatchObject([{ slot: "lunch", scale: "3/2" }]);
});

test("two people and one Undo", async ({ page, browser }) => {
  await few(page);
  const other = await housemate(browser, page);
  await openWeek(page);
  await button(page, `Pick for me, ${dayName(1)}`).click();
  const message = said(page, `on ${dayName(1)}`);
  await expect(message).toBeVisible();
  const [made] = await planned(page);
  await openWeek(other);
  await button(other, new RegExp("^More for " + made.title)).click();
  await other.getByRole("menuitem", { name: /^Change day/ }).click();
  await other.getByLabel("Servings").fill("8");
  await button(other, "Save").click();
  await expect(rowOf(other, 1)).toContainText(made.title + " × 2");
  await message.getByRole("button", { name: "Undo" }).click();
  await expect(
    said(page, "because someone changed it or began to cook it since"),
  ).toBeVisible();
  expect(await planned(page)).toMatchObject([{ id: made.id, scale: "2" }]);
});

test("a recipe opened from the week cooks its plan", async ({ page }) => {
  const [curry] = await few(page);
  await plan(page, 0, { recipe_id: curry.id });
  await openWeek(page);
  await rowOf(page, 0).getByRole("link", { name: "Green curry" }).click();
  await recipeLoaded(page);
  await button(page, "Cook").first().click();
  await expect(page.getByRole("region", { name: "Now cooking" })).toBeVisible();
  expect(await status(page, "Green curry")()).toBe("cooking");
});

test("the week goes on the list and back", async ({ page }) => {
  await register(page, { chef: true });
  await counted(page, BUTTER[0], "0");
  const roast = await supper(page, "Roast", {
    needs: [BUTTER],
    lines: [
      "1 lb chicken breast, then 2 cups broth",
      "1 lb pork shoulder, plus 2 cups chicken broth",
    ],
  });
  await plan(page, 0, { recipe_id: roast.id });
  await plan(page, 2, { recipe_id: roast.id, scale: "2" });
  await openWeek(page);
  await button(page, /^Add what these days need/).click();
  const message = said(page, "Not on the list: then 2 cups broth");
  await expect(message).toBeVisible();
  const { items } = await listed(page);
  expect(items.find(({ name }) => /butter/i.test(name))).toMatchObject({
    ...{ amount: "150", unit: "g" },
  });
  // Food after “plus” has an amount of its own, so both go on the list.
  const names = items.map(({ name }) => name.toLowerCase()).join(", ");
  expect(names).toMatch(/pork/);
  expect(names).toMatch(/chicken broth/);
  await message.getByRole("button", { name: "Undo" }).click();
  await expect(said(page, "The shopping list is as it was")).toBeVisible();
  expect((await listed(page)).items).toEqual([]);
});

test("a plan from another device moves nothing under a finger", async ({
  page,
}) => {
  const [curry, rice] = await few(page);
  await plan(page, 4, { recipe_id: curry.id });
  await page.setViewportSize(SCREENS.phone);
  await openWeek(page);
  const more = button(page, /^More for Green curry/);
  await more.focus();
  const before = await topOf(more);
  await plan(page, 0, { recipe_id: rice.id });
  await plan(page, 0, { recipe_id: rice.id, slot: "lunch" });
  await expect(
    rowOf(page, 0).getByRole("link", { name: "Egg fried rice" }),
  ).toHaveCount(2);
  expect(Math.abs((await topOf(more)) - before)).toBeLessThanOrEqual(1);
});

test("the diagram on a dark device", async ({ page }) => {
  await register(page, { chef: true });
  const steak = await seed(
    page,
    chain(
      "Steak",
      [line("beef", "200 g beef", "200", ["beef", null])],
      ["Sear the steak", "Baste it"],
    ),
  );
  const meal = await call<{ id: string }>(page, "POST", "/meals", {
    ...{ name: "Steak dinner", multiplier: "1", dishes: [dish(steak)] },
  });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/meals/" + meal.id);
  await button(page, "Read the meal").click();
  await button(page, "Diagram").click();
  await expect(button(page, "Diagram options")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  const table = page.getByRole("table").first();
  await expect(table).toBeVisible();
  await expect(button(page, "Show availability")).toHaveCount(0);
  await expectReadable(page);
});

test("another household and the next person see nothing", async ({ page }) => {
  const [curry] = await few(page);
  const meal = await call<{ id: string }>(page, "POST", "/meals", {
    ...{ name: "Feast", multiplier: "1", dishes: [dish(curry as never)] },
  });
  await plan(page, 0, { meal_id: meal.id });
  await openWeek(page);
  // A pick that never arrives, and an open choice.
  await page.route(/\/api\/planned-meals$/, (route) => route.abort());
  await button(page, `Pick for me, ${dayName(1)}`).click();
  await expect(rowOf(page, 1)).toContainText("not saved yet");
  await button(page, `Add to ${dayName(2)}`).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Rice soup/ })
    .click();
  await expect.poll(() => storedText(page)).toContain("Rice soup");
  await page.keyboard.press("Escape");
  await signOut(page);
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(await storedText(page)).toBe("{}{}");
  await register(page, { chef: true });
  await openWeek(page);
  await expect(page.getByText(/There are no ideas/)).toBeVisible();
  await expect(page.getByText(/Feast|curry|soup/i)).toHaveCount(0);
  await page.goto("/meals/" + meal.id);
  await expect(heading(page, "Page not found")).toBeVisible();
});

test("no ID in chef mode", async ({ page }) => {
  const [curry] = await few(page);
  await plan(page, 0, { recipe_id: curry.id });
  await openWeek(page);
  const id = /[0-9a-f]{8}-[0-9a-f]{4}|food:/;
  await expect(page.getByRole("main")).not.toContainText(id);
  await button(page, "Add to today").click();
  await expect(page.getByRole("dialog")).not.toContainText(id);
});

test("nothing moves with reduced motion", async ({ page }) => {
  await few(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openWeek(page);
  await expect(button(page, "Pause")).toHaveCount(0);
  const first = (await current(page).getAttribute("aria-label"))!;
  await button(page, "Next idea").click();
  await expect(small(page, first)).not.toHaveAttribute("aria-current", /./);
  const moving = await page.evaluate(
    () =>
      document.getAnimations().filter((each) => each.playState === "running")
        .length,
  );
  expect(moving).toBe(0);
});

/** Saves an idea, plans, moves, orders, changes and removes, with one way of pressing. */
async function journey(page: Page, act: (control: Locator) => Promise<void>) {
  const [curry, rice] = await few(page);
  await supper(page, "Pea soup");
  await plan(page, 0, { recipe_id: curry.id });
  await plan(page, 0, { recipe_id: rice.id });
  await openWeek(page);
  await act(small(page, "Rice soup"));
  await act(card(page).getByRole("button", { name: /^Save for .*Rice soup/ }));
  await act(undo(page, "Planned Rice soup"));
  await expect(said(page, "Took Rice soup off")).toBeVisible();

  await act(button(page, `Pick for me, ${dayName(2)}`));
  await expect(rowOf(page, 2).getByRole("link")).toBeVisible();
  await act(button(page, `Add to ${dayName(3)}`));
  const sheet = page.getByRole("dialog", { name: /^Add to/ });
  await act(sheet.getByRole("button", { name: /^Rice soup/ }));
  await act(sheet.getByRole("button", { name: "Plan it" }));
  await expect(sheet).toHaveCount(0);
  await expect(button(page, `Add to ${dayName(3)}`)).toBeFocused();

  const more = (title: string) =>
    button(page, new RegExp("^More for " + title));
  const entry = (name: string) => page.getByRole("menuitem", { name });
  const links = rowOf(page, 0).getByRole("link");
  await act(more("Egg fried rice"));
  await act(entry("One place earlier"));
  await expect(links).toHaveText(["Egg fried rice", "Green curry"]);
  await act(more("Green curry"));
  await act(entry("Remove"));
  await expect(links).toHaveText(["Egg fried rice"]);
  await expect(page.locator("#day-" + dayFromNow(0))).toBeFocused();
  await act(button(page, `Cook Egg fried rice, ${dayName(0)} dinner`));
  await expect(page.getByRole("region", { name: "Now cooking" })).toBeVisible();
}
test("by keyboard", async ({ page }) => {
  await journey(page, async (control) => {
    // In a menu or a sheet the arrows and Tab stay inside.
    if ((await control.getAttribute("role")) === "menuitem") {
      await expect(async () => {
        await page.keyboard.press("ArrowDown");
        await expect(control).toBeFocused({ timeout: 100 });
      }).toPass();
      await page.keyboard.press("Enter");
    } else await press(page, control);
  });
});
test.describe(() => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("by touch at 390 px", async ({ page }) => journey(page, tap));

  test("a swipe", async ({ page }) => {
    await few(page);
    await openWeek(page);
    const names = await page
      .getByRole("list", { name: "All ideas" })
      .getByRole("button")
      .evaluateAll((all) => all.map((each) => each.ariaLabel!));
    const cook = card(page).getByRole("button", { name: "Cook " + names[0] });
    const { x, y } = (await cook.boundingBox())!;
    const cooked: string[] = [];
    page.on("request", (sent) => {
      if (sent.method() === "POST" && sent.url().endsWith("/cook-sessions"))
        cooked.push(sent.url());
    });
    if (inWebKit(page)) {
      // The browser leaves a finger that goes sideways to the page.
      await expect(
        cook.locator("xpath=ancestor::*[contains(@class, 'touch-pan-y')]"),
      ).toHaveCSS("touch-action", "pan-y");
      // Playwright moves a finger only in Chromium. Here the button is told of one, and of a press at its end.
      await cook.evaluate(
        (node, [x, y]) => {
          const tell = (type: string, clientX: number, clientY: number) =>
            node.dispatchEvent(
              new PointerEvent(type, {
                ...{ clientX, clientY, pointerType: "touch" },
                ...{ bubbles: true, cancelable: true },
              }),
            );
          tell("pointerdown", x + 60, y + 10);
          tell("pointerup", x - 20, y + 12);
          tell("click", x - 20, y + 12);
        },
        [x, y],
      );
    } else {
      const finger = await page.context().newCDPSession(page);
      const touch = (type: string, points: Array<{ x: number; y: number }>) =>
        finger.send("Input.dispatchTouchEvent", {
          ...{ type: type as "touchStart", touchPoints: points },
        });
      await touch("touchStart", [{ x: x + 60, y: y + 10 }]);
      for (const by of [40, 20, 0, -20])
        await touch("touchMove", [{ x: x + by, y: y + 12 }]);
      await touch("touchEnd", []);
    }
    await expect(small(page, names[1])).toHaveAttribute("aria-current", "true");
    await expect(button(page, "Play")).toBeVisible();
    // It started on Cook, and nothing cooks. A press after it has done what it does by then.
    await pressEnter(button(page, "Play"));
    await expect(button(page, "Pause")).toBeVisible();
    await expect(page).toHaveURL("/meals");
    expect(cooked).toEqual([]);
  });
});

onEachDevice(() => {
  test("readable, reachable and not sideways", async ({ page }) => {
    await register(page, { chef: true });
    const all = await kitchen(page);
    await plan(page, 0, { recipe_id: all.pancakes.id });
    await plan(page, 1, { recipe_id: all.roast.id, scale: "3/2" });
    await plan(page, 3, { meal_id: all.meal.id, slot: "lunch" });
    await openWeek(page);
    await expect(rowOf(page, 0)).toContainText("15 min");
    await button(page, "Pause").click();
    const looksRight = async () => {
      await expectReadable(page);
      await expectTouchable(page);
      await expectNoSideways(page);
    };
    await looksRight();
    await button(page, "Add to today").click();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("button", { name: /^Green curry/ }).click();
    await expect(sheet.getByLabel("Servings")).toBeVisible();
    await looksRight();
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await button(page, /^More for Lemon pancakes/).click();
    await expect(page.getByRole("menuitem").first()).toBeVisible();
    await looksRight();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    // Text twice as large still fits.
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    await expectNoSideways(page);
    await page.goto("/meals/" + all.meal.id);
    await expect(page.getByText("Ready to use.")).toBeVisible();
    await expectNoSideways(page);
    await expectTouchable(page);
  });
});
