import {
  expect,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";
import {
  action,
  call,
  cook,
  mash,
  plan,
  press,
  recipe,
  twoDevices,
} from "./cooking";
import { register, SCREENS, test } from "./fixtures";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

// The cook's own page. Mash and Rice are on the stove.

type Session = {
  id: string;
  version: number;
  checks: object[];
  timers: Array<{ id: string }>;
};
const button = (page: Page | Locator, name: string | RegExp) =>
  page.getByRole("button", { name });
const box = (page: Page, name: string) => page.getByRole("checkbox", { name });
const melt = "Step 1 of Mash: Melt the butter.";
const rest = "Step 2 of Mash: Let it rest.";
const timers = (page: Page) => page.getByRole("region", { name: "Timers" });
const dishes = (page: Page) =>
  page.getByRole("group", { name: "Dish or batch" });
const unsaved = (page: Page) =>
  page.getByRole("region", { name: "Checks that are not saved" });
const conflict = (page: Page) =>
  page.getByRole("region", { name: "Changed on another device" });
const bar = (page: Page) => page.getByRole("region", { name: "Cooking now" });
const rice = recipe("Rice", action("boil", "0", "15"));
const twoForTwo = { ...mash, servings: 2 };

/** Starts the dinner, and gives what the other device can do to it. */
async function dinner(page: Page, documents: object[] = [twoForTwo, rice]) {
  const { id } = await (await cook(page, documents, "2"))();
  const url = "/cook-sessions/" + id;
  const now = () => call<Session>(page, "GET", url);
  const write = async (path: string, body: object = {}, method = "POST") => {
    const { version } = await now();
    return call<Session>(page, method, url + path, { version, ...body });
  };
  return {
    id,
    now,
    write,
    timer: (label: string, duration_seconds = 600) =>
      write("/timers", { label, duration_seconds }),
    open: async (device = page) => {
      await device.goto("/cooking/" + id);
      await expect(timers(device)).toBeVisible();
    },
  };
}
/** Sam checks a step of Mash, or takes the check back. */
const samChecks = async (
  { now, write }: Awaited<ReturnType<typeof dinner>>,
  line: number,
  checked = true,
) => {
  const { snapshot } = (await now()) as unknown as {
    snapshot: {
      dishes: Array<{
        dish_id: string;
        document: { steps: Array<{ id: string }> };
      }>;
      scopes: Array<{ scope_id: string }>;
    };
  };
  await write(
    "",
    {
      checks: [
        {
          scope_id: snapshot.scopes[0].scope_id,
          kind: "step",
          line_id: snapshot.dishes[0].document.steps[line].id,
          checked,
        },
      ],
    },
    "PATCH",
  );
};
const top = async (control: Locator) => (await control.boundingBox())!.y;
/** Only the checks fail. What the page reads still arrives. */
const CHECKS = "**/api/cook-sessions/*";
const refuseChecks = (page: Page) =>
  page.route(CHECKS, (route) =>
    route.request().method() === "PATCH" ? route.abort() : route.fallback(),
  );
const patched = (page: Page) => {
  const sent: string[] = [];
  page.on("request", (request: Request) => {
    if (request.method() === "PATCH")
      sent.push(
        (request.postDataJSON() as { operation_id: string }).operation_id,
      );
  });
  return sent;
};

test.describe("on a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });

  test("the order of the page, and a tap on the row checks it", async ({
    page,
  }) => {
    await register(page, { chef: true });
    const stock = await call<object>(page, "GET", "/stock");
    const kitchen = await dinner(page);
    await kitchen.timer("Potatoes");
    const [before] = (await kitchen.now()).timers;
    await kitchen.open();
    // A running timer is in sight when the page opens.
    await expect(button(timers(page), "Pause Potatoes")).toBeInViewport();

    const heading = (name: string) => page.getByRole("heading", { name });
    const dishTitle = (name: string) =>
      page.getByRole("heading", { level: 2, name, exact: true });
    const parts = [
      page.getByRole("link", { name: "Finish", exact: true }),
      heading("Timers"),
      dishes(page),
      heading("Ingredients"),
      heading("Steps"),
      heading("Finish together"),
      button(page, "Drop this cook"),
    ];
    const tops = [];
    for (const part of parts) tops.push(await top(part));
    expect(tops).toEqual([...tops].sort((a, b) => a - b));

    // Looking saves nothing.
    await dishes(page).getByText(/^Rice/).tap();
    await expect(dishTitle("Rice")).toBeVisible();
    await dishes(page).getByText(/^Mash/).tap();
    await page.getByRole("tab", { name: "Diagram" }).tap();
    await expect(page.getByRole("article", { name: /^Melt/ })).toBeVisible();
    await page.getByRole("tab", { name: "Recipe" }).tap();
    expect((await kitchen.now()).version).toBe(2);

    // Anywhere on the row, also on what the plan says beside the line.
    await page.getByText("Plan: 100 g butter").tap();
    await expect(box(page, "Ingredient 1 of Mash")).toBeChecked();
    const line = page
      .locator("[data-cook-line]")
      .filter({ hasText: "Let it rest." });
    // Clear of the menu, which would take the tap.
    await line.evaluate((row) => row.scrollIntoView({ block: "center" }));
    const row = (await line.boundingBox())!;
    expect(row.height).toBeGreaterThanOrEqual(44);
    await page.touchscreen.tap(row.x + row.width - 4, row.y + row.height / 2);
    await expect(box(page, rest)).toBeChecked();
    await box(page, melt).tap();
    await expect(button(page, "Mash · 3 of 3 checked")).toBeVisible();
    await dishes(page).getByText(/^Rice/).tap();
    await box(page, "Step 1 of Rice").tap();
    await expect(button(page, "Rice · 1 of 1 checked")).toBeVisible();
    // A reload shows them, and nothing left the kitchen.
    await page.reload();
    await expect(button(page, "Mash · 3 of 3 checked")).toBeVisible();
    await expect(box(page, rest)).toBeChecked();
    expect((await kitchen.now()).timers[0].id).toBe(before.id);
    expect(await call<object>(page, "GET", "/stock")).toEqual(stock);
  });

  test("an unsaved check is in sight at the last step, and is saved once", async ({
    page,
    context,
  }) => {
    await register(page, { chef: true });
    const kitchen = await dinner(page);
    await kitchen.open();
    const sent = patched(page);
    // The server saves it, and only its first answer gets lost.
    let lost = false;
    await page.route(CHECKS, async (route) => {
      if (lost || route.request().method() !== "PATCH") return route.fallback();
      lost = true;
      await route.fetch();
      await route.abort();
    });
    await box(page, rest).tap();
    await expect(unsaved(page)).toContainText(
      "Not saved yet: Check “Let it rest.” in Mash. The server gave no answer.",
    );
    await expect(
      page.locator("[data-cook-line]").filter({ hasText: "Let it rest." }),
    ).toContainText("Not saved yet");
    for (const end of ["Home", "End"]) {
      await page.keyboard.press(end);
      await expect(button(unsaved(page), "Save checks again")).toBeInViewport({
        ratio: 1,
      });
    }
    await expectTouchable(page);

    // The reload asks once more, in the same words, and finds that it is saved.
    await page.reload();
    await expect(button(page, "Mash · 1 of 3 checked")).toBeVisible();
    await expect(unsaved(page)).toHaveCount(0);
    await expect(box(page, rest)).toBeChecked();
    await expect.poll(() => sent.length).toBeGreaterThan(1);
    expect(new Set(sent).size).toBe(1);
    const { checks, version } = await kitchen.now();
    expect(checks).toHaveLength(1);
    expect(version).toBe(2);

    // Without a connection it says so, and the button works once there is one.
    await context.setOffline(true);
    await box(page, melt).tap();
    await expect(unsaved(page)).toContainText("There is no connection.");
    await button(unsaved(page), "Save checks again").tap();
    await expect(unsaved(page)).toContainText(
      "Not saved yet: Check “Melt the butter.” in Mash.",
    );
    await context.setOffline(false);
    await button(unsaved(page), "Save checks again").tap();
    await expect(unsaved(page)).toHaveCount(0);
    await expect(button(page, "Mash · 2 of 3 checked")).toBeVisible();
  });

  test("a change on another device waits for a choice, by touch", async ({
    page,
  }) => {
    await register(page, { chef: true });
    const kitchen = await dinner(page);
    await kitchen.open();
    // The page does not hear of Sam before its own check.
    const LIST = /\/api\/cook-sessions$/;
    await page.route(LIST, (route) => route.abort());
    const alice = async (line: string) => {
      await box(page, line).tap();
      await expect(conflict(page)).toBeInViewport({ ratio: 1 });
      await expect(conflict(page)).toContainText(
        "Another device changed this cook.",
      );
    };
    await samChecks(kitchen, 0);
    await alice(rest);
    await expect(conflict(page)).toContainText("Check “Let it rest.” in Mash");
    await expect(box(page, melt)).toBeChecked();
    await expect(box(page, rest)).not.toBeChecked();
    await page.screenshot({ path: "shots/u20/conflict-390.png" });
    // At the end of the page nothing lies behind the bar, which axe could not see through.
    await page.keyboard.press("End");
    await expect(button(page, "Drop this cook")).toBeInViewport();
    await expectReadable(page);
    await button(conflict(page), "Drop my changes").tap();
    await expect(conflict(page)).toHaveCount(0);
    expect((await kitchen.now()).checks).toHaveLength(1);
    await box(page, rest).tap();
    await expect(button(page, "Mash · 2 of 3 checked")).toBeVisible();

    await samChecks(kitchen, 0, false);
    await alice("Ingredient 1 of Mash");
    await button(conflict(page), "Apply my changes again").tap();
    await expect(conflict(page)).toHaveCount(0);
    await expect(box(page, "Ingredient 1 of Mash")).toBeChecked();
    await expect(box(page, melt)).not.toBeChecked();
    await expect(button(page, "Mash · 2 of 3 checked")).toBeVisible();
    expect((await kitchen.now()).checks).toHaveLength(2);
  });

  test("an ended timer is announced once", async ({ page }) => {
    await register(page, { chef: true });
    const kitchen = await dinner(page);
    await kitchen.open();
    await kitchen.timer("Eggs", 1);
    for (const part of [timers(page), bar(page)])
      await expect(part).toContainText("Eggs is done");
    const spoken = page
      .locator("[role=alert], [role=status], [aria-live]")
      .filter({ hasText: "Eggs is done" });
    await expect(spoken).toHaveCount(1);
    await expect(bar(page)).toContainText("Eggs is done");
  });

  test("the schedule opens below three timers", async ({ page }) => {
    await register(page, { chef: true });
    const kitchen = await dinner(page);
    for (const label of ["Potatoes", "Rice", "Sauce"])
      await kitchen.timer(label);
    await page.goto(`/cooking/${kitchen.id}#schedule`);
    const title = plan(page).getByRole("heading", { name: "Finish together" });
    await expect(title).toBeFocused();
    await expect(title).toBeInViewport({ ratio: 0.9 });
  });
});

for (const [device, viewport] of Object.entries(SCREENS))
  test("what Sam does moves nothing, " + device, async ({ browser, page }) => {
    await page.setViewportSize(viewport);
    const sam = await twoDevices(browser, page);
    const kitchen = await dinner(sam);
    await kitchen.open(page);
    const line = box(page, melt);
    /** Alice sees that it arrived, and nothing moved. */
    const still = async (
      control: Locator,
      change: () => Promise<unknown>,
      arrived: Locator,
    ) => {
      const before = await top(control);
      await change();
      await expect(arrived).toBeAttached();
      expect(Math.abs((await top(control)) - before)).toBeLessThanOrEqual(1);
    };
    // Nothing was used yet, so the first line in sight stays.
    const first = page.locator("[data-cook-line]").first();
    await first.scrollIntoViewIfNeeded();
    await still(first, () => kitchen.timer("One"), button(page, "Pause One"));
    // Then the line that she used last, with a check of hers that is not saved.
    await refuseChecks(page);
    await line.click();
    await expect(unsaved(page)).toBeVisible();
    await expect(line).toBeFocused();
    await still(line, () => kitchen.timer("Two"), button(page, "Pause Two"));
    const hers = box(page, rest).and(page.locator(":checked"));
    await still(line, () => samChecks(kitchen, 1), hers);
    await expect(line).toBeFocused();
    await page.unroute(CHECKS);
    // Her check never arrived, and Sam changed the checks since.
    await button(unsaved(page), "Save checks again").click();
    await press(page, button(conflict(page), "Drop my changes"));
    await expect(line).toBeFocused();

    // A read failed. The card about it goes by itself while she reads further down.
    let failing = true;
    await page.route(CHECKS, (route) =>
      failing && route.request().method() === "GET"
        ? route.abort()
        : route.fallback(),
    );
    await samChecks(kitchen, 0);
    const again = button(page, "Try again");
    const title = page.getByRole("heading", { level: 1 });
    const lower = box(page, rest);
    const readOn = async () => {
      await lower.evaluate((node) => node.scrollIntoView({ block: "start" }));
      await expect(title).not.toBeInViewport();
    };
    await again.click();
    await expect(again).toBeFocused();
    await readOn();
    await expect(again).not.toBeInViewport();
    await still(
      lower,
      async () => {
        failing = false;
      },
      page.locator("h1:focus"),
    );
    // So does a timer that she pressed last, which Sam cancels.
    await button(page, "Pause One").click();
    await expect(button(page, "Resume One")).toBeFocused();
    await readOn();
    const one = (await kitchen.now()).timers[0].id;
    await still(
      lower,
      () => kitchen.write(`/timers/${one}/cancel`),
      page.locator("h2:focus"),
    );

    // What she types for a timer stays, with the focus.
    await timers(page).getByText("Start a timer").click();
    const name = page.getByLabel("Timer name");
    await name.fill("Sauce");
    await still(
      name,
      () => kitchen.timer("Three"),
      button(page, "Pause Three"),
    );
    await expect(name).toBeFocused();
    await expect(name).toHaveValue("Sauce");

    // Sam drops it, and it shows without a press.
    await kitchen.write("/abandon");
    await expect(page.getByText("Dropped.", { exact: true })).toBeVisible();
    await expect(page.getByRole("checkbox")).toHaveCount(0);
    await sam.context().close();
  });

test("no old look, no scrolling sideways, contrast and target sizes", async ({
  page,
}) => {
  await register(page, { chef: true });
  const kitchen = await dinner(page);
  await kitchen.timer("Potatoes");
  await kitchen.timer("Eggs", 1);
  await kitchen.open();
  await expect(timers(page)).toContainText("Eggs is done");
  await timers(page).getByText("Start a timer").click();
  const old = page.locator("[data-old]");
  const check = async () => {
    await expect(old).toHaveCount(0);
    await expectReadable(page);
    await expectTouchable(page);
  };
  for (const viewport of [
    SCREENS.phone,
    { width: 768, height: 1024 },
    SCREENS.desktop,
  ]) {
    await page.setViewportSize(viewport);
    await check();
    await expectNoSideways(page);
  }
  await page.getByRole("tab", { name: "Diagram" }).click();
  await check();
  await page.setViewportSize(SCREENS.phone);
  await page.addStyleTag({ content: "html { font-size: 200%; }" });
  await expectNoSideways(page);
  await page.getByRole("tab", { name: "Recipe" }).click();
  await expectNoSideways(page);
});

test("a refused drop, then the page of a dropped cook", async ({ page }) => {
  await page.setViewportSize(SCREENS.phone);
  await register(page, { chef: true });
  const kitchen = await dinner(page);
  // Before the page opens, or a fade that began then still runs.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await kitchen.open();
  await box(page, melt).check();
  await expect(button(page, "Mash · 1 of 3 checked")).toBeVisible();
  // Nothing moves on a device that asks for that.
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await button(page, "Drop this cook").click();
  const question = page.getByRole("dialog");
  // Sam starts a timer meanwhile.
  await kitchen.timer("Potatoes");
  await button(question, "Yes, drop it").click();
  await expect(question.getByRole("alert")).toHaveText(
    "The timers changed, so it was not dropped. Drop it again if you still want to.",
  );
  await expectReadable(page);
  await button(question, "Yes, drop it").click();
  await expect(page.getByText("Dropped.", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await expect(page.locator("[data-cook-line]").nth(1)).toContainText(
    "Melt the butter. · Checked",
  );
  await expect(page.locator("[data-old]")).toHaveCount(0);
  await expectReadable(page);
  await expectTouchable(page);
  await expectNoSideways(page);
});

test("a cook of another household is not there", async ({ browser, page }) => {
  await register(page);
  const { id } = await dinner(page);
  const stranger = await (await browser.newContext()).newPage();
  await register(stranger, { chef: true });
  await stranger.goto("/cooking/" + id);
  await expect(stranger.getByRole("main")).toContainText(/not found|nothing/i);
  await expect(stranger.getByText("Mash")).toHaveCount(0);
  await stranger.context().close();
});
