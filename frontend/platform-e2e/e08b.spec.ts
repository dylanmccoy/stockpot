import { expect, type Page, type PlaywrightTestArgs } from "@playwright/test";
import {
  action,
  button,
  cook,
  fits,
  focusShows,
  open,
  plan,
  press,
  recipe,
} from "./cooking";
import { pressEnter } from "./keyboard";
import {
  onEachDevice,
  register,
  test,
  openCooks,
  tap,
  signOut,
} from "./fixtures";

// The server runs on the real clock, so nothing here reads an actual time.
test.use({ timezoneId: "America/New_York" });

const meal = [
  recipe(
    "Rice",
    action("boil", "5", "30"),
    action("fluff", "5", "0", ["boil"]),
  ),
  recipe("Salad", action("chop", "10", "0")),
];
const RICE = "Dish 1: Rice";
const guided = (page: Page) => button(page, "Guided cooking");
const task = (page: Page, name: string) =>
  plan(page).getByRole("listitem").filter({ hasText: name });
/** A press within a second after a task changed does nothing. */
// eslint-disable-next-line no-restricted-syntax -- The wait is the rule under test.
const settle = (page: Page) => page.waitForTimeout(1100);

/** Plans the open cook session for 18:30 on 2 January 2099. */
async function readyBy(page: Page) {
  await plan(page).getByText("Plan the times").click();
  await page.getByLabel("Be ready by a time").check();
  await page.getByLabel(/^Ready by/).fill("2099-01-02T18:30");
  await button(page, "Save schedule").click();
  await expect(plan(page)).toContainText(/to be ready at 6:30\sPM/);
}

const byKeyboard = async ({ page }: PlaywrightTestArgs) => {
  await register(page);
  const now = await cook(page, meal);
  await open(page, "Rice");
  const checked = page.getByRole("checkbox", { name: /Rice: Boil it\.$/ });
  await checked.check();
  await press(page, guided(page));
  await expect(plan(page)).toContainText("Save one first to be guided");
  await plan(page).getByText("Plan the times").click();
  await button(page, "Save schedule").click();
  const { id } = await now();

  await press(page, button(page, `Start Boil, ${RICE}`));
  await expect(task(page, "Boil · ")).toContainText("Running");
  // One button, which keeps the focus as it turns from Start to Done and to Undo.
  await expect(button(page, `Done Boil, ${RICE}`)).toBeFocused();
  await settle(page);

  await press(page, button(page, `Delay Boil, ${RICE}`));
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("More unattended time (min)")).toBeFocused();
  expect(await focusShows(page)).toBe(true);
  await page.keyboard.type("10");
  await page.keyboard.press("Enter");
  await expect(task(page, "Boil · ")).toContainText(
    "Delay you reported: 10 minutes more unattended.",
  );
  await expect(button(page, `Done Boil, ${RICE}`)).toBeFocused();
  await settle(page);
  await page.screenshot({
    path: `shots/e08b/running-${page.viewportSize()!.width}.png`,
    fullPage: true,
  });

  await press(page, button(page, `Undo delay Boil, ${RICE}`));
  await expect(plan(page)).not.toContainText("Delay you reported");
  await settle(page);
  await press(page, button(page, `Done Boil, ${RICE}`));
  await expect(task(page, "Boil · ")).toContainText("Done");
  const undo = button(page, `Undo done Boil, ${RICE}`);
  await expect(undo).toBeFocused();
  await settle(page);
  await pressEnter(undo);
  await expect(button(page, `Done Boil, ${RICE}`)).toBeFocused();
  await expect(task(page, "Boil · ")).toContainText("Running");

  await press(page, guided(page));
  await expect(guided(page)).toHaveAttribute("aria-pressed", "false");
  await expect(guided(page)).toBeFocused();
  await expect(button(page, `Done Boil, ${RICE}`)).toHaveCount(0);
  await expect(task(page, "Boil · ")).toContainText("Running");
  await expect(checked).toBeChecked();
  expect(await now()).toMatchObject({ id, guidance: "self_paced" });
};

test("a running task past its planned end says so on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install();
  await register(page);
  await cook(page, meal);
  await open(page, "Rice");
  await guided(page).click();
  await plan(page).getByText("Plan the times").click();
  await button(page, "Save schedule").click();
  await button(page, `Start Boil, ${RICE}`).click();
  await expect(task(page, "Boil · ")).toContainText("Running");
  await expect(plan(page)).not.toContainText("Overdue.");
  // The boil takes 35 minutes. Only this device's clock moves. A read of the cook would set it
  // right again, and the page makes one once the bar has seen that the boil started.
  await page.route("**/api/cook-sessions/*", (route) =>
    route.request().method() === "GET" ? route.abort() : route.continue(),
  );
  await page.clock.fastForward("38:00");
  await expect(task(page, "Boil · ")).toContainText(
    /Overdue\. It should have ended \d+ minutes ago\./,
  );
  await fits(page);
  await page.screenshot({ path: "shots/e08b/overdue.png", fullPage: true });
  await button(page, `Done Boil, ${RICE}`).click();
  await expect(task(page, "Boil · ")).toContainText("Done");
  await expect(plan(page)).not.toContainText("Overdue.");
});

test("a reload keeps progress and signing out clears it", async ({ page }) => {
  await register(page);
  await cook(page, meal);
  await open(page, "Rice");
  await readyBy(page);
  await guided(page).click();
  await button(page, `Delay Fluff, ${RICE}`).click();
  await page.getByLabel("Start later by (min)").fill("10");

  // One that never arrives does not show as saved, and is gone after a reload.
  await page.route("**/tasks/*/delay", (route) => route.abort());
  await button(page, `Save delay of Fluff, ${RICE}`).click();
  await expect(plan(page)).toContainText("No answer came");
  await expect(plan(page)).not.toContainText("Delay you reported");
  await page.reload();
  await open(page, "Rice");
  await expect(guided(page)).toHaveAttribute("aria-pressed", "true");
  await expect(plan(page)).toContainText(/to be ready at 6:30\sPM/);
  await expect(plan(page)).not.toContainText("Delay you reported");
  await page.unroute("**/tasks/*/delay");

  await button(page, `Delay Fluff, ${RICE}`).click();
  await page.getByLabel("Start later by (min)").fill("10");
  await button(page, `Save delay of Fluff, ${RICE}`).click();
  const late = async () => {
    await expect(plan(page)).toContainText(/ready by 6:30\sPM/);
    await expect(plan(page)).toContainText(/it is ready at 6:40\sPM/);
    await expect(
      page.getByRole("list", { name: "Delayed dishes" }),
    ).toContainText("Dish 1: Rice · 10 minutes later than you planned.");
    await expect(task(page, "Fluff · ")).toContainText(
      "Delay you reported: 10 minutes later start.",
    );
  };
  await late();
  await button(page, "Done Chop, Dish 2: Salad").click();
  await expect(task(page, "Chop · ")).toContainText("Done at");
  await page.reload();
  await open(page, "Rice");
  await late();
  await expect(task(page, "Chop · ")).toContainText("Done at");
  await page.screenshot({ path: "shots/e08b/delayed.png", fullPage: true });

  await button(page, `Delay Boil, ${RICE}`).click();
  await page.getByLabel("Start later by (min)").fill("7");
  await signOut(page);
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(
    await page.evaluate(() => JSON.stringify([sessionStorage, localStorage])),
  ).toBe("[{},{}]");
});

onEachDevice(() => {
  test("guidance and task actions by keyboard", byKeyboard);

  test("task actions by touch", async ({ page }) => {
    await register(page);
    await cook(page, meal);
    await openCooks(page, tap);
    await button(page, /^Resume Rice/).tap();
    await readyBy(page);
    await guided(page).tap();
    await button(page, `Delay Fluff, ${RICE}`).tap();
    await page.getByLabel("Start later by (min)").fill("10");
    await page.getByLabel("More hands-on time (min)").fill("2.5");
    await fits(page);
    await page.screenshot({
      path: `shots/e08b/delay-form-${page.viewportSize()!.width}.png`,
      fullPage: true,
    });
    await button(page, `Save delay of Fluff, ${RICE}`).tap();
    await expect(task(page, "Fluff · ")).toContainText(
      "Delay you reported: 10 minutes later start, 2 minutes 30 seconds more hands-on.",
    );
    await expect(plan(page)).toContainText("12 minutes 30 seconds late.");
    await fits(page);
    await settle(page);
    await button(page, `Undo delay Fluff, ${RICE}`).tap();
    await expect(plan(page)).toContainText(/ready at 6:30\sPM/);
    await button(page, "Start Chop, Dish 2: Salad").tap();
    await expect(task(page, "Chop · ")).toContainText("Running");
    await settle(page);
    await button(page, "Done Chop, Dish 2: Salad").tap();
    await expect(task(page, "Chop · ")).toContainText("Done");
    await fits(page);
    await page.screenshot({
      path: `shots/e08b/guided-${page.viewportSize()!.width}.png`,
      fullPage: true,
    });
    await settle(page);
    await button(page, "Undo done Chop, Dish 2: Salad").tap();
    await settle(page);
    await button(page, "Undo start Chop, Dish 2: Salad").tap();
    await expect(button(page, "Start Chop, Dish 2: Salad")).toBeVisible();
    await guided(page).tap();
    await expect(button(page, /^Start Chop/)).toHaveCount(0);
    await fits(page);
  });
});
