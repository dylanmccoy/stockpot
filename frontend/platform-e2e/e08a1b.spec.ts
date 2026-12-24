import { expect, type PlaywrightTestArgs } from "@playwright/test";
import {
  action,
  button,
  call,
  cook,
  fits,
  open,
  plan,
  press,
  recipe,
  twoDevices,
} from "./cooking";
import { onEachDevice, register, test } from "./fixtures";

// The server runs on the real clock, so targets are in 2099 and worked times never depend on now.
test.use({ timezoneId: "America/New_York" });

const four = [
  recipe(
    "Potatoes",
    action("boil", "5", "30"),
    action("mash", "5", "0", ["boil"]),
  ),
  recipe("Asparagus", action("roast", "5", "15")),
  recipe("Sauce", action("simmer", "5", "10")),
  recipe("Steak", action("sear", "10", "5")),
];
const salad = recipe("Salad", {
  ...action("dress", undefined, "0"),
  cue: "Until it glistens",
});

test("a reload and a second device in another zone show the same schedule", async ({
  browser,
  page,
}) => {
  const other = await twoDevices(browser, page, {
    timezoneId: "America/Los_Angeles",
  });
  const now = await cook(page, four);
  await open(page, "Potatoes");
  await plan(page).getByText("Plan the times").click();
  await page.getByLabel("Be ready by a time").check();
  await expect(plan(page)).toContainText("time zone (America/New_York)");
  await page.getByLabel(/^Ready by/).fill("2099-01-02T00:15");
  await page.getByLabel(/Plating time/).fill("5");
  await button(page, "Save schedule").click();
  await expect(page.getByText("The schedule is saved.")).toBeVisible();
  const saved = await now();
  expect(saved.version).toBe(2);

  await page.reload();
  await open(page, "Potatoes");
  await open(other, "Potatoes");
  for (const device of [page, other]) {
    await expect(plan(device)).toContainText(
      /Times are for \w+, January 2, 2099, in America\/New_York time\./,
    );
    await expect(plan(device)).toContainText(
      /Start at \w+, Jan 1, 11:30\sPM to be ready at 12:15\sAM\./,
    );
    await expect(plan(device).getByRole("listitem").first()).toContainText(
      /Jan 1, 11:30\sPM to 12:05\sAM/,
    );
  }
  expect(await now(other)).toMatchObject({
    version: 2,
    schedule: saved.schedule,
  });
  await page.screenshot({ path: "shots/e08a1b/dinner.png", fullPage: true });

  // The other device reads what is typed in its own zone. This one hears of it with its next check.
  await plan(other).getByText("Change the schedule").click();
  await expect(other.getByLabel(/^Ready by/)).toHaveValue("2099-01-01T21:15");
  await other.getByLabel(/^Ready by/).fill("2099-01-01T15:30");
  await button(other, "Save a new schedule").click();
  await expect(plan(other)).toContainText(
    /in America\/Los_Angeles time\.You asked for it to be ready by 3:30\sPM\.Start at 2:45\sPM to be ready at 3:30\sPM/,
  );
  await page
    .getByRole("checkbox", { name: "Step 1 of Dish 1: Potatoes: Boil it." })
    .check();
  await expect(plan(page)).toContainText(/Start at 2:45\sPM/);
  // Not 11:30 alone: the panel also says when the schedule was saved, on the real clock.
  await expect(plan(page)).not.toContainText(/11:30\sPM to/);
  await other.context().close();
});

test("a time that the clocks skip is not taken", async ({ page }) => {
  await register(page);
  const now = await cook(page, [salad]);
  await open(page, "Salad");
  await plan(page).getByText("Plan the times").click();
  await page.getByLabel("Be ready by a time").check();
  // Sunday 14 March 2027, when 2:30 AM does not exist in New York.
  await page.getByLabel(/^Ready by/).fill("2027-03-14T02:30");
  await button(page, "Save schedule").click();
  await expect(plan(page)).toContainText("The clocks skip that time");
  await expect(page.getByLabel(/^Ready by/)).toHaveValue("2027-03-14T02:30");
  expect((await now()).schedule).toBeNull();
});

test("a time that comes twice keeps its hour", async ({ page }) => {
  await register(page);
  const now = await cook(page, [recipe("Stew", action("simmer", "5", "40"))]);
  await open(page, "Stew");
  await plan(page).getByText("Plan the times").click();
  await page.getByLabel("Be ready by a time").check();
  // Clocks in New York go back at 2:00 AM on Sunday 1 November 2099.
  await page.getByLabel(/^Ready by/).fill("2099-11-01T01:30");
  await expect(plan(page)).toContainText(/comes twice\. This is 1:30\sAM EDT/);
  // Someone in another zone meant the second one. Changing the plating keeps it.
  const { id, version } = await now();
  await call(page, "PUT", `/cook-sessions/${id}/schedule`, {
    version,
    mode: "ready_by",
    ready_by_at: "2099-11-01T06:30:00Z",
    time_zone: "America/New_York",
    plating_minutes: "0",
    equipment_answers: [],
  });
  await page.reload();
  await open(page, "Stew");
  await expect(plan(page)).toContainText(
    /Start at 1:45\sAM EDT to be ready at 1:30\sAM EST/,
  );
  await plan(page).getByText("Change the schedule").click();
  await expect(plan(page)).toContainText(/comes twice\. This is 1:30\sAM EST/);
  await page.getByLabel(/Plating time/).fill("5");
  await button(page, "Save a new schedule").click();
  await expect(plan(page)).toContainText(
    /Start at 1:40\sAM EDT to be ready at 1:30\sAM EST/,
  );
});

const byKeyboard = async ({ page }: PlaywrightTestArgs) => {
  await register(page);
  await cook(page, [...four, salad]);
  await open(page, "Potatoes");
  await press(page, plan(page).getByText("Plan the times"));
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Start now")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByLabel("Be ready by a time")).toBeChecked();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel(/^Ready by/)).toBeFocused();
  for (const keys of ["01", "02", "2099"]) await page.keyboard.type(keys);
  await page.keyboard.press("ArrowRight");
  for (const keys of ["06", "30", "PM"]) await page.keyboard.type(keys);
  await expect(page.getByLabel(/^Ready by/)).toHaveValue("2099-01-02T18:30");
  while (
    !(await page
      .getByLabel(/Plating time/)
      .evaluate((node) => node === document.activeElement))
  )
    await page.keyboard.press("Tab");
  await page.keyboard.type("5");
  await expect(page.getByLabel(/Plating time/)).toHaveValue("5");
  await press(page, button(page, "Save schedule"));
  await expect(plan(page)).toContainText(
    /Start by 5:45\sPM at the latest to be ready by 6:30\sPM, and earlier/,
  );
  await expect(plan(page)).toContainText("Hands-on time not recorded");
  await expect(plan(page)).toContainText("Until it glistens");
  await page.screenshot({
    path: `shots/e08a1b/untimed-${page.viewportSize()!.width}.png`,
    fullPage: true,
  });
  // Cooking goes on without the times.
  const boil = page.getByRole("checkbox", { name: /Boil it\.$/ });
  await boil.focus();
  await page.keyboard.press("Space");
  await expect(button(page, "Dish 1: Potatoes · 1 of 2 checked")).toBeVisible();
  await press(page, button(page, "Open the recipe for Dress in Dish 5: Salad"));
  await expect(page.getByRole("heading", { name: "Salad" })).toBeVisible();
};

test("signing out leaves no schedule behind", async ({ page }) => {
  await register(page);
  await cook(page, [recipe("Secret stew", action("simmer", "5", "10"))]);
  await open(page, "Secret stew");
  await plan(page).getByText("Plan the times").click();
  await button(page, "Save schedule").click();
  await expect(page.getByText("The schedule is saved.")).toBeVisible();
  await page.getByLabel(/Plating time/).fill("44");
  await button(page, "Sign out").click();
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(
    await page.evaluate(() => JSON.stringify([sessionStorage, localStorage])),
  ).toBe("[{},{}]");
});

onEachDevice(() => {
  test("a schedule by keyboard, with an untimed task to repair", byKeyboard);

  test("a schedule by touch", async ({ page }) => {
    await register(page);
    await cook(page, [...four, salad]);
    await page.getByRole("link", { name: "Resume cooking" }).tap();
    await button(page, /^Resume Potatoes/).tap();
    await plan(page).getByText("Plan the times").tap();
    await page.getByLabel(/Plating time/).fill("5");
    await button(page, "Save schedule").tap();
    await expect(plan(page)).toContainText("No finish can be given");
    await fits(page);
    await page.screenshot({
      path: `shots/e08a1b/start-now-${page.viewportSize()!.width}.png`,
      fullPage: true,
    });
    await plan(page).getByText("Change the schedule").scrollIntoViewIfNeeded();
    await page.getByLabel("Be ready by a time").tap();
    await page.getByLabel(/^Ready by/).fill("2020-01-01T18:30");
    await button(page, "Save a new schedule").tap();
    await expect(plan(page)).toContainText("could not be ready by");
    await fits(page);
    await page.screenshot({
      path: `shots/e08a1b/late-${page.viewportSize()!.width}.png`,
      fullPage: true,
    });
    await button(page, "Open the recipe for Dress in Dish 5: Salad").tap();
    await expect(page.getByRole("heading", { name: "Salad" })).toBeVisible();
  });
});
