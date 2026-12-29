import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import {
  expect,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import { button, butter, call, chain, press, seed, tabTo } from "./dinners";
import {
  inWebKit,
  linksInEditor,
  devMode,
  openLibrary,
  place,
  register,
  SCREENS,
  settings,
  signOut,
  storedText,
  tabToken,
  tap,
  test,
} from "./fixtures";
import { recipeLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

type Mode = { version: number; mode: "chef" | "dev" };
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true });
const group = (page: Page, name: string) =>
  page.getByRole("group", { name, exact: true });
const box = (page: Page) => page.getByRole("checkbox", { name: "Dev mode" });
const dinner = (page: Page) => page.getByLabel("We eat at");
const save = (page: Page) => button(page, "Save dinner time");
const devOnly = (page: Page) => page.getByText(/show only in dev mode/);
const modeOf = (page: Page) =>
  call<Mode>(page, "GET", "/preferences/interface");
const at = (page: Page) => new URL(page.url()).pathname;

async function enter(page: Page, name: string, asNew = false) {
  await page.goto("/");
  await page.getByLabel("Username").fill(name);
  await page.getByLabel("Password").fill("password123");
  if (asNew) await page.getByLabel("Registration code").fill("p01-fixture");
  await button(page, asNew ? "Register" : "Sign in").click();
  await expect(button(page, "New recipe")).toBeVisible();
}
/** Another device of the same person. */
async function secondDevice(browser: Browser, name: string) {
  const page = await (await browser.newContext()).newPage();
  // Or a change on the first device could still get into this read.
  const known = page.waitForResponse("**/api/preferences/interface");
  await enter(page, name);
  await known;
  return page;
}
const joinCode = () =>
  randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase();
/** Someone else of this household, on a device of their own. */
async function housemate(browser: Browser, page: Page) {
  const code = joinCode();
  await call(page, "POST", "/join-codes", { code });
  const other = await (await browser.newContext()).newPage();
  await other.goto("/");
  await other.getByLabel("Username").fill("bob_" + randomUUID());
  await other.getByLabel("Password").fill("password123");
  await other.getByLabel("Join code").fill(code);
  await button(other, "Register").click();
  await expect(button(other, "New recipe")).toBeVisible();
  return other;
}
/** A recipe with a whole diagram, and one whose diagram is not finished. */
async function recipes(page: Page) {
  const document = chain("Soup", [butter("50")], ["Melt", "Stir"]);
  const soup = await seed(page, document);
  const draft = await seed(page, {
    ...document,
    title: "Stew",
    engineering: { ...document.engineering, complete: false },
  });
  return { soup, draft };
}

type Tool = [name: string, address: string, shown: (page: Page) => Locator];
const CASE_TOOLS: Tool[] = [
  ["Export cases", "/evaluations/export"],
  ["Import cases", "/evaluations/import"],
  ["Training examples", "/evaluations/training"],
  ["Challenge cases", "/evaluations/challenges"],
].map(([name, address]) => [name, address, (on) => heading(on, name)]);
const toolsOf = (recipe: string): Tool[] => [
  ...CASE_TOOLS,
  ["Evaluation runs", "/evaluations", (on) => heading(on, "Evaluation runs")],
  [
    "Compare two models",
    "/evaluations/compare",
    (on) => heading(on, "Compare two models"),
  ],
  [
    "Import text",
    "/recipes/import-text",
    (on) => on.getByLabel("Recipe YAML document"),
  ],
  [
    "Edit as text",
    `/recipes/${recipe}/edit-text`,
    (on) => on.getByLabel("Recipe YAML document"),
  ],
  [
    "Export a recipe",
    `/recipes/${recipe}/export`,
    (on) => on.getByText("title: Soup"),
  ],
  [
    "Convert a recipe",
    `/recipes/${recipe}/convert`,
    (on) => heading(on, "Convert Soup"),
  ],
];

/** Every way into a tool that a page has, with what stays beside it. */
async function waysIn(page: Page, soup: string, draft: string, dev: boolean) {
  const count = dev ? 1 : 0;
  await page.goto("/recipes");
  await expect(
    page.getByRole("link", { name: "Soup", exact: true }),
  ).toBeVisible();
  await expect(button(page, "Evaluation runs")).toHaveCount(count);
  await expect(page.getByText("⋯ Advanced import")).toHaveCount(count);
  await page.goto("/recipes/" + soup);
  await recipeLoaded(page);
  await button(page, "More actions").click();
  await expect(page.getByRole("menuitem", { name: "History" })).toBeVisible();
  for (const name of [
    ...["Convert to engineering", "Prompt exchange", "Edit YAML / JSON"],
    ...["Export YAML", "Export JSON"],
  ])
    await expect(page.getByRole("menuitem", { name })).toHaveCount(count);
  await page.goto("/recipes/" + draft);
  await recipeLoaded(page);
  await page.getByRole("tab", { name: "Diagram" }).click();
  await expect(page.getByRole("link", { name: /^Repair the/ })).toHaveCount(
    count,
  );
  await expect(page.getByText(/It can be repaired in dev mode/)).toHaveCount(
    1 - count,
  );
  await page.goto(`/recipes/${soup}/edit`);
  await expect(page.getByLabel("Title")).toHaveValue("Soup");
  await expect(heading(page, "Edit connections")).toHaveCount(count);
  await expect(button(page, "Promote a group")).toHaveCount(count);
  await expect(group(page, "Engineering actions")).toHaveCount(count);
  await expect(linksInEditor(page)).toBeVisible();
}

test("chef mode hides every technical tool", async ({ page }) => {
  await register(page, { chef: true });
  const { soup, draft } = await recipes(page);
  expect((await modeOf(page)).mode).toBe("chef");
  await waysIn(page, soup.id, draft.id, false);
});

test("dev mode shows each where it was, on a second device too", async ({
  page,
  browser,
}) => {
  const name = "dev_" + randomUUID();
  await enter(page, name, true);
  const { soup, draft } = await recipes(page);
  await settings(page).click();
  await box(page).click();
  await expect(page.getByText("Saved. Dev mode is on.")).toBeVisible();
  await waysIn(page, soup.id, draft.id, true);
  const other = await secondDevice(browser, name);
  await waysIn(other, soup.id, draft.id, true);
});

test("each technical address in chef mode", async ({ page }) => {
  await register(page, { chef: true });
  const { soup } = await recipes(page);
  const asked: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/"))
      asked.push(new URL(request.url()).pathname);
  });
  const everyPage = [
    "/api/cook-sessions",
    "/api/preferences/interface",
    // The number in the menu.
    "/api/shopping-list",
    // What every page inside a recipe reads.
    "/api/recipes/" + soup.id,
  ];
  for (const [name, address] of toolsOf(soup.id)) {
    asked.length = 0;
    await page.goto(address);
    await expect(devOnly(page)).toBeVisible();
    await expect(heading(page, name)).toBeVisible();
    await expect(page).toHaveTitle(name + " · Stockpot");
    await page.waitForLoadState("networkidle");
    expect(
      asked.filter((path) => !everyPage.includes(path)),
      address,
    ).toEqual([]);
  }
});

test("Back opens the tool once dev mode is on", async ({ page, browser }) => {
  await register(page, { chef: true });
  const { soup } = await recipes(page);
  for (const [, address, shown] of toolsOf(soup.id)) {
    await page.goto(address);
    await page.getByRole("link", { name: "Open Settings" }).click();
    await box(page).click();
    await expect(box(page)).toBeChecked();
    await page.goBack();
    await expect(shown(page).first(), address).toBeVisible();
    await settings(page).click();
    await box(page).click();
    await expect(box(page)).not.toBeChecked();
  }
  // A recipe of another household is not there, in either mode.
  const stranger = await (await browser.newContext()).newPage();
  await register(stranger, { chef: true });
  for (const dev of [false, true]) {
    if (dev) {
      await stranger.goto("/recipes");
      await devMode(stranger);
    }
    for (const [, address] of toolsOf(soup.id).slice(7)) {
      await stranger.goto(address);
      await expect(heading(stranger, "Page not found")).toBeVisible();
      await expect(devOnly(stranger)).toHaveCount(0);
    }
  }
});

test("Settings opens the tools in dev mode", async ({ signedInPage: page }) => {
  for (const [name, shown] of [
    ["Evaluation runs", heading(page, "Evaluation runs")],
    ["Compare two models", heading(page, "Compare two models")],
    ["Export cases", heading(page, "Export cases")],
    ["Import cases", heading(page, "Import cases")],
    ["Export training examples", heading(page, "Training examples")],
    ["Review challenge cases", heading(page, "Challenge cases")],
    ["Import YAML / JSON", page.getByLabel("Recipe YAML document")],
  ] as const) {
    await settings(page).click();
    await page.getByRole("link", { name }).click();
    await expect(shown).toBeVisible();
  }
});

test("a chef mode edit keeps the diagram", async ({ page }) => {
  await register(page);
  const { soup } = await recipes(page);
  type Saved = { number: number; document: { title: string } };
  const saved = () => call<Saved>(page, "GET", "/recipes/" + soup.id);
  const before = await saved();
  // A diagram edit that is left in dev mode.
  await page.goto(`/recipes/${soup.id}/edit`);
  const label = page
    .getByRole("group", { name: "Melt", exact: true })
    .getByRole("textbox", { name: "label", exact: true })
    .first();
  await label.fill("Brown");
  await expect.poll(() => storedText(page)).toContain("Brown");
  await settings(page).click();
  await box(page).click();
  await expect(box(page)).not.toBeChecked();
  expect(await saved()).toEqual(before);
  await page.goto(`/recipes/${soup.id}/edit`);
  await expect(heading(page, "Edit connections")).toHaveCount(0);
  await page.getByLabel("Title").fill("Soup 2");
  await button(page, "Save recipe").click();
  await expect(
    page.getByRole("heading", { name: "Soup 2", level: 1 }),
  ).toBeVisible();
  const after = await saved();
  const engineering = structuredClone(soup.document.engineering) as {
    actions: Array<{ label: string }>;
  };
  engineering.actions[0].label = "Brown";
  expect(after.document).toEqual({
    ...before.document,
    title: "Soup 2",
    engineering,
  });
});

test("a chef mode edit that no longer fits the diagram can be saved", async ({
  page,
}) => {
  await register(page, { chef: true });
  const { soup } = await recipes(page);
  type Saved = { document: { engineering: { complete: boolean } } };
  await page.goto(`/recipes/${soup.id}/edit`);
  await page.getByLabel("Ingredient 1").fill("250 g butter");
  await button(page, "Save recipe").click();
  const anyway = button(page, "Save with an unfinished diagram");
  await expect(anyway).toBeVisible();
  // Nothing was lost by the refusal, also after a reload.
  await page.reload();
  await expect(page.getByLabel("Ingredient 1")).toHaveValue("250 g butter");
  await button(page, "Save recipe").click();
  await expect(anyway).toBeVisible();
  // After another change it can fit again, so only the next save tells.
  await page.getByLabel("Title").fill("");
  await expect(anyway).toHaveCount(0);
  await button(page, "Save recipe").click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  await expect(anyway).toHaveCount(0);
  await page.getByLabel("Title").fill("Soup");
  await button(page, "Save recipe").click();
  await anyway.click();
  await expect(
    page.getByRole("heading", { name: "Soup", level: 1 }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Diagram" }).click();
  await expect(page.getByText(/It can be repaired in dev mode/)).toBeVisible();
  const saved = await call<Saved>(page, "GET", "/recipes/" + soup.id);
  expect(saved.document.engineering).toEqual({
    ...(soup.document.engineering as object),
    complete: false,
  });
});

test("Settings opens from every page", async ({ page }) => {
  await register(page, { chef: true });
  const { soup } = await recipes(page);
  const pages = [
    "/recipes",
    "/recipes/" + soup.id,
    `/recipes/${soup.id}/edit`,
    "/meals",
    "/shopping",
    "/stock",
    "/foods",
    "/imports",
    "/preferences",
    "/evaluations",
    "/nope",
  ];
  for (const viewport of Object.values(SCREENS)) {
    await page.setViewportSize(viewport);
    for (const address of pages) {
      await page.goto(address);
      await expect(button(page, "Sign out")).toHaveCount(0);
      await settings(page).click();
      await expect(heading(page, "Settings")).toBeVisible();
      await expect.poll(() => at(page)).toBe("/settings");
      await expect(settings(page)).toHaveAttribute("aria-current", "page");
      await expect(button(page, "Sign out")).toBeVisible();
    }
  }
});

test("the old addresses still work", async ({ page }) => {
  await register(page, { chef: true });
  await page.goto("/account");
  await expect(heading(page, "Settings")).toBeVisible();
  await expect.poll(() => at(page)).toBe("/settings");
  await page.getByRole("link", { name: "Open what the app learned" }).click();
  await expect(heading(page, "What the app learned")).toBeVisible();
  await expect.poll(() => at(page)).toBe("/preferences");
  await page.getByRole("link", { name: "Back to Settings" }).click();
  await expect(heading(page, "Settings")).toBeVisible();
});

test("passwords and join codes are not kept", async ({ page }) => {
  await register(page, { chef: true });
  const type = async () => {
    await page.getByLabel("Current password").fill("secret-one");
    await page.getByLabel(/^New password/).fill("secret-two");
    await button(page, "Make a join code").click();
    const shown = page.getByText(/^New join code/).getByRole("strong");
    return (await shown.textContent())!;
  };
  await settings(page).click();
  for (const leave of [
    () => page.reload(),
    async () => {
      await place(page, "Meals").click();
      await settings(page).click();
    },
  ]) {
    const code = await type();
    expect(await storedText(page)).not.toMatch(/secret/);
    await leave();
    await expect(heading(page, "Settings")).toBeVisible();
    await expect(page.getByText(/^Made by/).first()).toBeVisible();
    await expect(page.getByLabel("Current password")).toHaveValue("");
    await expect(page.getByLabel(/^New password/)).toHaveValue("");
    await expect(page.locator("body")).not.toContainText(code);
    const stored = await storedText(page);
    expect(stored).not.toContain(code);
    expect(stored).not.toContain(code.replaceAll("-", ""));
  }
});

test("two people change the dinner time at once", async ({ page, browser }) => {
  await register(page, { chef: true });
  const other = await housemate(browser, page);
  for (const person of [page, other]) {
    await settings(person).click();
    await expect(dinner(person)).toHaveValue("18:30");
  }
  await dinner(page).fill("19:15");
  await save(page).click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  await dinner(other).fill("18:00");
  await save(other).click();
  const both = async () => {
    await expect(other.getByText(/^Someone changed it to 7:15/)).toBeVisible();
    await expect(dinner(other)).toHaveValue("18:00");
  };
  await both();
  await other.reload();
  await both();
  // Taking it leaves nothing typed.
  await button(other, /^Use 7:15/).click();
  await expect(dinner(other)).toHaveValue("19:15");
  await other.reload();
  await expect(dinner(other)).toHaveValue("19:15");
  await expect(other.getByText(/^Someone changed it/)).toHaveCount(0);
  // Or theirs is saved after all.
  await dinner(page).fill("20:00");
  await save(page).click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  await dinner(other).fill("18:00");
  await save(other).click();
  await expect(other.getByText(/^Someone changed it to 8:00/)).toBeVisible();
  await save(other).click();
  await expect(other.getByText("Saved.", { exact: true })).toBeVisible();
  await page.reload();
  await expect(dinner(page)).toHaveValue("18:00");
});

test("a lost reply and a reload", async ({ page }) => {
  await register(page, { chef: true });
  await settings(page).click();
  const household = "**/api/preferences/household";
  await page.route(household, async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    await route.fetch();
    await route.abort();
  });
  await dinner(page).fill("19:15");
  await save(page).click();
  await expect(page.getByText(/does not know whether/)).toBeVisible();
  await page.unroute(household);
  await page.reload();
  await expect(dinner(page)).toHaveValue("19:15");
  await expect(page.getByText(/Someone changed|does not know/)).toHaveCount(0);
  expect(await call(page, "GET", "/preferences/household")).toMatchObject({
    version: 1,
    dinner_at: "19:15",
  });
});

test("an open tab follows after a reload", async ({
  page,
  context,
  browser,
}) => {
  const name = "tabs_" + randomUUID();
  await enter(page, name, true);
  const tab = await context.newPage();
  await tab.goto("/recipes");
  await expect(button(tab, "New recipe")).toBeVisible();
  const other = await secondDevice(browser, name);
  await settings(page).click();
  await box(page).click();
  await expect(box(page)).toBeChecked();
  await tab.reload();
  await expect(button(tab, "Evaluation runs")).toBeVisible();
  // Settings asks again without one.
  await expect(button(other, "Evaluation runs")).toHaveCount(0);
  await settings(other).click();
  await expect(box(other)).toBeChecked();
  await openLibrary(other);
  await expect(button(other, "Evaluation runs")).toBeVisible();
});

/** Holds the mode back until the test lets it go. */
async function holdMode(page: Page) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/preferences/interface", async (route) => {
    await gate;
    await route.continue().catch(() => {});
  });
  return async () => {
    const answered = page.waitForResponse("**/api/preferences/interface");
    release();
    await answered;
    await page.unroute("**/api/preferences/interface");
  };
}
/** Lets the page draw `count` times. */
const frames = (page: Page, count: number) =>
  page.evaluate(async (left) => {
    while (left--) await new Promise((done) => requestAnimationFrame(done));
  }, count);
const LATE = [
  // Its tools come last, so it waits for nothing.
  ["Recipes", "/recipes", null, "Soup", "Evaluation runs"],
  // Its tools are in the “…” menu.
  ["a recipe", "/recipes/ID", "The buttons appear when", "Cook", "Export YAML"],
  [
    "the editor",
    "/recipes/ID/edit",
    "Loading the editor…",
    "Cancel",
    "Promote a group",
  ],
] as const;
/** Opens the “…” menu of a recipe, sees whether it has a tool, and closes it. */
async function expectInMenu(page: Page, tool: string, count: 0 | 1) {
  const menu = button(page, "More actions");
  await menu.click();
  await expect(page.getByRole("menuitem", { name: "History" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: tool })).toHaveCount(count);
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
}
for (const [name, path, waits, control, tool] of LATE)
  for (const pressed of [false, true])
    test(`a late mode moves no control · ${name}, ${pressed ? "pressed" : "last used"}`, async ({
      signedInPage: page,
    }) => {
      // A recipe card under the pointer lifts, which is not what is measured.
      await page.emulateMedia({ reducedMotion: "reduce" });
      const { soup } = await recipes(page);
      const address = path.replace("ID", soup.id);
      const expectTool = (count: 0 | 1) =>
        path === "/recipes/ID"
          ? expectInMenu(page, tool, count)
          : expect(button(page, tool)).toHaveCount(count);
      // In time: the control comes together with the tools.
      let release = await holdMode(page);
      await page.goto(address);
      if (waits) {
        await expect(page.getByText(waits)).toBeVisible();
        await expect(button(page, control)).toBeHidden();
      } else await expect(button(page, control)).toBeVisible();
      await release();
      await expect(button(page, control)).toBeVisible();
      await expectTool(1);
      // Later than two seconds: the page shows without the tools.
      release = await holdMode(page);
      await page.reload();
      const used = button(page, control);
      await expect(used).toBeVisible();
      if (path === "/recipes/ID") await recipeLoaded(page);
      await expectTool(0);
      const place = async () => Math.round((await used.boundingBox())!.y);
      // Until everything that is not held back is drawn.
      await expect(async () => {
        const first = await place();
        await frames(page, 20);
        expect(await place()).toBe(first);
      }).toPass();
      if (pressed) {
        await used.hover();
        const before = await place();
        await page.mouse.down();
        await release();
        await frames(page, 2);
        expect(await place()).toBe(before);
        await page.mouse.up();
        // Cook has become Finish on the same page, and the others leave the page.
        await expect(used).toHaveCount(0);
        if (control === "Cook")
          await expect(button(page, "Finish")).toBeVisible();
      } else {
        await used.focus();
        const before = await place();
        await release();
        await frames(page, 2);
        expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(1);
        await expect(used).toBeFocused();
        await expectTool(1);
        expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(1);
      }
    });

test("a late mode moves no control · what the app learned", async ({
  signedInPage: page,
}) => {
  const choice = { capability: "food.choice", subject: "food:onion" };
  const value = "food:yellow-onion";
  await call(page, "POST", "/learning/override", { ...choice, value });
  const release = await holdMode(page);
  await page.goto("/preferences");
  await expect(page.getByText("Loading what the app learned…")).toBeVisible();
  const used = button(page, "Delete Onion");
  await expect(used).toBeVisible();
  await used.focus();
  const before = (await used.boundingBox())!.y;
  await release();
  // It has a line of its own above the button.
  await expect(page.getByText(/^food:onion = food:yellow-onion/)).toBeVisible();
  const after = (await used.boundingBox())!.y;
  expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
  await expect(used).toBeFocused();
});

test("signing out clears drafts and a typed dinner time", async ({ page }) => {
  await register(page, { chef: true });
  await page.goto("/recipes/new");
  await page.getByLabel("Title").fill("Private soup");
  await settings(page).click();
  await dinner(page).fill("21:45");
  await expect.poll(() => storedText(page)).toContain("Private soup");
  await expect.poll(() => storedText(page)).toContain("21:45");
  await signOut(page);
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(await storedText(page)).toBe("{}{}");
});

test("the next person starts in their own mode", async ({ page }) => {
  const [alice, bob] = ["alice_" + randomUUID(), "bob_" + randomUUID()];
  await enter(page, alice, true);
  await devMode(page);
  await expect(button(page, "Evaluation runs")).toBeVisible();
  await signOut(page);
  await enter(page, bob, true);
  await expect.poll(() => at(page)).toBe("/recipes");
  await expect(button(page, "Evaluation runs")).toHaveCount(0);
  await signOut(page);
  await enter(page, alice);
  await expect(button(page, "Evaluation runs")).toBeVisible();
});

test("signing out offline", async ({ page, context }) => {
  await register(page, { chef: true });
  await settings(page).click();
  await expect(box(page)).toBeVisible();
  await context.setOffline(true);
  await button(page, "Sign out").click();
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(await tabToken(page)).toBeNull();
  await expect(page.getByRole("alert")).toContainText("could not be confirmed");
});

/** The pages of this ticket for someone in chef mode who changed a few things. */
const PAGES = ["sign in", "Settings", "what it learned", "dev mode"] as const;
async function pagesOf(page: Page, name: (typeof PAGES)[number]) {
  if (name === "sign in") {
    await page.goto("/");
    await expect(page.getByLabel("Registration code")).toBeVisible();
    return;
  }
  await register(page, { chef: true });
  if (name === "dev mode") {
    await page.goto("/evaluations");
    await expect(devOnly(page)).toBeVisible();
    return;
  }
  if (name === "Settings") {
    await call(page, "POST", "/join-codes", { code: joinCode() });
    await settings(page).click();
    await expect(dinner(page)).toBeVisible();
    await expect(box(page)).toBeVisible();
    await expect(button(page, /^Cancel code made by/)).toBeVisible();
    return;
  }
  await call(page, "POST", "/learning/override", {
    capability: "food.choice",
    subject: "food:onion",
    value: "food:yellow-onion",
  });
  await page.goto("/preferences");
  await button(page, "Change Onion").click();
  await expect(page.getByLabel("Use this")).toBeVisible();
}
const background = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const steps = (page: Page) =>
  page.locator("a, button, input, select").filter({ visible: true });

// One page for all of it, because making it takes longer than a look at it.
for (const name of PAGES)
  test(`each look · ${name}`, async ({ page }) => {
    await page.setViewportSize(SCREENS.phone);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await pagesOf(page, name);
    for (const [device, viewport] of Object.entries(SCREENS))
      await test.step(`contrast, focus, names and target sizes · ${device}`, async () => {
        await page.setViewportSize(viewport);
        await expectReadable(page);
        await expectTouchable(page);
        for (const control of await steps(page).all()) {
          await expect(control).toHaveAccessibleName(/\S/);
          if (await control.isEnabled()) await tabTo(page, control);
        }
        mkdirSync("shots/u03b", { recursive: true });
        const path = (scheme: string) =>
          `shots/u03b/after-${name.replaceAll(" ", "-")}${scheme}-${viewport.width}.png`;
        await page.screenshot({ path: path(""), fullPage: true });
        await page.emulateMedia({ colorScheme: "dark" });
        await page.screenshot({ path: path("-dark"), fullPage: true });
        await page.emulateMedia({ colorScheme: "light" });
      });
    await test.step("nothing moves with reduced motion", async () => {
      for (const control of await steps(page).all()) {
        await control.hover({ force: true });
        expect(await page.evaluate(() => document.getAnimations().length)).toBe(
          0,
        );
      }
    });
    await test.step("the pages follow the device", async () => {
      await expect.poll(() => background(page)).toBe("rgb(255, 255, 255)");
      await page.emulateMedia({ colorScheme: "dark" });
      await expect.poll(() => background(page)).toBe("rgb(27, 18, 12)");
      await page.emulateMedia({ colorScheme: "light" });
    });
    await test.step("does not scroll sideways", async () => {
      for (const width of [390, 768, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        await expectNoSideways(page);
      }
      await page.setViewportSize(SCREENS.phone);
      await page.addStyleTag({ content: "html { font-size: 200%; }" });
      await expectNoSideways(page);
    });
  });

test("no ID on any page of this ticket in chef mode", async ({ page }) => {
  await pagesOf(page, "Settings");
  const technical =
    /[0-9a-f]{8}-?[0-9a-f]{4}|[0-9a-f]{32}|food:|category:|\["|personal\.units|_|\bversion\b|capability|confidence/i;
  const words = async () => {
    // The name of this test's person has an ID in it.
    const text = await page.locator("main").innerText();
    return text.replace(/fixture_[0-9a-f-]+/g, "alice");
  };
  expect(await words()).not.toMatch(technical);
  const choose = (capability: string, subject: string, value: string) =>
    call(page, "POST", "/learning/override", { capability, subject, value });
  await choose("food.choice", "food:onion", "food:yellow-onion");
  await choose("stock.tracking", "category:produce", "presence");
  await choose("purchase.size", 'purchase:["food:onion","kg","",""]', "5");
  await call(page, "POST", "/preferences/display", { mode: "metric" });
  await page.goto("/preferences");
  for (const [kind, shown] of [
    ["Which food you use", "Yellow onion"],
    ["How stock is counted", "only whether there is some"],
    ["Pack sizes", "5 kg"],
    ["Units you read", "metric"],
  ]) {
    await page.getByLabel("Kind of choice").selectOption(kind);
    await expect(page.getByText(shown).first()).toBeVisible();
    expect(await words(), kind).not.toMatch(technical);
  }
  await page.goto("/evaluations");
  await expect(devOnly(page)).toBeVisible();
  expect(await words()).not.toMatch(technical);
});

const EVENING = "0715PM";
/** Signing in, joining, the dinner time, dev mode and signing out, with one way of pressing. */
async function journey(
  browser: Browser,
  page: Page,
  act: (page: Page, control: Locator) => Promise<void>,
  type: (page: Page, field: Locator, words: string) => Promise<void>,
) {
  await register(page, { chef: true });
  await act(page, settings(page));
  await act(page, button(page, "Make a join code"));
  const shown = page.getByText(/^New join code/).getByRole("strong");
  const code = (await shown.textContent())!;
  const other = await (
    await browser.newContext({
      viewport: page.viewportSize(),
      hasTouch: true,
    })
  ).newPage();
  const bob = "bob_" + randomUUID();
  const identify = async () => {
    await type(other, other.getByLabel("Username"), bob);
    await type(other, other.getByLabel("Password"), "password123");
  };
  await other.goto("/");
  await expect(other.getByLabel("Registration code")).toBeVisible();
  await identify();
  await type(other, other.getByLabel("Join code"), code);
  await act(other, button(other, "Register"));
  await expect(button(other, "New recipe")).toBeVisible();
  await act(other, settings(other));
  await expect(dinner(other)).toHaveValue("18:30");
  await type(other, dinner(other), EVENING);
  await expect(dinner(other)).toHaveValue("19:15");
  await act(other, save(other));
  await expect(other.getByText("Saved.", { exact: true })).toBeVisible();
  if (act === byKey) {
    await tabTo(other, box(other));
    await other.keyboard.press("Space");
  } else await act(other, box(other));
  await expect(box(other)).toBeChecked();
  await act(other, button(other, "Sign out"));
  await identify();
  await act(other, button(other, "Sign in"));
  await expect(button(other, "Evaluation runs")).toBeVisible();
}
const byKey = press;

test("by keyboard", async ({ browser, page }) => {
  await journey(browser, page, byKey, async (on, field, words) => {
    await tabTo(on, field);
    // This WebKit takes no typed parts of a time, also on an empty page.
    if (words === EVENING && inWebKit(on)) await field.fill("19:15");
    else await on.keyboard.type(words);
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("by touch at 390 px", async ({ browser, page }) => {
    await journey(
      browser,
      page,
      (_, control) => tap(control),
      async (on, field, words) => {
        await field.tap();
        // A phone picks a time with its own wheel.
        if (words === EVENING) await field.fill("19:15");
        else await on.keyboard.type(words);
      },
    );
  });
});
