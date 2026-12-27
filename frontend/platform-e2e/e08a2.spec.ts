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
import {
  onEachDevice,
  register,
  test,
  openCooks,
  tap,
  signOut,
} from "./fixtures";

// The server runs on the real clock, so targets are in 2099 and worked times never depend on now.
test.use({ timezoneId: "America/New_York" });

const bake = (title: string, equipment: string, temperature?: string) =>
  recipe(title, action("bake", "0", "20", [], { equipment, temperature }));
const ovens = [
  bake("Pie", "Oven", "180 °C"),
  bake("Roast", "Preheated oven", "220 °C"),
];
const shared = (page: Page) => page.getByRole("region", { name: "Tools" });
const option = (page: Page, name: string) =>
  shared(page).getByRole("radio", { name: new RegExp("^" + name) });
const save = (page: Page) => button(page, "Save answers and plan again");

/** Plans the open cook session for 18:30 on 2 January 2099. */
async function readyBy(page: Page) {
  await page.getByLabel("Be ready by a time").check();
  await page.getByLabel(/^Ready by/).fill("2099-01-02T18:30");
  await button(page, "Save plan").click();
}

const byKeyboard = async ({ page }: PlaywrightTestArgs) => {
  await register(page);
  const now = await cook(page, ovens);
  await open(page, "Pie");
  await readyBy(page);
  await expect(shared(page)).toContainText(
    /different temperatures at once\. Together from 6:10\sPM to 6:30\sPM/,
  );
  for (const task of [
    "Bake · Pie · “Oven” · “180 °C”",
    "Bake · Roast · “Preheated oven” · “220 °C”",
  ])
    await expect(shared(page)).toContainText(task);
  await expect(plan(page)).toContainText(/Start at 6:10\sPM to be ready/);
  await expect(plan(page)).toContainText("hold only if the tasks that need");
  await page.screenshot({
    path: `shots/e08a2/conflict-${page.viewportSize()!.width}.png`,
    fullPage: true,
  });

  // Cooking goes on with the question open.
  const step = page.getByRole("checkbox", { name: /Pie: Bake it\.$/ });
  await step.focus();
  await page.keyboard.press("Space");
  await expect(button(page, "Pie · 1 of 1 checked")).toBeVisible();

  // The arrows go through the list. Not every browser goes round at its end.
  await option(page, "No answer").focus();
  for (const name of ["Room for all at once", "One at a time"]) {
    await page.keyboard.press("ArrowUp");
    await expect(option(page, name)).toBeChecked();
  }
  expect(await focusShows(page)).toBe(true);
  await press(page, save(page));
  await expect(plan(page)).toContainText(/Start at 5:50\sPM to be ready at/);
  await expect(shared(page)).toContainText("No two tasks need the same tool");
  await expect(plan(page)).toContainText("Takes turns with Bake for Roast");
  await expect(shared(page)).toContainText("Saved answer: one at a time.");
  await page.screenshot({
    path: `shots/e08a2/answered-${page.viewportSize()!.width}.png`,
    fullPage: true,
  });

  // Back to no answer, which is how one is removed.
  await option(page, "One at a time").focus();
  for (const name of ["Room for all at once", "No answer"]) {
    await page.keyboard.press("ArrowDown");
    await expect(option(page, name)).toBeChecked();
  }
  await press(page, save(page));
  await expect(plan(page)).toContainText(/Start at 6:10\sPM to be ready at/);
  await expect(shared(page)).toContainText("No answer is saved.");
  expect((await now()).schedule).toMatchObject({ equipment_answers: [] });
};

test("a reload keeps the answers and signing out clears them", async ({
  page,
}) => {
  await register(page);
  await cook(page, ovens);
  await open(page, "Pie");
  await readyBy(page);
  await option(page, "One at a time").check();
  // What is not saved is gone after a reload, and never reads as saved.
  await expect(shared(page)).toContainText("not saved yet");
  await page.reload();
  await open(page, "Pie");
  await expect(shared(page)).toContainText("No answer is saved.");
  await option(page, "One at a time").check();
  await save(page).click();
  await expect(shared(page)).toContainText("Saved answer: one at a time.");
  await page.reload();
  await open(page, "Pie");
  await expect(shared(page)).toContainText("Saved answer: one at a time.");
  await expect(option(page, "One at a time")).toBeChecked();
  await option(page, "Room for all at once").check();
  await signOut(page);
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(
    await page.evaluate(() => JSON.stringify([sessionStorage, localStorage])),
  ).toBe("[{},{}]");
});

onEachDevice(() => {
  test("an oven conflict answered by keyboard", byKeyboard);

  test("a conflict answered by touch", async ({ page }) => {
    await register(page);
    await cook(page, [ovens[0], bake("Bread", "Oven", "hot")]);
    await openCooks(page, tap);
    await button(page, /^Resume Pie/).tap();
    await readyBy(page);
    await expect(shared(page)).toContainText("not every temperature is clear");
    for (const task of [
      "Bake · Pie · “Oven” · “180 °C”",
      "Bake · Bread · “Oven” · “hot”",
    ])
      await expect(shared(page)).toContainText(task);
    await option(page, "Room for all at once").tap();
    await page.getByLabel(/^Temperature where/).fill("hot");
    await save(page).tap();
    await expect(shared(page)).toContainText("Give one temperature with its");
    await expect(page.getByLabel(/^Temperature where/)).toHaveValue("hot");
    await page.getByLabel(/^Temperature where/).fill("180 °C");
    await fits(page);
    await page.screenshot({
      path: `shots/e08a2/unclear-${page.viewportSize()!.width}.png`,
      fullPage: true,
    });
    await save(page).tap();
    await expect(shared(page)).toContainText(
      "Saved answer: room for all at once, at 180 °C",
    );
    await expect(plan(page)).toContainText(/Start at 6:10\sPM to be ready at/);
    await fits(page);
    await page.screenshot({
      path: `shots/e08a2/shared-${page.viewportSize()!.width}.png`,
      fullPage: true,
    });
    await option(page, "No answer").tap();
    await save(page).tap();
    await expect(shared(page)).toContainText("No answer is saved.");
  });
});
