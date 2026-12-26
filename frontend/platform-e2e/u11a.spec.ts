import { expect, type Locator, type Page } from "@playwright/test";
import { call, focusShows, press as byKey, twoDevices } from "./cooking";
import { register, SCREENS, signOut, storedText, tap, test } from "./fixtures";
import { openChoices, recipeLoaded, saveChoices } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import { counted, level } from "./pantry";
import { savedPasta } from "./pasta";
import { housemate, inStockNow, listed } from "./shopping";

// Pasta serves 4 and takes “100 g butter or olive oil” and “2 eggs”. See pasta.ts.

const button = (part: Page | Locator, name: string | RegExp) =>
  part.getByRole("button", { name });
const cook = (page: Page) =>
  page.getByRole("button", { name: "Cook", exact: true });
const save = (section: Locator) =>
  section.getByRole("button", { name: "Save", exact: true });
const strip = (page: Page) =>
  page.getByRole("region", { name: "What is missing" });
const lines = (page: Page) =>
  page.getByRole("region", { name: "Ingredients", exact: true });
const UNSAVED = "Your changes are not saved, so Cook does not use them";
const KEEPS = "This cook keeps its choices. Amounts can be changed at Finish";

const open = async (page: Page, { id }: { id: string }) => {
  await page.goto("/recipes/" + id);
  await recipeLoaded(page);
};
/** Someone in chef mode with Pasta, and with everything for it unless told otherwise. */
async function kitchen(
  page: Page,
  { butter = "500", oil = "500", linked = false } = {},
) {
  await register(page, { chef: true });
  const made = await savedPasta(page, { linked });
  await counted(page, "food:butter", butter);
  await counted(page, "food:olive-oil", oil);
  await counted(page, "food:egg", "6", "unit");
  await level(page, "food:parsley", "full");
  await open(page, made);
  return made;
}
/** Takes one of the foods that the fat of Pasta may be. */
async function take(
  section: Locator,
  food: string,
  press = (control: Locator) => control.click(),
) {
  const fat = button(section, /^(butter|olive oil|ghee) /);
  if ((await fat.getAttribute("aria-expanded")) !== "true") await press(fat);
  await press(section.getByRole("radio", { name: new RegExp("^" + food) }));
  await expect(fat).toContainText(food);
}
/** The section with olive oil taken, and nothing saved yet. */
async function oilTaken(page: Page) {
  const section = await openChoices(page);
  await take(section, "olive oil");
  return section;
}
/** What nobody chose in Pasta, but with butter chosen. */
async function butterOf(page: Page, { id }: { id: string }) {
  const { selections, requirements } = await call<{
    selections: Record<string, object>;
    requirements: Array<{ id: string; choices: Array<{ id: string }> }>;
  }>(page, "GET", `/recipes/${id}/cooking-plan`);
  const [{ id: fat, choices }] = requirements;
  selections[fat] = {
    ...selections[fat],
    ...{ choice_id: choices[0].id, explicit: true, stock_food_id: null },
  };
  return selections;
}
/** Records the cook as it was. Just after Cook, a press on Finish does nothing. */
async function finish(page: Page) {
  const done = page.getByRole("button", { name: "Done", exact: true });
  await expect(async () => {
    if (!(await done.count()))
      await page
        .getByRole("article")
        .getByRole("button", { name: "Finish" })
        .click({ timeout: 500 });
    await expect(done).toBeVisible({ timeout: 2000 });
  }).toPass();
  await done.click();
  await expect(
    page.getByRole("dialog").filter({ hasText: /^Saved/ }),
  ).toBeVisible();
}
type Session = {
  id: string;
  parts: Array<{ scale: string; recipe_id: string }>;
};
const cooks = async (page: Page) =>
  (await call<{ cook_sessions: Session[] }>(page, "GET", "/cook-sessions"))
    .cook_sessions;
const plan = async (page: Page, { id }: { id: string }) => {
  const { version, scale } = await call<{ version: number; scale: string }>(
    page,
    ...(["GET", `/recipes/${id}/cooking-plan`] as const),
  );
  return { version, scale };
};
/** Loses the first request of this kind, or only its reply if it `arrives`. */
async function loseFirst(
  page: Page,
  path: string,
  method: string,
  arrives = true,
) {
  const sent: unknown[] = [];
  await page.route(path, async (route) => {
    if (route.request().method() !== method) return route.fallback();
    sent.push(route.request().postDataJSON());
    // A reload can end the request first.
    if (sent.length > 1) return route.continue().catch(() => undefined);
    if (arrives) await route.fetch();
    await route.abort("failed").catch(() => undefined);
  });
  return sent;
}

test("cook with olive oil at 6 servings", async ({ page }) => {
  const made = await kitchen(page);
  await expect(page.getByText("Change what I use")).toHaveCount(0);
  const section = await openChoices(page);
  await expect(section).toBeFocused();
  await expect(section).toContainText("You have everything");
  await expect(button(section, /^butter 100 g/)).toContainText("On hand");
  await take(section, "olive oil");
  // The page follows what is saved.
  await expect(lines(page)).not.toContainText("Plan:");
  await saveChoices(section);
  await expect(lines(page)).toContainText("olive oil");
  const kept = await plan(page, made);
  expect(kept.scale).toBe("1");
  await page.reload();
  await recipeLoaded(page);
  await button(page, "More servings").click();
  await button(page, "More servings").click();
  await expect(lines(page)).toContainText("150 g olive oil");
  await cook(page).click();
  await expect(page.getByText(KEEPS).first()).toBeVisible();
  const [started, ...others] = await cooks(page);
  expect(others).toEqual([]);
  expect(started.parts).toMatchObject([{ recipe_id: made.id, scale: "3/2" }]);
  // Nothing leaves stock before Finish, and the choices are there for the next cook.
  expect(await inStockNow(page, "food:olive-oil")).toBe("500");
  expect(await plan(page, made)).toEqual(kept);
  await finish(page);
  expect(await inStockNow(page, "food:olive-oil")).toBe("350");
  expect(await inStockNow(page, "food:butter")).toBe("500");
});

test("ghee for butter until Finish", async ({ page }) => {
  await kitchen(page);
  const section = await openChoices(page);
  await button(section, /^butter /).click();
  await section.getByRole("radio", { name: "Something else" }).click();
  await section.getByLabel("What you use instead of butter").fill("ghee");
  await section.getByLabel("How much ghee, as a share").fill("3/4");
  await expect(button(section, /^ghee 75 g/)).toContainText("Not sure");
  await expect(section).toContainText("Nothing is taken from stock for ghee.");
  await saveChoices(section);
  await expect(strip(page)).toContainText("ghee");
  await expect(strip(page)).not.toContainText("butter");
  await button(strip(page), /^Add to Shopping/).click();
  await expect
    .poll(async () => (await listed(page)).items)
    .toMatchObject([{ name: "ghee", amount: "75" }]);
  await cook(page).click();
  await finish(page);
  expect(await inStockNow(page, "food:butter")).toBe("500");
  expect(await inStockNow(page, "food:egg")).toBe("4");
});

test("unsaved, saved and removed choices", async ({ page }) => {
  const made = await kitchen(page, { butter: "0" });
  // Stock picks the oil already, so the cook leaves out nothing it lacks.
  await expect(strip(page)).toContainText("You have everything");
  let section = await openChoices(page);
  await take(section, "butter");
  await expect(section).toContainText("Missing butter");
  await expect(page.getByText(UNSAVED)).toBeVisible();
  await expect(strip(page)).toContainText("You have everything");
  await page.reload();
  section = await openChoices(page);
  await expect(section).toContainText("Missing butter");
  await saveChoices(section);
  await expect(page.getByText(UNSAVED)).toHaveCount(0);
  await expect(strip(page)).toContainText("Missing butter");
  // Cooking with what is saved leaves what is not saved where it is.
  await take(section, "olive oil");
  await cook(page).click();
  await expect(section).toContainText(
    "What you change here is for the next cook",
  );
  await expect(button(section, /^olive oil /)).toBeVisible();
  await expect(strip(page)).toContainText("Missing butter");
  await section.locator("summary").filter({ hasText: /More$/ }).click();
  await button(section, "Go back to the recipe").click();
  await button(page, "Remove my choices").click();
  await expect(section).toContainText(
    "Cook follows the recipe as it is written",
  );
  expect(await plan(page, made)).toMatchObject({ version: 0 });
});

test("a lost Save", async ({ page }) => {
  const made = await kitchen(page);
  const sent = await loseFirst(page, "**/cooking-plan", "PUT");
  const section = await oilTaken(page);
  await save(section).click();
  await expect(section).toContainText("your choices may not be saved");
  const { version } = await plan(page, made);
  await saveChoices(section);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect((await plan(page, made)).version).toBe(version);
});

test("a Save that never arrived, after a reload", async ({ page }) => {
  await kitchen(page);
  const sent = await loseFirst(page, "**/cooking-plan", "PUT", false);
  await save(await oilTaken(page)).click();
  await expect(page.getByText(/your choices may not be saved/)).toBeVisible();
  await page.reload();
  const section = await openChoices(page);
  await expect(section).toContainText("your choices may not be saved");
  await saveChoices(section);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
});

test("a lost Cook and a reload", async ({ page }) => {
  await kitchen(page);
  await saveChoices(await oilTaken(page));
  const sent = await loseFirst(page, "**/cook-sessions", "POST");
  await cook(page).click();
  await expect.poll(() => sent.length).toBeGreaterThan(0);
  await page.reload();
  await recipeLoaded(page);
  await expect(page.getByText(KEEPS).first()).toBeVisible();
  for (const body of sent) expect(body).toEqual(sent[0]);
  expect(await cooks(page)).toHaveLength(1);
  await expect(lines(page)).toContainText("olive oil");
});

test("choices changed on the phone", async ({ browser, page }) => {
  const phone = await twoDevices(browser, page, { viewport: SCREENS.phone });
  const made = await savedPasta(page, { linked: false });
  await open(page, made);
  await open(phone, made);
  const section = await openChoices(page);
  await button(section, /^butter /).click();
  await section.getByRole("radio", { name: "Something else" }).click();
  await section.getByLabel("What you use instead of butter").fill("ghee");
  await saveChoices(await oilTaken(phone));

  await save(section).click();
  await expect(section).toContainText(
    "Your choices were changed on another device",
  );
  await expect(section).toContainText("butter: olive oil there, ghee here");
  await expect(save(section)).toBeDisabled();
  await button(section, "Keep mine and save").click();
  await expect(section).toContainText("Saved as your cooking plan");

  // The phone still shows the oil, so its first press starts nothing.
  await cook(phone).click();
  await expect(phone.getByRole("article")).toContainText(
    "Your saved choices had changed",
  );
  expect(await cooks(phone)).toEqual([]);
  await expect(lines(phone)).toContainText("ghee");
  await cook(phone).click();
  await expect(phone.getByText(KEEPS).first()).toBeVisible();
  expect(await cooks(phone)).toHaveLength(1);
  await phone.context().close();
});

test("the choices of one person, and the cook of both", async ({
  browser,
  page,
}) => {
  const made = await kitchen(page, { butter: "0", oil: "100" });
  await saveChoices(await oilTaken(page));
  const other = await housemate(browser, page);
  await call(other, "PUT", `/recipes/${made.id}/cooking-plan`, {
    ...{ version: 0, base_revision: made.revision_id, scale: "1" },
    selections: await butterOf(other, made),
    ...{ checked: [], component_choices: [] },
  });
  await open(other, made);
  await expect(strip(other)).toContainText("Missing butter");
  await cook(page).click();
  await expect(page.getByText(KEEPS).first()).toBeVisible();
  // Now both cook with the oil, and no butter is missing.
  await expect(other.getByText(KEEPS).first()).toBeVisible();
  await expect(strip(other)).not.toContainText("Missing butter");
  await expect(lines(other)).toContainText("olive oil");
  // Shopping gets what this cook would lack for one more, and not the butter of the other plan.
  await button(other, "More servings").click();
  await expect(strip(other)).toContainText("Missing olive oil");
  await button(strip(other), /^Add to Shopping/).click();
  await expect
    .poll(async () => (await listed(other)).items)
    .toMatchObject([{ name: "Olive oil", amount: "25" }]);
  await other.context().close();
});

test("a recipe that was changed after the choices were saved", async ({
  page,
}) => {
  const made = await kitchen(page);
  await saveChoices(await oilTaken(page));
  await call(page, "PUT", "/recipes/" + made.id, {
    base_revision: made.revision_id,
    document: { ...made.document, title: "Better pasta" },
  });
  await cook(page).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Better pasta",
  );
  expect(await cooks(page)).toEqual([]);
  await expect(page.getByRole("article")).toContainText(
    "The recipe changed after you saved your cooking plan, so Cook does not use it",
  );
  await expect(lines(page)).not.toContainText("olive oil 100");
  const section = page.getByRole("group", { name: "Change what I use" });
  await button(section, "Use them with the recipe as it is now").click();
  await expect(button(section, /^olive oil 100 g/)).toBeVisible();
  await expect(page.getByText(UNSAVED)).toBeVisible();
  await saveChoices(section);
  await expect(lines(page)).toContainText("Plan: 100 g olive oil");
});

test("a recipe and choices that both changed on another device", async ({
  page,
}) => {
  const made = await kitchen(page);
  const now = await call<{ revision_id: string }>(
    page,
    ...(["PUT", "/recipes/" + made.id] as const),
    {
      base_revision: made.revision_id,
      document: { ...made.document, title: "Better pasta" },
    },
  );
  const selections = await butterOf(page, made);
  await call(page, "PUT", `/recipes/${made.id}/cooking-plan`, {
    ...{ version: 0, base_revision: now.revision_id, scale: "2", selections },
    ...{ checked: [], component_choices: [] },
  });
  await cook(page).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Better pasta",
  );
  await expect(page.getByRole("article")).not.toContainText(
    "still shows the earlier one",
  );
  expect(await cooks(page)).toEqual([]);
  await cook(page).click();
  await expect(page.getByText(KEEPS).first()).toBeVisible();
  expect(await cooks(page)).toHaveLength(1);
});

test("signing out clears what was not saved", async ({ page }) => {
  await kitchen(page);
  await oilTaken(page);
  await expect(page.getByText(UNSAVED)).toBeVisible();
  await signOut(page);
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(await storedText(page)).not.toContain("choice_id");
});

test("the whole way by keyboard", async ({ page }) => {
  await kitchen(page);
  const section = await openChoices(page, (control) => byKey(page, control));
  await byKey(page, button(section, /^butter /));
  const radios = section.getByRole("radio");
  await expect(async () => {
    await page.keyboard.press("Tab");
    await expect(radios.first()).toBeFocused({ timeout: 200 });
  }).toPass();
  expect(await focusShows(page)).toBe(true);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(button(section, /^olive oil 100 g/)).toBeVisible();
  await saveChoices(section, (control) => byKey(page, control));
  await byKey(page, cook(page));
  await expect(page.getByText(KEEPS).first()).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("the whole way by touch", async ({ page }) => {
    await kitchen(page);
    const section = await openChoices(page, tap);
    await take(section, "olive oil", tap);
    await saveChoices(section, tap);
    await tap(cook(page));
    await expect(page.getByText(KEEPS).first()).toBeVisible();
  });
});

test("every size, light and dark", async ({ page }) => {
  await kitchen(page, { butter: "0", linked: true });
  const section = await openChoices(page);
  const check = async () => {
    for (const size of [
      SCREENS.phone,
      { width: 768, height: 1024 },
      SCREENS.desktop,
    ]) {
      await page.setViewportSize(size);
      await expectNoSideways(page);
      await expectTouchable(page);
    }
    await page.setViewportSize(SCREENS.phone);
    await expectReadable(page);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await expectNoSideways(page);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "";
    });
  };
  await button(section, /^olive oil /).click();
  await section.getByRole("radio", { name: "Something else" }).click();
  await section.getByLabel("What you use instead of butter").fill("ghee");
  await expect(button(section, /^ghee /)).toContainText("Not sure");
  await check();
  await button(section, /^Red sauce /).click();
  await section.locator("summary").filter({ hasText: /More$/ }).click();
  await check();
});

/** Pasta with a plan for 8 servings, on a page whose plan stays away until `arrive`. */
async function slowPlan(page: Page) {
  const made = await kitchen(page);
  const path = `/recipes/${made.id}/cooking-plan`;
  const plan = await call<Record<string, unknown>>(page, "GET", path);
  await call(page, "PUT", path, {
    ...{ operation_id: "plan " + made.id, scale: "2" },
    ...{ base_revision: plan.revision_id, version: plan.version },
    ...{ selections: plan.selections, checked: plan.checked },
    component_choices: plan.component_choices,
  });
  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
  await page.route("**/api" + path, async (route) => {
    await arrived;
    await route.continue();
  });
  // The page opens without the plan after 2 seconds.
  await page.goto("/recipes/" + made.id);
  await expect(cook(page)).toBeVisible();
  await expect(lines(page)).toContainText("100 g butter");
  return { arrive: () => arrive() };
}
const scalesCooked = async (page: Page) =>
  (
    await call<{ cook_sessions: Array<{ parts: Array<{ scale: string }> }> }>(
      page,
      "GET",
      "/cook-sessions",
    )
  ).cook_sessions.map(({ parts }) => parts[0].scale);

test("a cooking plan that comes after the buttons", async ({ page }) => {
  const { arrive } = await slowPlan(page);
  arrive();
  await expect(
    page.getByText("Your cooking plan is for 8 servings."),
  ).toBeVisible();
  // It moves no amounts under a reader.
  await expect(lines(page)).toContainText("100 g butter");
  await button(page, "Show 8 servings").click();
  await expect(lines(page)).toContainText("200 g butter");
});

test("Cook before the cooking plan is there", async ({ page }) => {
  const { arrive } = await slowPlan(page);
  await cook(page).click();
  await expect(button(page, "Starting…")).toBeVisible();
  expect(await scalesCooked(page)).toEqual([]);
  arrive();
  await expect(
    page.getByText("Cooking for 8 servings, as in your cooking plan."),
  ).toBeVisible();
  await expect(lines(page)).toContainText("200 g butter");
  await expect(page.getByText(KEEPS).first()).toBeVisible();
  expect(await scalesCooked(page)).toEqual(["2"]);
});
