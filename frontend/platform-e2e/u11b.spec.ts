import { mkdirSync } from "node:fs";
import { expect, type Locator, type Page } from "@playwright/test";
import {
  action,
  call,
  dish,
  guidedCooking,
  make,
  plan,
  press,
  recipe,
  type Seeded,
} from "./cooking";
import { register, SCREENS, signOut, tap, test } from "./fixtures";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import { recipeLoaded } from "./loaded";
import { housemate, said } from "./shopping";

// “Finish together” as a cook in chef mode meets it. The server runs on the real clock, so a time
// to be ready by lies in 2099, or two hours from now where the minutes count.
test.use({ timezoneId: "America/New_York" });

const RICE = recipe(
  "Rice",
  action("boil", "5", "30"),
  action("fluff", "5", "0", ["boil"]),
);
const SALAD = recipe("Salad", action("chop", "10", "0"));
const DRESSED = recipe("Salad", {
  ...action("dress", undefined, "0"),
  cue: "Until it glistens",
});
const bake = (title: string, temperature: string) =>
  recipe(
    title,
    action("bake", "0", "20", [], { equipment: "Oven", temperature }),
  );
const OVENS = [bake("Pie", "180 °C"), bake("Roast", "220 °C")];

type Task = { label: string; start_at: string | null };
type Cook = {
  id: string;
  version: number;
  schedule: { ready_by_at: string | null; tasks: Task[] } | null;
};
type Meal = { id: string; version: number };

const button = (page: Page | Locator, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
const title = (page: Page) =>
  page.getByRole("heading", { name: "Finish together" });
const panel = (page: Page) => page.getByRole("region", { name: "Now cooking" });
const readyBy = (page: Page) => page.getByLabel(/^Ready by/);
const plating = (page: Page) => page.getByLabel(/^Plating time/);
/** A row of the plan, such as “Boil · Rice”. */
const task = (page: Page, name: string) =>
  plan(page)
    .getByRole("list", { name: "Tasks in time order" })
    .getByRole("listitem")
    .filter({ has: page.getByText(name, { exact: true }) });
const cooks = async (page: Page) =>
  (await call<{ cook_sessions: Cook[] }>(page, "GET", "/cook-sessions"))
    .cook_sessions;
const read = (page: Page, id: string) =>
  call<Cook>(page, "GET", "/cook-sessions/" + id);

/** Saves the meal Dinner of these recipes. */
async function saved(page: Page, documents: object[], multiplier = "1") {
  const made: Seeded[] = [];
  for (const document of documents) made.push(await make(page, document));
  const meal = await call<Meal>(page, "POST", "/meals", {
    ...{ name: "Dinner", multiplier, dishes: made.map((each) => dish(each)) },
  });
  return { made, meal };
}
/** Dinner on the stove, started away from the screen under test. */
async function cooking(page: Page, documents: object[] = [RICE, SALAD]) {
  const { made, meal } = await saved(page, documents);
  const { id } = await call(page, "POST", "/cook-sessions", {
    meal_id: meal.id,
  });
  return { made, meal, id };
}
async function openPlan(page: Page, id: string) {
  await page.goto(`/cooking/${id}#schedule`);
  await expect(plan(page)).toBeVisible();
}
/** Plans it away from the screen under test. */
async function planFor(page: Page, id: string, ready_by_at: string | null) {
  const { version } = await read(page, id);
  return call(page, "PUT", `/cook-sessions/${id}/schedule`, {
    ...{ version, mode: ready_by_at ? "ready_by" : "start_now", ready_by_at },
    ...{ time_zone: "America/New_York", plating_minutes: "0" },
    equipment_answers: [],
  });
}
// 6:30 in the evening in New York.
const EVENING = "2099-01-02T23:30:00Z";

test("from the panel to the schedule", async ({ page }) => {
  await register(page, { chef: true });
  const { made, id } = await cooking(page);
  await page.goto("/recipes/" + made[0].id);
  await recipeLoaded(page);
  await panel(page).getByRole("link", { name: "Finish together" }).click();
  await expect(page).toHaveURL(`/cooking/${id}#schedule`);
  await expect(title(page)).toBeFocused();
  await expect(title(page)).toBeInViewport();
  await expect(plan(page)).toContainText("It does not end the cook");
  // Without a plan, what it needs to know is open at once.
  await expect(button(page, "Save plan")).toBeVisible();
  // Cooking goes on without one.
  const boil = page.getByRole("checkbox", { name: /Rice: Boil it\.$/ });
  await boil.check();
  await expect
    .poll(async () => (await read(page, id)).version)
    .toBeGreaterThan(1);
  await page.getByRole("link", { name: "Finish", exact: true }).click();
  await expect(page).toHaveURL(`/cooking/${id}/finish`);

  await page.goto("/recipes/" + made[0].id);
  await panel(page).getByRole("link", { name: "Checks and timers" }).click();
  await expect(page).toHaveURL("/cooking/" + id);
  await expect(plan(page)).toBeVisible();
  await expect(title(page)).not.toBeFocused();
});

test("a saved meal starts and opens at its schedule", async ({ page }) => {
  await register(page, { chef: true });
  const { meal } = await saved(page, [RICE, SALAD], "2");
  await page.goto("/meals/" + meal.id);
  await expect(page.getByText("This starts cooking now")).toBeVisible();
  await button(page, "Finish together").click();
  await expect(page).toHaveURL(/\/cooking\/.+#schedule$/);
  await expect(title(page)).toBeFocused();
  const [{ id }, ...others] = await cooks(page);
  expect(others).toEqual([]);
  expect(await read(page, id)).toMatchObject({
    schedule: null,
    snapshot: { multiplier: "2", meal: { name: "Dinner" } },
  });
  // The minutes are those of the recipe as written.
  await button(page, "Save plan").click();
  await expect(plan(page)).toContainText(
    "Rice and Salad are cooked at another size than their recipes",
  );
});

test("sam cooks it already", async ({ browser, page }) => {
  await register(page, { chef: true });
  const { meal } = await saved(page, [RICE, SALAD]);
  const sam = await housemate(browser, page);
  // Both press at the same moment, and one cook starts.
  for (const device of [page, sam]) {
    await device.goto("/meals/" + meal.id);
    await expect(button(device, "Finish together")).toBeEnabled();
  }
  await Promise.all(
    [page, sam].map((device) => button(device, "Finish together").click()),
  );
  for (const device of [page, sam])
    await expect(device).toHaveURL(/\/cooking\/.+#schedule$/);
  const [{ id }, ...others] = await cooks(page);
  expect(others).toEqual([]);
  // Whoever comes later is told who began.
  await page.goto("/meals/" + meal.id);
  await button(page, "Finish together").click();
  await expect(page).toHaveURL(`/cooking/${id}#schedule`);
  await expect(plan(page)).toContainText(/Already cooking, started by \w+/);
  expect(await cooks(page)).toHaveLength(1);
  await sam.context().close();
});

test("a lost start of a meal and a reload make one cook", async ({ page }) => {
  await register(page, { chef: true });
  const { meal } = await saved(page, [RICE, SALAD]);
  await page.goto("/meals/" + meal.id);
  const sent: Array<{ operation_id: string }> = [];
  await page.route("**/api/cook-sessions", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    sent.push(route.request().postDataJSON());
    if (sent.length > 1) return route.continue();
    await route.fetch();
    await route.abort("failed");
  });
  const asks = page.getByText("Press “Finish together” again to make sure");
  await button(page, "Finish together").click();
  await expect(asks).toBeVisible();
  await page.reload();
  await expect(asks).toBeVisible();
  await button(page, "Finish together").click();
  await expect(page).toHaveURL(/\/cooking\/.+#schedule$/);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(await cooks(page)).toHaveLength(1);
});

test("Salad is finished and the rest is planned again", async ({ page }) => {
  await register(page, { chef: true });
  const { id } = await cooking(page);
  await planFor(page, id, EVENING);
  await page.goto(`/cooking/${id}/finish`);
  await page
    .locator("summary")
    .filter({ hasText: /leaves? stock|does not lower stock/ })
    .click();
  await page.getByLabel("Rice", { exact: true }).uncheck();
  await button(page, "Done").click();
  await expect(said(page, "Saved for Salad")).toBeVisible();
  await expect(page).toHaveURL("/cooking/" + id);
  await expect(plan(page)).toContainText(
    "Salad is finished, and this plan still counts it.",
  );
  await expect(task(page, "Chop · Salad")).toContainText("Finished");
  await button(page, "Plan the rest again").click();
  await expect(task(page, "Chop · Salad")).toHaveCount(0);
  await expect(plan(page)).not.toContainText("still counts");
  await expect(task(page, "Boil · Rice")).toContainText(/5:50\sPM to 6:25\sPM/);
  await expect(task(page, "Fluff · Rice")).toContainText(
    /6:25\sPM to 6:30\sPM/,
  );
});

test("the minutes in the panel", async ({ page }) => {
  await register(page, { chef: true });
  const { made, id } = await cooking(page, [RICE, DRESSED]);
  const at = async (ready: string | null) => {
    await planFor(page, id, ready);
    await page.goto("/recipes/" + made[0].id);
    await expect(panel(page)).toBeVisible();
  };
  // A task without a time leaves the finish open, and the panel says nothing.
  await at(null);
  await expect(panel(page)).not.toContainText("Dinner");
  // Once it is checked, the minutes are those of the diagram. The plan still gives no finish.
  await page.goto("/cooking/" + id);
  await page.getByRole("button", { name: /^Dish 2: Salad/ }).click();
  await page.getByRole("checkbox", { name: /Salad: Dress it\.$/ }).check();
  await expect(plan(page)).toContainText("No finish can be given");
  await page.goto("/recipes/" + made[0].id);
  await expect(panel(page)).toContainText("Dinner in about 40 min");

  // A plan with a finish gives its own minutes: two hours, where the diagram has 40.
  const second = await cooking(page);
  const soon = new Date(Date.now() + 2 * 3_600_000 + 30_000).toISOString();
  await planFor(page, second.id, soon);
  await page.goto("/recipes/" + second.made[0].id);
  await expect(panel(page)).toContainText(/Dinner in about (2 h|1 h 59 min)/);
});

test("sam saves another time", async ({ browser, page }) => {
  await register(page, { chef: true });
  const { id } = await cooking(page);
  await planFor(page, id, EVENING);
  const sam = await housemate(browser, page);
  await openPlan(page, id);
  await page.getByText("Change the plan").click();
  await readyBy(page).fill("2099-01-02T19:00");
  await planFor(sam, id, "2099-01-03T01:00:00Z");
  await expect(plan(page)).toContainText(/to be ready at 8:00\sPM/);
  await expect(plan(page)).toContainText(
    "The plan changed. Someone saved another one.",
  );
  await expect(readyBy(page)).toHaveValue("2099-01-02T19:00");
  await expect(plan(page)).toContainText("What you typed is not saved yet.");
  // A mark is not another plan, and what was typed stays too.
  const { schedule, version } = await read(sam, id);
  const boil = (schedule!.tasks as Array<Task & { id: string }>)[0];
  await call(
    sam,
    "POST",
    `/cook-sessions/${id}/tasks/${encodeURIComponent(boil.id)}/start`,
    { version },
  );
  await expect(plan(page)).toContainText(
    "The times changed, because of what someone marked on a task.",
  );
  await expect(readyBy(page)).toHaveValue("2099-01-02T19:00");
  await button(page, "Save a new plan").click();
  await expect(plan(page)).toContainText("The plan is saved.");
  expect((await read(sam, id)).schedule!.ready_by_at).toContain(
    "2099-01-03T00:00",
  );
  await sam.context().close();
});

test("the cook of another household", async ({ browser, page }) => {
  await register(page, { chef: true });
  const { meal, id } = await cooking(page);
  const stranger = await (await browser.newContext()).newPage();
  await register(stranger, { chef: true });
  for (const at of [`/cooking/${id}#schedule`, "/meals/" + meal.id]) {
    await stranger.goto(at);
    await expect(
      stranger.getByText(/not found|removed|not available|nothing/i).first(),
    ).toBeVisible();
    await expect(stranger.getByText(/Dinner|Rice|Salad/)).toHaveCount(0);
    await expect(button(stranger, "Finish together")).toHaveCount(0);
  }
  await stranger.context().close();
});

test("looking and typing save nothing", async ({ page }) => {
  await register(page, { chef: true });
  const { id } = await cooking(page, OVENS);
  await planFor(page, id, EVENING);
  const before = await read(page, id);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (!["GET", "HEAD"].includes(request.method()))
      writes.push(request.method() + " " + request.url());
  });
  await openPlan(page, id);
  await page.getByText("Change the plan").click();
  await readyBy(page).fill("2099-01-02T19:00");
  await plating(page).fill("7");
  await page.getByRole("radio", { name: /^One at a time/ }).check();
  await expect(plan(page)).toContainText("not saved yet");
  expect(writes).toEqual([]);
  expect((await read(page, id)).version).toBe(before.version);
  await signOut(page);
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(
    await page.evaluate(() => JSON.stringify([sessionStorage, localStorage])),
  ).toBe("[{},{}]");
});

/** From a saved meal to a plan, an answer about a tool and a mark, one way of pressing. */
async function journey(page: Page, act: (control: Locator) => Promise<void>) {
  await register(page, { chef: true });
  const { meal } = await saved(page, OVENS);
  await page.goto("/meals/" + meal.id);
  await expect(button(page, "Finish together")).toBeEnabled();
  await act(button(page, "Finish together"));
  await expect(title(page)).toBeFocused();
  await act(page.getByLabel("Be ready by a time"));
  await readyBy(page).fill("2099-01-02T18:30");
  await act(button(page, "Save plan"));
  await expect(plan(page)).toContainText(/Start at 6:10\sPM to be ready at/);
  for (const [name, other] of [
    ["Pie", "Roast"],
    ["Roast", "Pie"],
  ])
    await expect(task(page, `Bake · ${name}`)).toContainText(
      `at the same time as Bake for ${other}`,
    );
  await act(page.getByRole("radio", { name: /^One at a time/ }));
  await act(button(page, "Save answers and plan again"));
  await expect(plan(page)).toContainText(/Start at 5:50\sPM to be ready at/);
  await expect(task(page, "Bake · Pie")).toContainText("Takes turns with Bake");
  await act(guidedCooking(page));
  await act(button(page, "Start Bake, Pie"));
  await expect(task(page, "Bake · Pie")).toContainText("Running");
  await act(button(page, "Plan the rest again"));
  await expect(plan(page)).toContainText("The plan is saved.");
}
test("by keyboard", ({ page }) =>
  journey(page, async (control) => {
    const type = await control.getAttribute("type");
    if (type !== "radio" && type !== "checkbox") return press(page, control);
    // Tab reaches one radio of a group, and the arrows the others.
    await expect(control).toBeVisible();
    const first =
      type === "radio"
        ? page.locator(
            `input[name=${JSON.stringify(await control.getAttribute("name"))}]:checked`,
          )
        : control;
    for (let i = 0; i < 100; i++) {
      if (await first.evaluate((node) => node === document.activeElement))
        break;
      await page.keyboard.press("Tab");
    }
    await expect(first).toBeFocused();
    if (type === "checkbox") return page.keyboard.press("Space");
    while (!(await control.isChecked())) await page.keyboard.press("ArrowDown");
  }));
test.describe("touch", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("by touch", ({ page }) => journey(page, tap));
});

/** A picture of the whole page, as high as it is, so that nothing at the bottom covers it. */
const shot = async (page: Page, name: string) => {
  mkdirSync("shots/u11b", { recursive: true });
  const size = page.viewportSize()!;
  const height = await page.evaluate(() => {
    scrollTo(0, 0);
    return document.documentElement.scrollHeight;
  });
  await page.setViewportSize({ ...size, height });
  await page.screenshot({ path: `shots/u11b/${name}.png` });
  await page.setViewportSize(size);
};

/** Each look of the section, the panel and the saved meal, one after the other. */
async function* looks(page: Page) {
  const { made, meal, id } = await cooking(page);
  await openPlan(page, id);
  yield "no-plan";
  await page.getByLabel("Be ready by a time").check();
  await readyBy(page).fill("2099-01-02T18:30");
  yield "form";
  await button(page, "Save plan").click();
  await expect(plan(page)).toContainText(/to be ready at 6:30/);
  await guidedCooking(page).check();
  await button(page, "Start Boil, Rice").click();
  await expect(task(page, "Boil · Rice")).toContainText("Running");
  await button(page, "Delay Fluff, Rice").click();
  yield "guided";
  const ovens = await cooking(page, OVENS);
  await planFor(page, ovens.id, EVENING);
  await openPlan(page, ovens.id);
  await expect(plan(page)).toContainText(/to be ready at 6:30/);
  yield "ovens";
  const untimed = await cooking(page, [RICE, DRESSED]);
  await planFor(page, untimed.id, "2020-01-01T18:30:00Z");
  await openPlan(page, untimed.id);
  await expect(plan(page)).toContainText("Dress");
  yield "late-untimed";
  await page.goto("/recipes/" + made[0].id);
  await recipeLoaded(page);
  await expect(panel(page)).toBeVisible();
  yield "panel";
  await page.goto("/meals/" + meal.id);
  await expect(button(page, "Finish together")).toBeEnabled();
  yield "meal";
}
for (const [device, viewport] of Object.entries(SCREENS))
  test("layout, " + device, async ({ page }) => {
    await page.setViewportSize(viewport);
    await register(page, { chef: true });
    for await (const name of looks(page)) {
      for (const colorScheme of ["light", "dark"] as const) {
        // Nothing fades then, so no color is caught halfway.
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        await shot(page, `after-${name}-${viewport.width}-${colorScheme}`);
      }
      if (name !== "guided") continue;
      const tops = [];
      for (const each of await plan(page)
        .getByRole("list", { name: "Tasks in time order" })
        .getByRole("listitem")
        .all())
        tops.push((await each.boundingBox())!.y);
      // Boil, Chop, Salad that waits, and Fluff.
      expect(tops).toHaveLength(4);
      expect(tops).toEqual([...tops].sort((a, b) => a - b));
    }
  });

test("contrast, focus, names and target sizes", async ({ page }) => {
  await page.setViewportSize(SCREENS.phone);
  await register(page, { chef: true });
  for await (const name of looks(page)) {
    // U13 has the rest of the page of a meal, and U09A the panel.
    if (name === "meal" || name === "panel") continue;
    await expectReadable(page);
    await expectTouchable(page);
  }
});

test("does not scroll sideways, and shows no ID", async ({ page }) => {
  await register(page, { chef: true });
  for await (const name of looks(page)) {
    for (const width of [768, 1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expectNoSideways(page);
    }
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await expectNoSideways(page);
    if (name === "guided") await shot(page, "after-large-text");
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "";
    });
    if (name === "meal" || name === "panel") continue;
    await expect(plan(page)).not.toContainText(
      /[0-9a-f]{8}-|:action:|dish-\d|New_York|schedule/,
    );
  }
});

test("the page follows the device", async ({ page }) => {
  await register(page, { chef: true });
  const { id } = await cooking(page);
  await openPlan(page, id);
  const ground = () =>
    title(page).evaluate((node) => getComputedStyle(node).color);
  await page.emulateMedia({ colorScheme: "light" });
  const light = await ground();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(ground).not.toBe(light);
});
