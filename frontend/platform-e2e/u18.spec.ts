import { mkdirSync, readFileSync } from "node:fs";
import { expect, type Locator, type Page } from "@playwright/test";
import { addresses, GROUPS, heading, sources, type Address } from "./addresses";
import { press as byKeys } from "./cooking";
import { button, butter, call, chain, dish, seed } from "./dinners";
import { devMode, place, register, SCREENS, tap, test } from "./fixtures";
import { expectFocusShown } from "./keyboard";
import {
  covered,
  expectNoSideways,
  expectReadable,
  expectTouchable,
} from "./looks";
import { cookedUp, counted, dayFromNow, finished, kept } from "./pantry";
import { inStock, listed, said, tick, typed } from "./shopping";
import { plan, supper } from "./week";

// The last look at the whole app: one dinner from a link to its leftovers, every page, and the
// small touches.

const main = (page: Page) => page.getByRole("main");
const bar = (page: Page) => page.getByRole("region", { name: "Cooking now" });
const recipe = (page: Page, name: string) =>
  page
    .getByRole("list", { name: "Recipes", exact: true })
    .getByRole("link", { name, exact: true });
const shot = async (page: Page, name: string) => {
  mkdirSync("shots/u18", { recursive: true });
  // A panel can be longer than the screen.
  const fullPage = name.includes("panel");
  await page.screenshot({ path: `shots/u18/${name}.png`, fullPage });
};
/** How many things move on the page now. Those that never end can be left out. */
const moving = (page: Page, endless = true) =>
  page.evaluate(
    (endless) =>
      document
        .getAnimations()
        .filter(
          ({ playState, effect }) =>
            playState === "running" &&
            (endless || effect!.getComputedTiming().endTime !== Infinity),
        ).length,
    endless,
  );
/** The page in light and dark, to look at on the machine that made it. It leaves the device light. */
const looks = async (page: Page, name: string) => {
  if (process.env.CI) return;
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    // Colors fade to their new value.
    await expect.poll(() => moving(page, false)).toBe(0);
    await shot(page, `${name}-${page.viewportSize()!.width}-${colorScheme}`);
  }
};

/** Pastes into the box as a cook does. The clipboard needs a permission that WebKit does not know. */
const paste = (page: Page, words: string) =>
  page.getByRole("searchbox").evaluate((box, words) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", words);
    box.dispatchEvent(
      new ClipboardEvent("paste", {
        ...{ clipboardData, bubbles: true, cancelable: true },
      }),
    );
  }, words);

// --- One dinner -----------------------------------------------------------------------------------

/** What stock has of the rice, the butter and the onion. */
const amounts = (page: Page) =>
  Promise.all(
    ["food:rice", "food:butter", "food:onion"].map(async (food) =>
      ((await kept(page, food))?.balances ?? []).map(({ value }) => value),
    ),
  );
/** The lines of Butter rice, wherever they show. */
const LINES = ["200 g rice", "50 g butter", "1 onion"];

/** One dinner in chef mode, from a link to its leftovers. */
async function journey(page: Page, act: (control: Locator) => Promise<void>) {
  await register(page, { chef: true });
  await counted(page, "food:rice", "500");
  const dish = async () => {
    await act(place(page, "Recipes"));
    await act(recipe(page, "Butter rice"));
  };
  /** Messages lie over the bottom of a phone for some seconds. */
  const quiet = async () => {
    const close = button(page, "Close message");
    await expect(async () => {
      if (await close.count()) await act(close.first());
      await expect(close).toHaveCount(0, { timeout: 200 });
    }).toPass();
  };

  await test.step("a link becomes a recipe", async () => {
    await paste(page, "https://kitchen.example/rice");
    const card = page.getByRole("group", { name: "Butter rice is saved" });
    await expect(card).toBeVisible();
    await page.reload();
    await expect(card).toBeVisible();
    await looks(page, "1-saved");
    await dish();
    const missing = page.getByRole("region", { name: "What is missing" });
    await expect(missing).toContainText("Missing butter and onion");
    for (const line of LINES)
      await expect(button(page, line).first()).toBeVisible();
    await looks(page, "2-recipe");
  });

  await test.step("what is missing is bought", async () => {
    await act(button(page, "Add to Shopping"));
    await expect(said(page, "Added Butter and Onion")).toBeVisible();
    await act(place(page, "Shopping"));
    await page.reload();
    await expect(page.getByRole("checkbox")).toHaveCount(2);
    expect(
      (await listed(page)).items
        .map(({ name, amount, unit }) => [name, amount, unit])
        .sort(),
    ).toEqual([
      ["Butter", "50", "g"],
      ["Onion", "1", "unit"],
    ]);
    await act(tick(page, "50 g butter"));
    await act(tick(page, "1 onion"));
    await looks(page, "3-shopping");
    await act(inStock(page));
    await expect(said(page, "Bought 2 things")).toBeVisible();
    expect(await amounts(page)).toEqual([["500"], ["50"], ["1"]]);
    await dish();
    await expect(main(page)).toContainText("You have everything");
  });

  await test.step("it is planned and cooked", async () => {
    await act(place(page, "Meals"));
    await act(button(page, "Add to today"));
    const sheet = page.getByRole("dialog", { name: "Add to today" });
    await act(sheet.getByRole("button", { name: /^Butter rice/ }));
    await act(sheet.getByRole("button", { name: "Plan it" }));
    await expect(sheet).toHaveCount(0);
    await page.reload();
    const cook = button(page, /^Cook Butter rice, .* dinner$/);
    await expect(cook).toBeVisible();
    await looks(page, "4-meals");
    await act(cook);
    await expect(
      page.getByRole("region", { name: "Now cooking" }),
    ).toBeVisible();
    await quiet();
    await act(
      page
        .getByRole("region", { name: "Steps" })
        .getByRole("button", { name: "Start a timer of 8 minutes" }),
    );
    const onion = bar(page).getByRole("button", { name: /8 minutes/ });
    await expect(onion).toBeVisible();
    await looks(page, "5-cooking");
    await act(place(page, "Stock"));
    await expect(heading(page, "Stock")).toBeVisible();
    await expect(onion).toBeVisible();
    await page.reload();
    await expect(onion).toBeVisible();
  });

  await test.step("a timer of its own ends", async () => {
    await act(bar(page).getByRole("link", { name: "Cooking Butter rice" }));
    await act(page.getByRole("link", { name: "Checks and timers" }));
    for (const line of LINES) await expect(main(page)).toContainText(line);
    const timers = page.getByRole("region", { name: "Timers" });
    await act(timers.locator("summary").filter({ hasText: "Start a timer" }));
    for (const [box, words] of [
      ["Timer name", "Eggs"],
      ["Minutes", "0"],
      ["Seconds", "1"],
    ]) {
      await timers.getByLabel(box, { exact: true }).focus();
      await page.keyboard.type(words);
    }
    await act(button(page, "Start timer"));
    await act(place(page, "Stock"));
    await expect(bar(page)).toContainText("Eggs is done");
    await looks(page, "6-timer");
    const stop = button(page, "Stop Eggs");
    // A press right after Stop came is for what was there before.
    await expect(async () => {
      if (await stop.count()) await act(stop);
      await expect(stop).toHaveCount(0, { timeout: 500 });
    }).toPass();
  });

  await test.step("it is finished", async () => {
    await act(bar(page).getByRole("link", { name: "Cooking Butter rice" }));
    await act(button(page, "Finish"));
    const more = button(page, "More leftovers of Butter rice");
    await act(more);
    await act(more);
    await expect(page.getByText(/^Goes to .* lunch$/)).toBeVisible();
    await looks(page, "7-finish");
    await act(button(page, "Done"));
    await expect(
      said(page, /^Saved\. 2 portions go to .* lunch/),
    ).toBeVisible();
    for (let again = 0; again < 2; again++) {
      const leftovers = page.locator("li").filter({
        has: page.locator("#day-" + dayFromNow(1)),
      });
      await expect(leftovers).toContainText("Leftovers, 2 portions");
      await expect(leftovers).toContainText("lunch");
      await page.reload();
    }
    await looks(page, "8-leftovers");
    await act(place(page, "Stock"));
    for (let again = 0; again < 2; again++) {
      await act(button(page, "Show 1 more with plenty left"));
      for (const row of ["Rice 300 g", "Butter Out", /^Onion.* Out$/])
        await expect(button(page, row)).toBeVisible();
      if (!again) await page.reload();
    }
    await looks(page, "9-stock");
    expect(await amounts(page)).toEqual([["300"], ["0"], ["0"]]);
  });
}

test.describe(() => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("the whole journey at 390 px, by touch", ({ page }) =>
    journey(page, tap));
});
test.describe(() => {
  test.use({ viewport: SCREENS.desktop });
  test("the whole journey at 1280 px, by keyboard", ({ page }) => {
    test.slow(); // About 300 presses of Tab, each with a look at the focus, take over 20 s in CI.
    return journey(page, async (control) => {
      await control.first().waitFor();
      const tag = await control.evaluate(({ tagName }) => tagName);
      if (tag !== "SUMMARY") {
        await byKeys(page, control);
        // A box takes Space, not Enter.
        if (tag === "INPUT") await page.keyboard.press("Space");
        return;
      }
      await expect(async () => {
        await page.keyboard.press("Tab");
        await expect(control).toBeFocused({ timeout: 50 });
      }).toPass();
      await expectFocusShown(control);
      await page.keyboard.press("Enter");
    });
  });
});

// --- Every page -----------------------------------------------------------------------------------

/** Those that only dev mode shows. */
const DEV =
  /^\/imports$|\/convert$|edit-text|import-text|\/export\?|^\/evaluations/;
/** Every page with something on it. */
async function filled(page: Page) {
  const pages = await addresses(page, async ({ soup, meal, cook }) => {
    await cookedUp(page, soup.id);
    await finished(
      page,
      await cook({ meal_id: meal.id, version: meal.version }),
    );
  });
  const [soup, meal] = pages.linked.map((path) => path.split("/")[2]);
  const dinner = await supper(page, "Green curry", {
    minutes: 25,
    needs: [["food:onion", "onion", "100"]],
    lines: ["2 sprigs of a herb nobody knows"],
  });
  await counted(page, "food:onion", "300");
  await plan(page, 0, { recipe_id: soup });
  await plan(page, 1, { recipe_id: dinner.id });
  await plan(page, 2, { meal_id: meal });
  await typed(page, "Tea");
  for (const mode of ["metric", "us"])
    await call(page, "POST", "/preferences/display", { mode });
  for (const baseline of ["library_recipe_scrapers", "platform_cards"])
    await call(page, "POST", "/evaluation-runs", {
      ...{ manifest_id: "p09", baseline },
    });
  // Cancelled at once, so it waits for no queue.
  const { run_id } = await call<{ run_id: string }>(
    page,
    "POST",
    "/evaluation-runs/live",
    {
      ...{ manifest_id: "p09", workflow: "structured-generation" },
      ...{ repetitions: 10, uncached: true, model_policy: "exact", model: "m" },
    },
  );
  await call(page, "POST", `/evaluation-runs/${run_id}/cancel`, {});
  return pages;
}
const words = async (page: Page) => page.locator("body").innerText();
/** What every page has to do, at the widths that belong to this one. */
async function check(page: Page, name: string, width: number) {
  const phone = width === SCREENS.phone.width;
  await expectNoSideways(page);
  await expectTouchable(page);
  await expectReadable(page);
  // An endless one too, such as that of what is still loading.
  expect(await moving(page), name).toBe(0);
  if (phone) {
    const large = await page.addStyleTag({
      content: "html { font-size: 200%; }",
    });
    await expectNoSideways(page);
    await large.evaluate((node: HTMLElement) => node.remove());
  } else {
    await page.setViewportSize({ width: 768, height: 1024 });
    await expectNoSideways(page);
    await page.setViewportSize(SCREENS.desktop);
  }
  // Turned or not, the page starts where it did.
  expect(await style(page.locator("body"), "paddingTop"), name).toBe("0px");
  await looks(page, "page" + name.replace(/[^a-z]+/g, "-"));
}
/** Every control after the one with the focus, by keyboard, each with its focus in sight. */
async function reach(page: Page, name: string) {
  for (let i = 0; i < 200; i++) {
    await page.keyboard.press("Tab");
    const unseen = await page.evaluate(() => {
      const now = document.activeElement!;
      if (now === document.body) return null;
      // A card shows it for its link, and a label for its box.
      const seen = [now, now.closest("li > [data-ui]"), now.closest("label")]
        .flatMap((each) => (each ? [each, ...each.children] : []))
        .some((part) => getComputedStyle(part).outlineStyle !== "none");
      return seen ? "" : now.outerHTML.slice(0, 200);
    });
    if (unseen === null) return;
    expect(unseen, name).toBe("");
  }
  throw new Error(name + " has no end by keyboard");
}
const IDS =
  /[0-9a-f]{8}-[0-9a-f]{4}|[0-9a-f]{16}|temp:|food:|\b[a-z]+_[a-z]+\b/;

for (const [device, viewport] of Object.entries(SCREENS))
  test.describe(`every page at ${viewport.width} px`, () => {
    test.use({ viewport, contextOptions: { reducedMotion: "reduce" } });
    for (const group of GROUPS)
      test(group, async ({ page }) => {
        test.slow();
        await register(page, { chef: true });
        const pages = (await filled(page)).groups[group];
        const dev = pages.filter(([address]) => DEV.test(address));
        const open = async ([address, shown]: Address, how: string) => {
          await page.goto(address);
          await expect(shown(page).first(), address).toBeVisible();
          await expect(page.getByText(/^(Loading|Looking)/)).toHaveCount(0);
          if (address === "/preferences")
            await page
              .getByLabel("Kind of choice")
              .selectOption("display.personal_units");
          await check(
            page,
            address.replace(/[0-9a-f-]{36}/g, "x") + how,
            viewport.width,
          );
          if (device === "desktop") await reach(page, address);
        };
        for (const entry of pages) {
          const [address] = entry;
          if (!dev.includes(entry)) await open(entry, "");
          else
            await open(
              [
                address,
                (on) => on.getByRole("link", { name: "Open Settings" }),
              ],
              "-chef",
            );
          if (dev.includes(entry))
            await expect(main(page)).toContainText(
              "This page is one of the technical tools, which show only in dev mode.",
            );
          // The name of the test's own cook has one.
          expect((await words(page)).replace(/fixture_\S+/g, "")).not.toMatch(
            IDS,
          );
        }
        if (!dev.length) return;
        await page.goto("/recipes");
        await devMode(page);
        for (const entry of dev) await open(entry, "");
      });

    test("no such page, and signing in", async ({ page }) => {
      await page.goto("/");
      const name = page.getByLabel("Username");
      await expect(name).toBeVisible();
      await check(page, "/sign-in", viewport.width);
      await reach(page, "signing in");
      await register(page, { chef: true });
      await page.goto("/nope");
      await expect(heading(page, "Page not found")).toBeVisible();
      await check(page, "/nope", viewport.width);
    });
  });

test("every route is in the list", async ({ signedInPage: page }) => {
  const { groups } = await addresses(page);
  // An address in the list, such as /recipes/:id/edit. What sends on is no page.
  const listed = Object.values(groups)
    .flat()
    .map(([address]) => address.split("?")[0]);
  const found: string[] = [];
  let parent = "";
  for (const row of readFileSync("src/platform/pages/Pages.tsx", "utf8").split(
    "\n",
  )) {
    if (row.includes("</Route>")) parent = "";
    if (!row.includes("<Route ")) continue;
    const path = /path="([^"]*)"/.exec(row)?.[1] ?? "";
    if (path === "*" || row.includes("<Navigate")) continue;
    const whole = [parent, path].filter(Boolean).join("/");
    if (!row.trimEnd().endsWith("/>")) parent = whole;
    // A last part with a question mark can be left out.
    found.push(whole.replace("?", ""));
    if (whole.endsWith("?")) found.push(whole.replace(/\/[^/]*$/, ""));
  }
  const fits = (route: string, address: string) =>
    new RegExp("^" + route.replace(/:\w+/g, "[^/]+") + "$").test(address);
  expect(found.length).toBeGreaterThan(30);
  expect(
    found.filter((route) => !listed.some((address) => fits(route, address))),
  ).toEqual([]);
  expect(listed).toHaveLength(35);
});

/** A dinner with 120 g of a sauce that stock can hold, and its meal. */
async function sauced(page: Page) {
  const food = await call<{ id: string }>(page, "POST", "/catalog/foods", {
    ...{ name: "Red sauce", form: "" },
  });
  await counted(page, food.id, "250");
  const sauce = await seed(page, {
    title: "Sauce",
    ingredients: [{ text: "Tomatoes" }],
    outputs: [
      {
        ...{ label: "Sauce", food_id: food.id },
        yield: { amount: "400", unit: "g" },
      },
    ],
  });
  const pasta = await seed(page, {
    title: "Pasta",
    ingredients: [{ text: "200 g rice" }],
    components: [
      {
        ...{ label: "Sauce", recipe_id: sauce.id, amount: "120", unit: "g" },
        revision_id: sauce.revision_id,
        output_id: sauce.document.outputs![0].id,
      },
    ],
  });
  const meal = await call<{ id: string }>(page, "POST", "/meals", {
    ...{ name: "Sunday", multiplier: "1", dishes: [dish(pasta)] },
  });
  return { meal, pasta };
}

test("the rebuilt panels", async ({ page }) => {
  test.slow();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await register(page);
  const { meal } = await sauced(page);
  const { source } = await sources(page);
  const steak = await seed(
    page,
    chain("Steak", [butter("10")], ["Sear the steak", "Baste it"]),
  );
  const writes: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (
      request.method() !== "GET" &&
      !/(preview|review|measurements)$/.test(pathname)
    )
      writes.push(request.method() + " " + pathname);
  });
  const checked = async (part: Locator, name: string) => {
    for (const viewport of Object.values(SCREENS)) {
      await page.setViewportSize(viewport);
      await check(page, "/panel/" + name, viewport.width);
    }
    for (const control of await part
      .locator("button, input, select, summary, a[href]")
      .filter({ visible: true })
      .all())
      await expect(control).toHaveAccessibleName(/\S/);
  };

  await page.goto("/meals/" + meal.id);
  await button(page, "Show totals").click();
  const linked = page.getByRole("region", {
    name: "Linked recipes in dish 1: Pasta",
  });
  const from = linked.getByLabel(/^From stock for/);
  const extra = linked.getByLabel(/^Extra to make for/);
  const keep = linked.getByRole("checkbox", { name: /^Plan to keep/ });
  await expect(keep).toBeDisabled();
  await expect(keep).toHaveAccessibleDescription(
    "First say how much extra to make.",
  );
  await expect(
    page.getByRole("region", { name: "Prepared stock" }),
  ).toContainText("250 g recorded · 120 g planned here · 130 g left");
  await from.fill("100");
  await extra.fill("50");
  await expect(keep).toBeEnabled();
  await keep.check();
  // Without an answer everything typed stays.
  await page.route("**/api/meals/preview", (route) => route.abort());
  await button(page, "Update totals").click();
  await expect(main(page).getByRole("alert")).toBeVisible();
  await page.unroute("**/api/meals/preview");
  await button(page, "Update totals").click();
  await expect(main(page).getByRole("alert")).toHaveCount(0);
  await expect(linked).toContainText("Stored 100 g");
  await expect(from).toHaveValue("100");
  await expect(extra).toHaveValue("50");
  await checked(main(page), "meal");

  await page.goto("/imports/" + source.id);
  for (const title of ["Tools", "First reading"])
    await page.locator("summary").filter({ hasText: title }).click();
  const local = page.getByRole("region", { name: "Local AI check" });
  await expect(local.getByRole("status").first()).toContainText(/Waiting|Run/);
  await button(page, "Edit Salt").click();
  await checked(main(page), "import");

  await page.goto("/recipes/" + steak.id);
  await page.getByRole("tab", { name: "Diagram" }).click();
  // A change of the width closes it.
  for (const viewport of Object.values(SCREENS)) {
    await page.setViewportSize(viewport);
    await button(page, /Convert quantity for/)
      .first()
      .click();
    const units = page.getByLabel("Quick display units");
    await expect(units).toBeFocused();
    await units.selectOption("metric");
    await check(page, "/panel/diagram", viewport.width);
    await expect(units).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(units).toHaveCount(0);
  }
  expect(writes).toEqual([]);
});

// --- Small touches --------------------------------------------------------------------------------

const boxOf = async (control: Locator) => (await control.boundingBox())!;
/** Where the edges of these are on the screen. */
const places = (all: Locator) =>
  all.evaluateAll((nodes) =>
    nodes.map((node) => {
      const { left, top, width, height } = node.getBoundingClientRect();
      return [left, top, width, height].map((edge) => Math.round(edge * 10));
    }),
  );
const style = (control: Locator, name: "scale" | "rotate" | "translate") =>
  control.evaluate((node, name) => getComputedStyle(node)[name], name);
/** How long the change of a style takes, in milliseconds. */
const lasts = (control: Locator, property: string) =>
  control.evaluate((node, property) => {
    const { transitionProperty, transitionDuration } = getComputedStyle(node);
    const names = transitionProperty.split(", ");
    const times = transitionDuration.split(", ");
    const at = Math.max(names.indexOf(property), names.indexOf("all"));
    return at < 0 ? 0 : parseFloat(times[at % times.length]) * 1000;
  }, property);

test.describe("under a mouse", () => {
  test.use({ viewport: SCREENS.desktop });

  test("cards, buttons and dishes", async ({ page }) => {
    await register(page, { chef: true });
    for (const title of ["Green curry", "Rice soup", "Pea soup"])
      await supper(page, title, { minutes: 20 });
    await plan(page, 0, {
      recipe_id: (await supper(page, "Bread")).id,
    });
    await page.goto("/recipes");
    const item = page.getByRole("listitem").filter({ hasText: "Rice soup" });
    const card = item.locator("[data-opens]");
    const drawing = item.locator(".turns");
    await expect(card).toBeVisible();
    const others = page
      .getByRole("listitem")
      .filter({ hasNotText: "Rice soup" })
      .locator("[data-opens]");
    const before = await places(others);
    const { x, y, width, height } = await boxOf(card);

    // Its lowest pixel, which the card leaves as it rises.
    await page.mouse.move(x + width / 2, y + height - 0.5);
    await expect.poll(() => style(card, "translate")).toBe("0px -4px");
    expect(await lasts(card, "translate")).toBe(150);
    await expect.poll(() => moving(page)).toBe(0);
    expect(await style(card, "translate")).toBe("0px -4px");
    expect((await boxOf(card)).y).toBeCloseTo(y - 4, 0);
    expect(await style(drawing, "rotate")).toBe("6deg");
    expect(await lasts(drawing, "rotate")).toBe(260);
    expect(await places(others)).toEqual(before);
    await looks(page, "touch-card");
    await page.mouse.move(1, 1);
    await expect.poll(() => style(card, "translate")).toMatch(/^(none|0px)$/);
    await expect.poll(() => style(drawing, "rotate")).toMatch(/^(none|0deg)$/);

    // A press shrinks a button, and its edge is still the button.
    const more = button(page, "New recipe");
    const at = await boxOf(more);
    await page.mouse.move(at.x + 1, at.y + at.height / 2);
    await page.mouse.down();
    await expect.poll(() => style(more, "scale")).toBe("0.95");
    await expect.poll(() => moving(page)).toBe(0);
    await looks(page, "touch-press");
    await page.mouse.up();
    await expect(page).toHaveURL("/recipes/new");
    // A click while a card is still on its way up.
    await page.goBack();
    await card.click({ position: { x: width / 2, y: height - 1 } });
    await expect(heading(page, "Rice soup").first()).toBeVisible();

    await page.goto("/meals");
    const plans = page.getByRole("list", { name: "Planned today" });
    const dish = plans.locator(".turns");
    // They stand above the week, and come after it.
    const ideas = page.getByRole("region", { name: "Ideas for tonight" });
    await expect(ideas).toBeVisible();
    await plans.getByText("Bread").hover();
    await expect.poll(() => style(dish, "rotate")).toBe("6deg");
    await ideas.getByRole("heading", { level: 2 }).first().hover();
    await expect
      .poll(() => style(ideas.locator(".turns").first(), "rotate"))
      .toBe("6deg");
    await looks(page, "touch-idea");
    const small = page
      .getByRole("list", { name: "All ideas" })
      .getByRole("button")
      .last();
    await small.hover();
    await expect
      .poll(() => style(small.locator(".turns"), "rotate"))
      .toBe("6deg");
  });

  test("a late reply under a raised card or a pressed button", async ({
    page,
  }) => {
    await register(page, { chef: true });
    for (const title of ["Green curry", "Rice soup", "Pea soup"])
      await supper(page, title);
    let links: object[] = [READING];
    await page.route("**/api/imports/links", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ json: { links } })
        : route.fallback(),
    );
    await page.goto("/recipes");
    const card = page
      .getByRole("listitem")
      .filter({ hasText: "Rice soup" })
      .locator("[data-opens]");
    const link = recipe(page, "Rice soup");
    await expect(card).toBeVisible();
    // It is used, so the page keeps it where it is.
    await link.focus();
    const rest = (await boxOf(card)).y;
    await card.hover();
    await expect.poll(() => style(card, "translate")).not.toBe("none");
    links = [READING, { ...READING, link_id: "two", site: "b.example" }];
    const row = page.getByRole("group", { name: /^Reading/ });
    await expect(row).toHaveCount(2);
    await page.mouse.move(1, 1);
    await expect.poll(() => style(card, "translate")).toMatch(/^(none|0px)$/);
    await expect.poll(() => moving(page)).toBe(2);
    expect(Math.abs((await boxOf(card)).y - rest)).toBeLessThanOrEqual(1);

    // The same for a button that is held down.
    const cancel = button(page, "Cancel: example.com");
    const held = (await boxOf(cancel)).y;
    await cancel.hover();
    await page.mouse.down();
    await expect.poll(() => style(cancel, "scale")).toBe("0.95");
    links = [{ ...READING, link_id: "three", site: "c.example" }, ...links];
    await page.waitForResponse("**/api/imports/links");
    await page.waitForResponse("**/api/imports/links");
    await page.mouse.move(1, 1);
    await page.mouse.up();
    await expect(row).toHaveCount(3);
    await expect.poll(() => style(cancel, "scale")).toMatch(/^(none|1)$/);
    await expect
      .poll(async () => Math.abs((await boxOf(cancel)).y - held))
      .toBeLessThanOrEqual(1);
  });
});
const READING = {
  ...{ link_id: "one", job_id: "j", stage: "reading", state: "submitted" },
  ...{ done: false, title: null, cancelling: false, problem: null },
  ...{ reason: null, retries_left: 3, fallback: null, import_id: null },
  ...{ recipe_id: null, doubt_count: null, review_reasons: null },
  ...{ matches: [], matches_truncated: false, site: "example.com" },
  started_at: "2026-12-24T10:00:00Z",
};

test("the pot of an import", async ({ page }) => {
  await register(page, { chef: true });
  const pot = page.locator("[data-pot]");
  let answer = () => undefined as void;
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/imports/links", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  await paste(page, "https://kitchen.example/rice?slow");
  // While the link is sent, and while it waits or is read. The words say it too.
  const card = page.getByRole("region", { name: "Imports" });
  await expect(card).toContainText("Sending");
  await expect(pot).toHaveAttribute("data-pot", "simmer");
  await expect.poll(() => moving(page)).toBe(1);
  await expect(pot).toHaveAttribute("aria-hidden", "true");
  expect(
    await pot.evaluate((node) => getComputedStyle(node).pointerEvents),
  ).toBe("none");
  await looks(page, "touch-simmer");
  await page.setViewportSize(SCREENS.phone);
  await looks(page, "touch-simmer");
  answer();
  await expect(card).toContainText(/Waiting to read|Reading/);
  await expect(pot).toHaveAttribute("data-pot", "simmer");
  // The device asks for less motion.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(() => moving(page)).toBe(0);
  await expect(pot).toHaveAttribute("data-pot", "simmer");
  await expect(card).toContainText("Butter rice is saved");
  await expect(pot).toHaveCount(0);
});

test("the pot of a timer", async ({ page }) => {
  await register(page, { chef: true });
  const { id } = await supper(page, "Rice soup");
  const cook = await call<{ id: string }>(page, "POST", "/cook-sessions", {
    recipe_id: id,
  });
  const start = async (label: string, duration_seconds: number) => {
    const url = "/cook-sessions/" + cook.id;
    const { version } = await call<{ version: number }>(page, "GET", url);
    const body = { version, label, duration_seconds, step: null };
    await call(page, "POST", url + "/timers", body);
  };
  await start("Potatoes", 600);
  // Runs before the app does, and notes each lid that pops.
  await page.addInitScript(() => {
    const popped: number[] = [];
    Object.assign(window, { popped });
    addEventListener("animationstart", (event) => {
      if (event.animationName !== "pop") return;
      const { effect } = (event.target as Element).getAnimations()[0];
      popped.push(Number(effect!.getComputedTiming().endTime));
      if (!sessionStorage.getItem("hold")) return;
      const [pop] = (event.target as Element).getAnimations();
      pop.pause();
      pop.currentTime = 300;
    });
  });
  const popped = () =>
    page.evaluate(() => (window as unknown as { popped: number[] }).popped);
  await page.goto("/stock");
  // A running timer gives way under a press too.
  const timer = bar(page).getByRole("button", { name: /^Potatoes/ });
  await timer.hover();
  await page.mouse.down();
  await expect.poll(() => style(timer, "scale")).toBe("0.95");
  await page.mouse.up();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  await start("Eggs", 8);
  // The bar has it before it ends.
  await page.reload();
  await expect(bar(page).getByRole("button", { name: /^Eggs/ })).toBeVisible();
  const pot = bar(page).locator("[data-pot]");
  await expect(bar(page)).toContainText("Eggs is done", { timeout: 15_000 });
  await expect.poll(popped).toEqual([600]);
  await expect(pot).toHaveAttribute("data-pot", "still");
  await expect(pot).toHaveAttribute("aria-hidden", "true");
  await place(page, "Shopping").click();
  await expect(heading(page, "Shopping")).toBeVisible();
  await expect(pot).toBeVisible();
  expect(await popped()).toEqual([600]);
  await page.reload();
  await expect(pot).toHaveAttribute("data-pot", "still");
  expect(await popped()).toEqual([]);
  const stop = button(page, "Stop Eggs");
  await stop.hover();
  await page.mouse.down();
  await expect.poll(() => style(stop, "scale")).toBe("0.95");
  await page.mouse.move(1, 1);
  await page.mouse.up();

  // Held in its middle for the pictures.
  await page.evaluate(() => sessionStorage.setItem("hold", "yes"));
  await start("Rice", 5);
  await page.reload();
  await expect(bar(page)).toContainText("Rice is done", { timeout: 15_000 });
  await expect.poll(popped).toEqual([600]);
  for (const viewport of Object.values(SCREENS)) {
    await page.setViewportSize(viewport);
    await looks(page, "touch-pop");
  }
  // Large text on a phone leaves room for both.
  await page.setViewportSize(SCREENS.phone);
  await page.addStyleTag({ content: "html { font-size: 200%; }" });
  await button(page, "Stop Eggs").click();
  await expect(bar(page)).not.toContainText("Eggs");
  await expect(pot).toBeInViewport({ ratio: 1 });
  await expect(button(page, "Stop Rice")).toBeInViewport({ ratio: 0.9 });
  await looks(page, "touch-pop-large");
});

test.describe("by touch", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });

  test("a tap moves no card, and a full stop stays with its time", async ({
    page,
  }) => {
    await register(page, { chef: true });
    // Of each length, so that some end where the line does.
    const steps = Array.from({ length: 30 }, (_, i) => ({
      text: `Stir ${"m".repeat(i + 1)} for about 8 minutes${i % 2 ? ", then stop" : ""}.`,
    }));
    const { id } = await seed(page, { title: "Rice soup", steps });
    await page.goto("/recipes");
    const card = page
      .getByRole("listitem")
      .filter({ hasText: "Rice soup" })
      .locator("[data-opens]");
    // Held back, so that the page stays while the finger is off again.
    await page.route("**/api/recipes/*", () => {});
    expect(
      await page.evaluate(() => matchMedia("(hover: hover)").matches),
    ).toBe(false);
    await card.dispatchEvent("pointerover");
    await card.hover();
    expect(await style(card, "translate")).toBe("none");
    expect(await style(card.locator(".turns"), "rotate")).toBe("none");
    await page.unroute("**/api/recipes/*");

    await call(page, "POST", "/cook-sessions", { recipe_id: id });
    await page.goto("/recipes/" + id);
    const times = page
      .getByRole("region", { name: "Steps" })
      .getByRole("button", { name: /^Start a timer/ });
    await expect(times).toHaveCount(30);
    const apart = await times.evaluateAll((all) =>
      all.flatMap((time) => {
        const after = document.createRange();
        after.selectNodeContents(time.parentElement!);
        after.setStartAfter(time);
        const words = document.createRange();
        words.selectNodeContents(time);
        const mark = after.getBoundingClientRect();
        const last = [...words.getClientRects()].pop()!;
        const same = mark.top < last.bottom && mark.bottom > last.top;
        return /^[.,]$/.test(after.toString()) && same
          ? []
          : [time.closest("p")!.textContent];
      }),
    );
    expect(apart).toEqual([]);
    await looks(page, "full-stop");
  });
});

test("what is covered", async ({ page }) => {
  const shown = async (html: string) => {
    await page.setContent(
      `<style>* { margin: 0 } #it { display: block; width: 100px; height: 40px; background: #fff }
      .box { position: absolute; left: 100px; top: 100px; width: 200px; height: 100px; overflow: auto }
      .over { position: absolute; background: #000 }</style>${html}`,
    );
    return covered(page, "#it");
  };
  const inBox = (style: string) =>
    shown(
      `<div class="box"><div style="position:relative;width:400px;height:400px"><button id="it" style="position:absolute;${style}">A</button></div></div>`,
    );
  const under = (style: string) =>
    shown(
      `<div style="position:absolute;left:100px;top:100px"><button id="it">A</button></div><div class="over" style="${style}"></div>`,
    );
  expect(await inBox("left:0;top:0")).toBe(false);
  expect(await inBox("left:100px;top:60px")).toBe(false);
  expect(await inBox("left:0;top:-1px")).toBe(true);
  expect(await inBox("left:0;top:61px")).toBe(true);
  expect(await inBox("left:-1px;top:0")).toBe(true);
  expect(await inBox("left:101px;top:0")).toBe(true);
  // The border of the box is no part of what shows.
  const bordered = (top: number) =>
    shown(
      `<div class="box" style="border: 2px solid"><button id="it" style="margin-top:${top}px">A</button></div>`,
    );
  expect(await bordered(0)).toBe(false);
  expect(await bordered(-1)).toBe(true);
  expect(await under("left:0;top:0;width:100px;height:300px")).toBe(false);
  expect(await under("left:100px;top:139px;width:100px;height:9px")).toBe(true);
  expect(await under("left:100px;top:92px;width:100px;height:9px")).toBe(true);
  expect(await under("left:199px;top:100px;width:9px;height:40px")).toBe(true);
  expect(await under("left:140px;top:115px;width:7px;height:7px")).toBe(true);
  // A shade only dims, and what holds a fixed box does not cut it off.
  expect(
    await under(
      "left:0;top:0;width:500px;height:500px;background:rgb(0 0 0 / .5)",
    ),
  ).toBe(false);
  expect(
    await shown(
      `<div class="box"><button id="it" style="position:fixed;left:0;top:0">A</button></div>`,
    ),
  ).toBe(false);
});
