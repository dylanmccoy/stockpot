import { expect, type Page, type PlaywrightTestArgs } from "@playwright/test";
import { call, dish, fits, make, mash, press, twoDevices } from "./cooking";
import {
  onEachDevice,
  register,
  storedText,
  test,
  place,
  openCooks,
  tap,
  signOut,
} from "./fixtures";

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name });
const FIRST = "Mash, 1 of 2";
const SECOND = "Mash, 2 of 2";
const done = (page: Page) =>
  page.getByRole("button", { name: "Done", exact: true });
/** The line just above Done. It opens the list. */
const stock = (page: Page) =>
  page.locator("summary").filter({ hasText: /leaves? stock/ });
const lines = (page: Page, dish: string) =>
  page.getByRole("region", { name: "Stock for " + dish });
/** The title of the butter of one dish. It says what it takes and opens what can be changed. */
const line = (page: Page, dish: string) => lines(page, dish).locator("summary");
const amount = (page: Page, dish: string) =>
  page.getByLabel(`Amount used (g) of Butter for ${dish}`);
const record = (page: Page, dish: string) =>
  page.getByRole("region", { name: dish, exact: true });

/** Counts butter, so the food holds this many grams. */
const count = (page: Page, grams: string, version = 0) =>
  call(page, "POST", "/stock/change", {
    food_id: "food:butter",
    action: "recalibrate",
    version,
    amount: grams,
    unit: "g",
    reason: "Count",
  });
const butter = async (page: Page) => {
  const { foods } = await call<{
    foods: Array<{ id: string; balances: Array<{ value: string }> }>;
  }>(page, "GET", "/stock?view=all");
  return foods.find((food) => food.id === "food:butter")!.balances[0].value;
};
/** Starts cooking two dishes that need 50 g of butter each, away from the screen under test. */
async function cook(page: Page) {
  const made = await make(page, mash);
  const body = {
    multiplier: "1",
    dishes: ["one", "two"].map((id) => ({
      ...dish(made),
      id,
      selections: {},
      component_choices: [],
    })),
  };
  const { preview_digest } = await call<{ preview_digest: string }>(
    page,
    "POST",
    "/meals/preview",
    { ...body, operation_id: undefined },
  );
  await call(page, "POST", "/cook-sessions", { ...body, preview_digest });
}
async function open(page: Page) {
  await openCooks(page);
  await button(page, /^Resume Mash, Mash/).click();
  await page.getByRole("link", { name: "Finish", exact: true }).click();
  await expect(done(page)).toBeEnabled();
}

const byKeyboard = async ({ page }: PlaywrightTestArgs) => {
  await register(page);
  await count(page, "80");
  await cook(page);
  await open(page);
  await expect(stock(page)).toContainText("2 amounts leave stock");
  await press(page, stock(page));
  await expect(line(page, FIRST)).toContainText("Butter 50 g");
  await expect(line(page, SECOND)).toContainText("Butter 30 g");
  await expect(line(page, SECOND)).toContainText("all that this can use");

  // The answers are there again after a reload.
  await press(page, line(page, FIRST));
  await press(page, amount(page, FIRST));
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("40");
  await expect(line(page, FIRST)).toContainText("Butter 40 g");
  await expect(line(page, SECOND)).toContainText("Butter 40 g");
  await page.reload();
  await expect(done(page)).toBeEnabled();
  await press(page, stock(page));
  await expect(line(page, FIRST)).toContainText("Butter 40 g");
  await press(page, line(page, SECOND));
  await press(page, page.getByLabel(`Note of Butter for ${SECOND}`));
  await page.keyboard.type("Less than usual");
  await count(page, "70", 1);
  await press(page, done(page));
  await expect(page.getByRole("alert")).toContainText("Nothing is saved yet");
  await expect(page.getByRole("alert")).toContainText(
    `Butter for ${SECOND}: 30 g, was 40 g`,
  );
  await expect(line(page, FIRST)).toContainText("Butter 40 g");
  expect(await butter(page)).toBe("70");

  await press(page, done(page));
  await expect(page).toHaveURL("/meals");
  expect(await butter(page)).toBe("0");
  await page.goBack();
  // Back leads past the form, which has no address of its own any more.
  await expect(done(page)).toHaveCount(0);

  // It left the list of what can be resumed, and the Stock screen shows what it took.
  await openCooks(page);
  await expect(button(page, /^Resume Mash/)).toHaveCount(0);
  await place(page, "Stock").click();
  await button(page, "Browse tracking settings").click();
  await page
    .getByRole("button", { name: /Butter · quantity/ })
    .first()
    .click();
  const history = page.getByRole("listitem").filter({ hasText: "· Cook " });
  await expect(history).toHaveText([/remove · 30 → 0 g/, /remove · 70 → 30 g/]);
};

test("signing out leaves no answers behind", async ({ browser, page }) => {
  const other = await twoDevices(browser, page);
  await count(page, "80");
  await cook(page);
  await open(page);
  await stock(page).click();
  await line(page, FIRST).click();
  await amount(page, FIRST).fill("41");
  await signOut(page);
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(await storedText(page)).toBe("{}{}");
  await expect(stock(page)).toHaveCount(0);
  expect(await butter(other)).toBe("80");

  // Another device of the same cook starts from the plan.
  await open(other);
  await stock(other).click();
  await expect(line(other, FIRST)).toContainText("Butter 50 g");
  await done(other).click();
  await expect(other).toHaveURL("/meals");
  expect(await butter(other)).toBe("0");
  await other.context().close();
});

onEachDevice(() => {
  test("edit and finish a dinner by keyboard", byKeyboard);

  test("finish by touch", async ({ page }) => {
    await register(page);
    await count(page, "80");
    await cook(page);
    await openCooks(page, tap);
    await button(page, /^Resume Mash, Mash/).tap();
    await page.getByRole("link", { name: "Finish", exact: true }).tap();
    await stock(page).tap();
    await line(page, FIRST).tap();
    await page.getByLabel(`Leave this out of Butter for ${FIRST}`).tap();
    await expect(line(page, FIRST)).toContainText("You left it out");
    await expect(line(page, SECOND)).toContainText("Butter 50 g");
    await fits(page);
    const at = page.url();
    await done(page).tap();
    await expect(page).toHaveURL("/meals");
    await page.goto(at);
    await expect(record(page, FIRST)).toContainText("Skipped by the cook");
    await expect(record(page, SECOND)).toContainText(
      "Stock went from 80 g to 30 g",
    );
    await fits(page);
  });
});
