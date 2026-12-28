import { mkdirSync } from "node:fs";
import { expect, type Locator, type Page } from "@playwright/test";
import { cook, open } from "./cooking";
import {
  BUTTER,
  button,
  butter,
  call,
  count,
  dish,
  line,
  seed,
  tabTo,
} from "./dinners";
import {
  onEachDevice,
  openLibrary,
  place,
  register,
  SCREENS,
  signOut,
  storedText,
  test,
  openMeals,
} from "./fixtures";
import { deeper, openChoices } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import {
  details,
  housemate,
  inStock,
  inStockNow,
  listed,
  openShopping,
  said,
  tick,
  typed,
} from "./shopping";

const input = (page: Page) => page.getByLabel("Add something");
const undo = (page: Page, message: string | RegExp) =>
  button(page, "Undo").and(said(page, message).getByRole("button"));
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true });
/** What stands under the title of a line. */
const under = (page: Page, title: string, words: string | RegExp) =>
  expect(tick(page, title)).toHaveAccessibleDescription(words);
const flour = line("flour", "800 g flour", "800", [
  "Wheat flour",
  "food:flour",
]);
const rice = line("rice", "200 g rice", "200", ["Rice", "food:rice"]);
const recipe = (title: string, ...ingredients: object[]) => ({
  title,
  ingredients,
  steps: [{ text: "Cook it." }],
});
const pieces = (
  text: string,
  value: string,
  food: string,
  food_id: string,
) => ({
  text,
  interpretation: {
    requirements: [
      { choices: [{ food, food_id, amount: { value, unit: "unit" } }] },
    ],
  },
});
const unticked = async (page: Page) =>
  (await listed(page)).items.filter(({ ticked_by }) => !ticked_by).length;
const shot = async (page: Page, name: string) => {
  mkdirSync("shots/u14/after", { recursive: true });
  await page.screenshot({ path: `shots/u14/after/${name}.png` });
};
/**
 * Loses the reply to each write there that `lost` names, else to the first. The server still does it.
 * Later replies get through, so leave the route in place.
 */
async function loseReplies(
  page: Page,
  path: RegExp,
  lost = (sent: number) => sent === 1,
) {
  const keys: string[] = [];
  await page.route(path, async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    keys.push(
      (route.request().postDataJSON() as { operation_id: string }).operation_id,
    );
    // A reload can end the request first.
    if (!lost(keys.length)) return route.continue().catch(() => undefined);
    await route.fetch();
    await route.abort("failed").catch(() => undefined);
  });
  return keys;
}

type Act = (page: Page, control: Locator) => Promise<void>;
/** Adding, ticking, an offer, the details, putting in stock, an amount and Undo, one way of pressing. */
async function journey(page: Page, act: Act) {
  await register(page, { chef: true });
  await count(page, "food:rice", "500");
  await count(page, "food:cream", "0");
  await count(page, "food:salt", "0");
  for (const title of ["Rice pudding", "Creamed rice"])
    await seed(
      page,
      recipe(
        title,
        rice,
        line("cream", "100 g cream", "100", ["Cream", "food:cream"]),
      ),
    );
  await openShopping(page, (link) => act(page, link));
  await expect(page.getByText("Nothing to buy")).toBeVisible();

  await act(page, input(page));
  await page.keyboard.type("a dozen eggs");
  await page.keyboard.press("Enter");
  await expect(said(page, "Added 1 dozen eggs")).toBeVisible();
  await page.keyboard.type("salt");
  await act(page, button(page, "Add"));
  await expect(tick(page, "salt")).toBeVisible();

  const offer = button(page, "Add cream");
  await expect(
    page.getByText("Then you can also make Creamed rice and Rice pudding"),
  ).toBeVisible();
  await act(page, offer);
  await expect(offer).toHaveCount(0);
  await under(page, "cream", "To cook more recipes");
  await act(page, undo(page, "Added cream"));
  await expect(tick(page, "cream")).toHaveCount(0);
  await expect(offer).toBeVisible();

  await act(page, details(page, "1 dozen eggs"));
  const amount = page.getByLabel("Amount", { exact: true });
  await act(page, amount);
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("2");
  await act(page, button(page, "Save"));
  await expect(tick(page, "2 dozen eggs")).toBeVisible();

  await act(page, tick(page, "2 dozen eggs"));
  await act(page, tick(page, "salt"));
  await expect(inStock(page)).toHaveText("Put 2 things in stock");
  await act(page, inStock(page));
  const sheet = page.getByRole("dialog", { name: "How much did you buy?" });
  await act(page, sheet.getByLabel("Amount of salt"));
  await page.keyboard.type("500");
  await act(page, button(page, "Put in stock"));
  await expect(sheet).toHaveCount(0);
  await expect(said(page, "Bought 1 thing")).toHaveCount(2);
  await expect(page.getByText("Nothing to buy")).toBeVisible();
  expect(await inStockNow(page, "food:salt")).toBe("500");
  await act(
    page,
    said(page, "Bought 1 thing").getByRole("button", { name: "Undo" }).last(),
  );
  await expect(said(page, "1 thing back on the list")).toBeVisible();
}

test.describe("by touch", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("shopping by touch", async ({ page }) => {
    await journey(page, async (_, control) => control.tap());
  });
});

test("shopping by keyboard", async ({ page }) => {
  await journey(page, async (page, control) => {
    await control.waitFor();
    await tabTo(page, control);
    const role = await control.evaluate(
      (node) => (node as HTMLInputElement).type || node.tagName,
    );
    if (role === "checkbox") await page.keyboard.press("Space");
    else if (role !== "text") await page.keyboard.press("Enter");
  });
});

test("two people on one list", async ({ browser, page }) => {
  await register(page, { chef: true });
  const bob = await housemate(browser, page);
  const [eggs] = await typed(page, "2 eggs", "3 lemons", "1 kg flour");
  await openShopping(page);
  await openShopping(bob);
  await tick(page, "3 lemons").click();
  await tick(bob, "2 eggs").click();
  for (const person of [page, bob]) {
    await expect(tick(person, "3 lemons")).toBeChecked();
    await expect(tick(person, "2 eggs")).toBeChecked();
    await expect(inStock(person)).toHaveText("Put 2 things in stock");
    await expect(place(person, "Shopping")).toHaveAccessibleName(
      "Shopping, 1 to buy",
    );
  }

  // Bob needs more eggs, and Alice's page does not learn of it before the press.
  let answer = () => undefined as void;
  const gate = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/shopping-list", async (route) => {
    await gate;
    await route.continue();
  });
  // One that was on its way already ends first.
  await expect.poll(() => unticked(bob)).toBe(1);
  const { items } = await listed(bob);
  await call(bob, "PATCH", "/shopping-list/items/" + eggs.id, {
    version: items[0].version,
    amount: "6",
  });
  await tick(page, "2 eggs").click();
  answer();
  await expect(said(page, "The list now says “6 eggs”.")).toBeVisible();
  await tick(page, "6 eggs").check();
  // He buys what his own page shows as ticked.
  await expect(tick(bob, "6 eggs")).toBeChecked();

  await tick(bob, "1 kg wheat flour").click();
  await inStock(bob).click();
  await expect(said(bob, "Bought 3 things")).toBeVisible();
  await expect(page.getByText("Nothing to buy")).toBeVisible();
  await expect(heading(page, "Shopping")).toBeVisible();
});

test("what arrives by itself moves nothing under the finger", async ({
  browser,
  page,
}) => {
  await page.setViewportSize(SCREENS.phone);
  await register(page, { chef: true });
  const bob = await housemate(browser, page);
  await typed(page, ...Array.from({ length: 14 }, (_, i) => "thing " + i));
  await openShopping(page);
  const used = tick(page, "thing 9");
  await used.click();
  const top = async () => (await used.boundingBox())!.y;
  const before = await top();
  await typed(bob, "3 lemons", "2 eggs", "1 kg flour");
  await expect(tick(page, "3 lemons")).toBeAttached();
  expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
  // The same for a line above that goes.
  const { items } = await listed(bob);
  await call(bob, "DELETE", "/shopping-list/items/" + items[0].id, {
    version: items[0].version,
  });
  await expect(tick(page, "thing 0")).toHaveCount(0);
  expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
});

test("bought things and taking them back", async ({ page }) => {
  await register(page, { chef: true });
  await typed(page, "500 g rice", "candles");
  await openShopping(page);
  await tick(page, "500 g rice").click();
  await tick(page, "candles").click();
  await inStock(page).click();
  await expect(said(page, "Bought 2 things")).toBeVisible();
  expect(await inStockNow(page, "food:rice")).toBe("500");
  await page.getByText("Bought lately").click();
  await expect(page.getByText("500 g rice")).toBeVisible();
  await expect(page.getByText("candles")).toBeVisible();
  // Someone counts the rice.
  await call(page, "POST", "/stock/change", {
    ...{ food_id: "food:rice", action: "recalibrate", version: 1 },
    ...{ amount: "90", unit: "g", reason: "Count" },
  });
  await undo(page, "Bought 2 things").click();
  await expect(
    said(page, /^Rice was counted .* since, so .* cannot be undone/),
  ).toBeVisible();
  await expect(page.getByText("Nothing to buy")).toBeVisible();
  expect(await inStockNow(page, "food:rice")).toBe("90");

  await typed(page, "3 lemons");
  await tick(page, "3 lemons").click();
  await inStock(page).click();
  await expect(said(page, "Bought 1 thing")).toBeVisible();
  await button(page, /^Take back 3 lemons, bought on /).click();
  await expect(tick(page, "3 lemons")).toBeVisible();
  // The other device has not heard of it, and asks again.
  await undo(page, "Bought 1 thing").click();
  await expect(said(page, /was already undone/)).toBeVisible();
});

test("the number in the menu", async ({ page }) => {
  await register(page, { chef: true });
  await seed(page, recipe("Bread", flour, { text: "salt" }, { text: "salt" }));
  const link = place(page, "Shopping");
  await expect(link).toHaveAccessibleName("Shopping");
  await openLibrary(page);
  await button(page, "Bread").click();
  await deeper(await openChoices(page), /More$/).click();
  await button(page, "Add to shopping list").click();
  await expect(said(page, "Added 2 things for Bread")).toBeVisible();
  await expect(link).toHaveAccessibleName("Shopping, 2 to buy");
  // Someone else's change shows with the next page.
  await typed(page, "3 lemons");
  await place(page, "Meals").click();
  await expect(link).toHaveAccessibleName("Shopping, 3 to buy");
  await undo(page, "Added 2 things").click();
  await expect(link).toHaveAccessibleName("Shopping, 1 to buy");

  // Done in cooking puts what ran out on the list.
  await count(page, BUTTER[1]!, "30");
  await cook(page, [recipe("Toast", butter("30"))]);
  await open(page, "Toast");
  await page.getByRole("link", { name: "Finish", exact: true }).click();
  await button(page, "Butter").click();
  await button(page, "Done").click();
  await expect(said(page, "Saved. Butter added to Shopping")).toBeVisible();
  await expect(link).toHaveAccessibleName("Shopping, 2 to buy");
});

test("a meal is added at its amounts", async ({ page }) => {
  await register(page, { chef: true });
  await count(page, "food:olive-oil", "0");
  const pie = await seed(
    page,
    recipe(
      "Pie",
      line("fat", "100 g butter or olive oil", "100", BUTTER, [
        "Olive oil",
        "food:olive-oil",
      ]),
    ),
  );
  const mash = await seed(page, recipe("Mash", butter("30")));
  await call(page, "POST", "/meals", {
    name: "Sunday",
    multiplier: "2",
    dishes: [dish(pie, "3/2"), dish(mash, "1/2")],
  });
  await openMeals(page);
  await button(page, /^Sunday/).click();
  await page
    .getByLabel(/^Choice for 100 g butter or olive oil/)
    .selectOption({ label: "Olive oil" });
  await button(page, "Add to shopping list").click();
  await expect(said(page, "Added 2 things for Pie × 3 and Mash")).toBeVisible();
  // Neither the choice nor the meal was saved.
  await expect(page.getByText(/unsaved changes/)).toBeVisible();
  await openShopping(page);
  await under(
    page,
    "300 g olive oil",
    "Pie: the recipe has 100 g butter or olive oil",
  );
  await under(page, "30 g butter", "Mash");
  await undo(page, "Added 2 things").click();
  await expect(page.getByText("Nothing to buy")).toBeVisible();
});

test("a recipe that is not ready is named", async ({ page }) => {
  await register(page, { chef: true });
  const pie = await seed(page, recipe("Pie", butter("100")));
  await openLibrary(page);
  await button(page, "Pie").click();
  await deeper(await openChoices(page), /More$/).click();
  await expect(button(page, "Add to shopping list")).toBeEnabled();
  await call(page, "POST", `/recipes/${pie.id}/archive`, {
    base_revision: pie.revision_id,
  });
  await button(page, "Add to shopping list").click();
  await expect(page.getByRole("alert")).toHaveText(
    /^Pie: Unarchive the recipe/,
  );
});

test("the details of a line", async ({ page }) => {
  await register(page, { chef: true });
  await call(page, "POST", "/shopping-list/items", {
    items: [
      {
        ...{ name: "flour", food_id: "food:flour", unit: "g" },
        ...{ package_size: "500", packages: 2 },
      },
      { name: "800 g flour" },
      { name: "candles" },
    ],
  });
  await openShopping(page);
  await details(page, "1.8 kg wheat flour").click();
  const packed = page.getByRole("region", { name: "2 × 500 g wheat flour" });
  await packed.getByRole("radio", { name: "An amount" }).check();
  await packed.getByRole("textbox", { name: "Amount" }).fill("700");
  await packed.getByLabel("Unit").fill("g");
  await packed.getByRole("button", { name: /^Save/ }).click();
  await expect(said(page, "Saved 700 g wheat flour")).toBeVisible();
  const { items } = await listed(page);
  expect(items[0]).toMatchObject({
    ...{ amount: "700", package_size: null, packages: null },
  });

  // The other part becomes packages, and that size is offered from then on.
  const plain = page.getByRole("region", { name: "800 g wheat flour" });
  await plain.getByRole("radio", { name: "Packages" }).check();
  await plain.getByRole("textbox", { name: "Packages" }).fill("2");
  await plain.getByLabel("Size of one").fill("500");
  await plain
    .getByRole("checkbox", { name: "I usually buy this size" })
    .check();
  await plain.getByRole("button", { name: /^Save/ }).click();
  await expect(said(page, "Saved 2 × 500 g wheat flour")).toBeVisible();
  expect((await listed(page)).items[1]).toMatchObject({
    ...{ amount: null, package_size: "500", packages: 2 },
  });
  // The next look at the line offers that size.
  await page.keyboard.press("Escape");
  await details(page, "1.7 kg wheat flour").click();
  await page
    .getByRole("region", { name: "700 g wheat flour" })
    .getByRole("button", { name: "2 × 500 g" })
    .click();
  // The press only fills in the boxes.
  expect((await listed(page)).items[0].amount).toBe("700");

  await button(page, "Remove 700 g wheat flour").click();
  const asked = page.getByRole("dialog", { name: "Remove 700 g wheat flour?" });
  await expect(asked).toContainText(/Added by you/);
  await button(page, "Keep it").click();
  expect((await listed(page)).items).toHaveLength(3);
  await button(page, "Remove 700 g wheat flour").click();
  await asked.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(said(page, "Removed 700 g wheat flour")).toBeVisible();
  await expect(asked).toHaveCount(0);
  expect((await listed(page)).items.map(({ name }) => name)).not.toContain(
    "flour",
  );
  await page.keyboard.press("Escape");
  await expect(tick(page, "2 × 500 g wheat flour")).toBeVisible();

  // Stock gets what the details say now, not the packages from before.
  const [{ id, version }] = await typed(page, "700 g rice");
  await call(page, "PATCH", "/shopping-list/items/" + id, {
    ...{ version, amount: null, package_size: "500", packages: 2, unit: "g" },
  });
  await details(page, "2 × 500 g rice").click();
  await page.getByRole("radio", { name: "An amount" }).check();
  await page.getByRole("textbox", { name: "Amount" }).fill("700");
  await page.getByLabel("Unit").fill("g");
  await button(page, "Save").click();
  await tick(page, "700 g rice").click();
  await inStock(page).click();
  await expect(said(page, "Bought 1 thing")).toBeVisible();
  expect(await inStockNow(page, "food:rice")).toBe("700");
});

test("an open edit meets a change", async ({ browser, page }) => {
  await register(page, { chef: true });
  const bob = await housemate(browser, page);
  const [eggs] = await typed(page, "2 eggs");
  await openShopping(page);
  await details(page, "2 eggs").click();
  await page.getByLabel("Amount", { exact: true }).fill("4");
  const change = async (amount: string) =>
    call(bob, "PATCH", "/shopping-list/items/" + eggs.id, {
      version: (await listed(bob)).items[0].version,
      amount,
    });
  await change("12");
  const theirs = page.getByRole("group", { name: "Someone else changed this" });
  await expect(theirs).toContainText("Theirs: 12 eggs");
  await expect(theirs).toContainText("Yours: 4 eggs");
  await page.reload();
  await under(page, "12 eggs", /You changed something and did not save it/);
  await details(page, "12 eggs").click();
  await theirs.getByRole("button", { name: "Keep mine" }).click();
  await button(page, "Save").click();
  await expect(tick(page, "4 eggs")).toBeVisible();

  await details(page, "4 eggs").click();
  await page.getByLabel("Name").fill("Brown eggs");
  const [item] = (await listed(bob)).items;
  await call(bob, "DELETE", "/shopping-list/items/" + item.id, {
    version: item.version,
  });
  const lost = page.getByRole("group", { name: /^Your change of/ });
  await expect(lost).toContainText("is no longer on the list");
  await lost.getByRole("button", { name: "Add as a new thing" }).click();
  await expect(said(page, /^Added/)).toBeVisible();
  await expect
    .poll(async () => (await listed(bob)).items)
    .toMatchObject([{ name: "Brown eggs", amount: "4" }]);
});

test("lost replies and a reload", async ({ page }) => {
  await register(page, { chef: true });
  await seed(page, recipe("Pie", butter("100")));
  await typed(page, "500 g rice");
  await openShopping(page);

  // Each reply is lost twice, and the tab is loaded again between.
  const again = async (path: RegExp, press: () => Promise<void>) => {
    const keys = await loseReplies(page, path);
    await press();
    await expect.poll(() => keys.length).toBeGreaterThan(1);
    expect(new Set(keys).size).toBe(1);
  };
  await again(/shopping-list\/tick$/, () => tick(page, "500 g rice").click());
  await expect(tick(page, "500 g rice")).toBeChecked();
  await again(/shopping-list\/items$/, async () => {
    await input(page).fill("3 lemons");
    await page.keyboard.press("Enter");
  });
  await expect(said(page, "Added 3 lemons")).toBeVisible();
  expect((await listed(page)).items).toHaveLength(2);

  // The purchase is counted before the tab asks again.
  let reloaded = false;
  const buying = await loseReplies(
    page,
    /shopping-list\/receive$/,
    () => !reloaded,
  );
  await inStock(page).click();
  await expect(
    page.getByText("This is not saved yet. It is sent again by itself."),
  ).toBeVisible();
  await call(page, "POST", "/stock/change", {
    ...{ food_id: "food:rice", action: "recalibrate", version: 1 },
    ...{ amount: "90", unit: "g", reason: "Count" },
  });
  // The tab asks by itself every few seconds, so no answer may get through before it is loaded again.
  const before = buying.length;
  page.once("framenavigated", () => (reloaded = true));
  await page.reload();
  await expect(said(page, "Bought 1 thing")).toBeVisible();
  expect(buying.length).toBeGreaterThan(before);
  expect(new Set(buying).size).toBe(1);
  expect(await inStockNow(page, "food:rice")).toBe("90");
  expect((await listed(page)).bought_items).toHaveLength(1);

  await openLibrary(page);
  await button(page, "Pie").click();
  await deeper(await openChoices(page), /More$/).click();
  await again(/shopping-list\/recipes$/, () =>
    button(page, "Add to shopping list").click(),
  );
  await expect(said(page, "Added 1 thing for Pie")).toBeVisible();
  await again(/shopping-list\/recipes\/undo$/, () =>
    undo(page, "Added 1 thing for Pie").click(),
  );
  await expect(said(page, "as it was before")).toBeVisible();
  await expect(place(page, "Shopping")).toHaveAccessibleName(
    "Shopping, 1 to buy",
  );
});

test("offline", async ({ context, page }) => {
  await register(page, { chef: true });
  await typed(page, "2 eggs", "3 lemons");
  await openShopping(page);
  await tick(page, "2 eggs").click();
  await expect(inStock(page)).toBeEnabled();
  await context.setOffline(true);
  await expect(inStock(page)).toHaveAccessibleDescription(/^You are offline/);
  await tick(page, "3 lemons").click();
  await under(page, "3 lemons", /Not saved yet/);
  await expect(tick(page, "3 lemons")).toBeChecked();
  await input(page).fill("tea");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("list", { name: "Being added" })).toContainText(
    "Not saved yet",
  );
  await context.setOffline(false);
  await expect(tick(page, "tea")).toBeVisible();
  await expect(page.getByText("Not saved yet")).toHaveCount(0);
  const { items } = await listed(page);
  expect(items.map(({ ticked_by }) => ticked_by !== null)).toEqual([
    true,
    true,
    false,
  ]);
});

test("the next person sees nothing of it", async ({ page }) => {
  await register(page, { chef: true });
  await typed(page, "2 eggs", "salt", "private jam");
  await openShopping(page);
  await details(page, "2 eggs").click();
  await page.getByLabel("Name").fill("Private eggs");
  await page.keyboard.press("Escape");
  // The sheet gives the focus back once it is gone. Then Enter would open it again.
  await expect(details(page, "2 eggs")).toBeFocused();
  await page.route(/shopping-list\/(items(\/.*)?|tick)$/, (route) =>
    route.abort("failed"),
  );
  await input(page).fill("private tea");
  await page.keyboard.press("Enter");
  await tick(page, "salt").click();
  await expect(page.getByText(/^Not saved yet/).first()).toBeVisible();
  // A removal that got no answer waits too.
  await details(page, "private jam").click();
  await button(page, "Remove private jam").click();
  await page
    .getByRole("dialog", { name: "Remove private jam?" })
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  await expect(details(page, "private jam")).toHaveCount(0);
  expect(await storedText(page)).toContain("private tea");
  expect(await storedText(page)).toContain("private jam");
  // A read that is answered after the sign-out.
  let answer = () => undefined as void;
  const gate = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/shopping-list", async (route) => {
    const reply = await route.fetch();
    await gate;
    await route.fulfill({ response: reply }).catch(() => undefined);
  });
  await signOut(page);
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(await storedText(page)).toBe("{}{}");
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await register(page, { chef: true });
  answer();
  await openShopping(page);
  await expect(page.getByText("Nothing to buy")).toBeVisible();
  await expect(place(page, "Shopping")).toHaveAccessibleName("Shopping");
  expect(await storedText(page)).not.toContain("rivate");
});

test("an old address opens the list, and the old lists are kept", async ({
  page,
}) => {
  await register(page, { chef: true });
  const pie = await seed(page, recipe("Pie", butter("100")));
  const plan = await call<{ version: number }>(
    page,
    "PUT",
    `/recipes/${pie.id}/cooking-plan`,
    {
      ...{ base_revision: pie.revision_id, version: 0, scale: "1" },
      ...{ selections: {}, checked: [], component_choices: [] },
    },
  );
  const old = await call(
    page,
    "POST",
    `/recipes/${pie.id}/cooking-plan/groceries`,
    { version: plan.version },
  );
  await page.goto("/shopping/" + old.id);
  await expect(page.getByText("Nothing to buy")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/shopping");
  const { grocery_lists } = await call<{ grocery_lists: object[] }>(
    page,
    "GET",
    "/groceries",
  );
  expect(grocery_lists).toMatchObject([{ id: old.id }]);
});

/** The list of the design, with offers that need weeks of shopping. */
async function household(page: Page) {
  await register(page, { chef: true });
  // A counted food asks how much was bought.
  await count(page, "food:salt", "0");
  await call(page, "POST", "/shopping-list/recipes", {
    recipes: await Promise.all(
      [
        recipe(
          "Lemon spaghetti",
          pieces("3 lemons", "3", "Lemon", "food:lemon"),
        ),
        recipe(
          "Greek salad",
          line("feta", "200 g feta", "200", ["Feta", "food:feta"]),
        ),
        recipe(
          "Mushroom risotto",
          line("rice", "1000 g arborio rice", "1000", [
            "Arborio rice",
            "food:arborio-rice",
          ]),
          { text: "salt" },
        ),
      ].map(async (document) => ({
        recipe_id: (await seed(page, document)).id,
        scale: "1",
      })),
    ),
  });
  const soup = await seed(page, {
    ...recipe("Roast tomato soup", butter("10")),
  });
  await typed(
    page,
    "a dozen eggs",
    "2-3 onions, organic",
    "candles for Friday",
  );
  const offer = (name: string) => ({
    food: { id: "food:" + name.toLowerCase(), name },
  });
  await page.route("**/api/shopping-offers?*", (route) =>
    route.fulfill({
      json: {
        ...{ week: [], buy_soon: [], buy_too_truncated: false },
        usual: ["Milk", "Bread", "Banana", "Yogurt"].map((name) => ({
          ...offer(name),
          purchase_day_count: 5,
        })),
        buy_too: [
          {
            ...offer("Cream"),
            recipes: [{ id: soup.id, title: "Roast tomato soup" }],
          },
        ],
      },
    }),
  );
  await openShopping(page);
  await expect(page.getByText("Buy cream too?")).toBeVisible();
}

test.describe("readable, reachable and not sideways", () => {
  onEachDevice(() => {
    test("the list and its sheets", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await household(page);
      await tick(page, "3 lemons").click();
      await tick(page, "salt").click();
      await expect(inStock(page)).toBeVisible();
      const check = async () => {
        await expectReadable(page);
        await expectTouchable(page);
        await expectNoSideways(page);
      };
      await check();
      for (const control of await page
        .locator("main")
        .getByRole("button")
        .or(page.locator("main").getByRole("checkbox"))
        .all())
        await expect(control).toHaveAccessibleName(/\S/);
      await expect(page.locator("main")).not.toContainText(
        /food:|category:|[0-9a-f]{8}-/,
      );
      await details(page, "1 dozen eggs").click();
      await expect(page.getByLabel("Name")).toBeVisible();
      await check();
      await page.keyboard.press("Escape");
      await inStock(page).click();
      await expect(page.getByLabel("Amount of salt")).toBeVisible();
      // The message covers nothing of the sheet that opened with it.
      const box = async (of: Locator) => (await of.boundingBox())!;
      const message = await box(said(page, /^Bought/));
      const sheet = await box(
        page.getByRole("dialog", { name: "How much did you buy?" }),
      );
      const over =
        message.y + message.height > sheet.y &&
        message.x + message.width > sheet.x;
      if (page.viewportSize()!.width < 700) expect(over).toBe(false);
      await button(page, "Close message").click();
      await expect(said(page, /^Bought/)).toHaveCount(0);
      // High enough that the bar at the bottom covers no words behind the sheet.
      await page.setViewportSize({ ...page.viewportSize()!, height: 1400 });
      await check();
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(
        0,
      );
    });
  });

  test("with large text", async ({ page }) => {
    await page.setViewportSize(SCREENS.phone);
    await household(page);
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    await tick(page, "salt").click();
    await expect(inStock(page)).toBeVisible();
    await expectNoSideways(page);
    await expectTouchable(page);
    await details(page, "1 dozen eggs").click();
    await expect(page.getByLabel("Name")).toBeVisible();
    await expectNoSideways(page);
  });
});

for (const [device, viewport] of Object.entries(SCREENS))
  for (const colorScheme of ["light", "dark"] as const)
    test(`pictures · ${device} · ${colorScheme}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      const name = (what: string) => `${what}-${viewport.width}-${colorScheme}`;
      await household(page);
      await tick(page, "3 lemons").click();
      await tick(page, "200 g feta").click();
      await expect(inStock(page)).toHaveText("Put 2 things in stock");
      await page.mouse.move(0, 0);
      await page.evaluate(() => window.scrollTo(0, 0));
      await shot(page, name("list"));
      await details(page, "1 dozen eggs").click();
      await expect(page.getByLabel("Name")).toBeVisible();
      await shot(page, name("details"));
      await page.keyboard.press("Escape");
      await tick(page, "salt").click();
      await inStock(page).click();
      await expect(page.getByLabel("Amount of salt")).toBeVisible();
      await shot(page, name("amount"));
      await page.keyboard.press("Escape");
      await page.getByText("Bought lately").click();
      await expect(button(page, /^Take back/).first()).toBeVisible();
      await button(page, /^Take back/)
        .first()
        .scrollIntoViewIfNeeded();
      await shot(page, name("bought"));
    });
