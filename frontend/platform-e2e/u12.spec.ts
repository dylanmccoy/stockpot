import { mkdirSync } from "node:fs";
import { expect, type Locator, type Page } from "@playwright/test";
import {
  BUTTER,
  button,
  butter,
  call,
  count,
  dish,
  line,
  press,
  seed,
  tabTo,
  type Seeded,
} from "./dinners";
import { onEachDevice, place, register, SCREENS, tap, test } from "./fixtures";
import { fromMenu, recipeLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";
import { housemate, inStockNow, listed, said, typed } from "./shopping";

// The page behind Finish, as a cook in chef mode meets it, and the past cooks.

const NAME = "Weeknight chicken curry";
const FOODS: Array<[food: string, id: string, grams: string]> = [
  ["Butter", BUTTER[1]!, "50"],
  ["Garlic", "food:garlic", "15"],
  ["Olive oil", "food:olive-oil", "30"],
];
const curry = (title = NAME) => ({
  title,
  ingredients: FOODS.map(([food, id, grams]) =>
    line(id.slice(5), `${grams} g ${food.toLowerCase()}`, grams, [food, id]),
  ),
  steps: [{ text: "Simmer." }],
});
const rice = { ...curry("Rice"), ingredients: [butter("10")] };

/** Starts a cook of one recipe away from the screen under test. */
const start = (page: Page, made: Seeded) =>
  call<{ id: string }>(page, "POST", "/cook-sessions", {
    recipe_id: made.id,
    scale: "1",
  });
/** A cook in a kitchen with 500 g of each food of the curry. */
async function kitchen(page: Page) {
  await register(page, { chef: true });
  for (const [, id] of FOODS) await count(page, id, "500");
  const made = await seed(page, curry());
  return { made, cook: await start(page, made) };
}
/** Sunday dinner of Curry and Rice, as a saved meal and on the stove. */
async function sunday(page: Page) {
  await register(page, { chef: true });
  for (const [, id] of FOODS) await count(page, id, "500");
  const made = [await seed(page, curry("Curry")), await seed(page, rice)];
  const meal = await call<{
    id: string;
    version: number;
    dishes: Array<{ id: string } & Record<string, unknown>>;
  }>(page, "POST", "/meals", {
    ...{ name: "Sunday dinner", multiplier: "1" },
    dishes: made.map((each) => dish(each)),
  });
  const dishes = meal.dishes.map(({ id }, index) => ({
    ...{ ...dish(made[index]), id, included: true },
    ...{ selections: {}, component_choices: [] },
  }));
  const body = { multiplier: "1", dishes };
  const { preview_digest } = await call<{ preview_digest: string }>(
    page,
    "POST",
    "/meals/preview",
    body,
  );
  const cook = await call<{ id: string }>(page, "POST", "/cook-sessions", {
    ...{ ...body, preview_digest, meal_id: meal.id, version: meal.version },
  });
  return { meal, cook };
}
const finishAt = (id: string) => `/cooking/${id}/finish`;
const done = (page: Page) => button(page, "Done");
const face = (page: Page, words: string, name = NAME) =>
  button(page, `${words} for ${name}`);
/** The line just above Done. It opens the list. */
const stock = (page: Page) =>
  page
    .locator("summary")
    .filter({ hasText: /leaves? stock|does not lower stock/ });
/** Opens the page and waits until it knows what leaves stock. */
async function open(page: Page, id: string) {
  await page.goto(finishAt(id));
  await expect(done(page)).toBeEnabled();
}
type ListedCook = {
  id: string;
  dishes: Array<{ rating: number | null; note: string | null }>;
};
const records = async (page: Page) =>
  (
    await call<{ cook_records: ListedCook[] }>(
      page,
      "GET",
      "/cook-records/meals",
    )
  ).cook_records;
/** What there is of a food, also when that is nothing. */
async function balance(page: Page, food: string) {
  const { foods } = await call<{
    foods: Array<{ id: string; balances: Array<{ value: string }> }>;
  }>(page, "GET", "/stock?view=all");
  return foods.find(({ id }) => id === food)?.balances[0]?.value;
}
/** Tomorrow's lunch as the page says it, such as “Saturday lunch”. */
const lunch = (page: Page) =>
  page.evaluate(() => {
    const day = new Date();
    day.setDate(day.getDate() + 1);
    return day.toLocaleDateString("en-GB", { weekday: "long" }) + " lunch";
  });
/** A picture of the whole page, as high as it is, so that nothing at the bottom covers it. */
const shot = async (page: Page, name: string) => {
  mkdirSync("shots/u12", { recursive: true });
  const size = page.viewportSize()!;
  const height = await page.evaluate(() => {
    scrollTo(0, 0);
    return document.documentElement.scrollHeight;
  });
  await page.setViewportSize({ ...size, height });
  await page.screenshot({ path: `shots/u12/${name}.png` });
  await page.setViewportSize(size);
};
/** Loses the reply to the first Done. The server does it if it `arrives`. */
async function loseDone(page: Page, arrives: boolean) {
  const sent: unknown[] = [];
  await page.route("**/complete", async (route) => {
    sent.push(route.request().postDataJSON());
    if (sent.length > 1) return route.continue();
    if (arrives) await route.fetch();
    await route.abort("failed");
  });
  return sent;
}

test("Done with nothing answered", async ({ page }) => {
  const { made, cook } = await kitchen(page);
  await open(page, cook.id);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "How was the curry?",
  );
  await expect(stock(page)).toContainText("3 amounts leave stock");
  await done(page).click();
  await expect(said(page, /^Saved/)).toBeVisible();
  expect(await inStockNow(page, BUTTER[1]!)).toBe("450");
  expect(await records(page)).toMatchObject([
    { dishes: [{ rating: null, note: null }] },
  ]);
  const { revisions } = await call<{ revisions: unknown[] }>(
    page,
    "GET",
    `/recipes/${made.id}/history`,
  );
  expect(revisions).toHaveLength(1);
});

test("ran out and leftovers", async ({ page }) => {
  const { cook } = await kitchen(page);
  await typed(page, "Garlic");
  await open(page, cook.id);
  await button(page, "Butter").click();
  await button(page, "Garlic").click();
  await button(page, "More leftovers of " + NAME).click();
  await button(page, "More leftovers of " + NAME).click();
  const when = await lunch(page);
  await expect(page.getByText("Goes to " + when)).toBeVisible();
  await done(page).click();
  await expect(said(page, "Butter added to Shopping")).toBeVisible();
  await expect(said(page, "Garlic is already on the list")).toBeVisible();
  await expect(said(page, "2 portions go to " + when)).toBeVisible();
  expect(await balance(page, BUTTER[1]!)).toBe("0");
  const { items } = await listed(page);
  expect(items.map(({ name }) => name.toLowerCase()).sort()).toEqual([
    "butter",
    "garlic",
  ]);
  const day = await page.evaluate(() => {
    const at = new Date();
    at.setDate(at.getDate() + 1);
    return [at.getFullYear(), at.getMonth() + 1, at.getDate()]
      .map((part) => String(part).padStart(2, "0"))
      .join("-");
  });
  const { planned_meals } = await call<{ planned_meals: unknown[] }>(
    page,
    "GET",
    `/planned-meals?start_on=${day}&end_on=${day}`,
  );
  expect(planned_meals).toMatchObject([{ slot: "lunch", portions: 2 }]);
});

test("without lowering stock", async ({ page }) => {
  const { cook } = await kitchen(page);
  await open(page, cook.id);
  await button(page, "Garlic").click();
  await stock(page).click();
  await page.getByLabel("Lower stock by what was used").uncheck();
  await expect(stock(page)).toContainText("This cook does not lower stock");
  await done(page).click();
  await expect(said(page, /^Saved/)).toBeVisible();
  expect(await inStockNow(page, BUTTER[1]!)).toBe("500");
  expect(await balance(page, "food:garlic")).toBe("0");
  await page.goto(finishAt(cook.id));
  await expect(
    page.getByText("Stock of Garlic went from 500 g to 0 g"),
  ).toBeVisible();
});

onEachDevice(() =>
  test("finished without lowering stock, by touch", async ({ page }) => {
    const { cook } = await kitchen(page);
    await page.goto(finishAt(cook.id));
    await stock(page).tap();
    await page.getByLabel("Lower stock by what was used").tap();
    await expect(stock(page)).toContainText("This cook does not lower stock");
    await done(page).tap();
    await expect(said(page, /^Saved/)).toBeVisible();
    await expect.poll(async () => (await records(page)).length).toBe(1);
    for (const [, id] of FOODS) expect(await balance(page, id)).toBe("500");
  }),
);

test("every Finish opens the page, and Back does not", async ({ page }) => {
  const { made, cook } = await kitchen(page);
  await page.goto("/recipes/" + made.id);
  await recipeLoaded(page);
  await page
    .getByRole("article")
    .getByRole("button", { name: "Finish" })
    .click();
  await expect(page).toHaveURL(finishAt(cook.id));
  await page.goto("/cooking/" + cook.id);
  await page.getByRole("link", { name: "Finish", exact: true }).click();
  await expect(page).toHaveURL(finishAt(cook.id));
  await page.goto("/recipes/" + made.id);
  await page.goto(`/cooking/${cook.id}#finish`);
  await expect(page).toHaveURL(finishAt(cook.id));
  await done(page).click();
  await expect(page).toHaveURL("/meals");
  await page.goBack();
  await expect(page).toHaveURL("/recipes/" + made.id);
  // The address of the form shows the record now.
  await page.goto(finishAt(cook.id));
  await expect(page.getByText(/finished this cook on/)).toBeVisible();
  await expect(done(page)).toHaveCount(0);
});

test("answers after leaving and a reload", async ({ page }) => {
  const { cook } = await kitchen(page);
  await open(page, cook.id);
  await face(page, "Clean plates").click();
  await button(page, "Garlic").click();
  await button(page, "More leftovers of " + NAME).click();
  await page.getByLabel(/^Note for next time/).fill("Less salt");
  await stock(page).click();
  const amount = page.getByLabel(/^Amount used .* of Butter/);
  await page
    .locator("summary")
    .filter({ hasText: /^.?.?Butter/ })
    .click();
  await amount.fill("40");
  const still = async () => {
    await expect(done(page)).toBeEnabled();
    await expect(face(page, "Clean plates")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(button(page, "Garlic")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      page.getByText("Goes to " + (await lunch(page))),
    ).toBeVisible();
    await expect(page.getByLabel(/^Note for next time/)).toHaveValue(
      "Less salt",
    );
    await expect(amount).toHaveValue("40");
  };
  await place(page, "Shopping").click();
  await expect(page).toHaveURL("/shopping");
  await page.goBack();
  await still();
  await page.reload();
  await still();
  await done(page).click();
  await expect(said(page, /^Saved/)).toBeVisible();
  expect(await inStockNow(page, BUTTER[1]!)).toBe("460");
});

test("answering saves nothing, and no revision is made", async ({ page }) => {
  const { cook } = await kitchen(page);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && !/cook-reviews$/.test(request.url()))
      writes.push(request.url());
  });
  await open(page, cook.id);
  await face(page, "Not again").click();
  await button(page, "Butter").click();
  await button(page, "More leftovers of " + NAME).click();
  await stock(page).click();
  await page.getByLabel("Lower stock by what was used").uncheck();
  expect(writes).toEqual([]);
  expect(await inStockNow(page, BUTTER[1]!)).toBe("500");
  expect(await records(page)).toEqual([]);
  expect((await listed(page)).items).toEqual([]);
});

test("dropped and finished elsewhere", async ({ browser, page }) => {
  const { made, cook } = await kitchen(page);
  const other = await housemate(browser, page);
  const answered = async () => {
    await face(page, "Clean plates").click();
    await page.getByLabel(/^Note for next time/).fill("Less salt");
  };
  const notSaved = async () => {
    await expect(done(page)).toHaveCount(0);
    await expect(page.getByText("Your answers are not saved:")).toBeVisible();
    await expect(page.getByText(NAME + ": Clean plates")).toBeVisible();
    await expect(page.getByText(/Less salt/)).toBeVisible();
  };
  await open(page, cook.id);
  await answered();
  const { version } = await call<{ version: number }>(
    other,
    "GET",
    "/cook-sessions/" + cook.id,
  );
  await call(other, "POST", `/cook-sessions/${cook.id}/abandon`, { version });
  await expect(page.getByText("This cook was dropped")).toBeVisible();
  await notSaved();

  const second = await start(page, made);
  await open(page, second.id);
  await answered();
  await open(other, second.id);
  await done(other).click();
  await expect(page.getByText(/^bob_.* finished this cook on/)).toBeVisible();
  await notSaved();
  await expect(page.getByText("Butter 50 g")).toBeVisible();

  // Taken back, the old address leads to the copy.
  await said(other, /^Saved/)
    .getByRole("button", { name: "Undo" })
    .click();
  await expect(other).toHaveURL(/\/cooking\/.+\/finish$/);
  await expect(other).not.toHaveURL(finishAt(second.id));
  await page.goto(finishAt(second.id));
  await expect(page.getByText(/^bob_.* took this cook back/)).toBeVisible();
  await page.getByRole("link", { name: "Go on with it" }).click();
  await expect(done(page)).toBeEnabled();
  await other.context().close();
});

test("Curry now and Rice later", async ({ page }) => {
  const { cook } = await sunday(page);
  await open(page, cook.id);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "How was the meal?",
  );
  await face(page, "Clean plates", "Curry").click();
  await face(page, "Not again", "Rice").click();
  await stock(page).click();
  await page.getByLabel("Rice", { exact: true }).uncheck();
  await expect(done(page)).toBeEnabled();
  await done(page).click();
  const words = said(page, "Saved for Curry. Rice is still open");
  await expect(words).toBeVisible();
  await expect(words.getByRole("button", { name: "Undo" })).toHaveCount(0);
  await expect(page).toHaveURL("/cooking/" + cook.id);
  await open(page, cook.id);
  await expect(face(page, "Clean plates", "Curry")).toHaveCount(0);
  await expect(face(page, "Not again", "Rice")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await done(page).click();
  await expect(page).toHaveURL("/meals");
  await expect(said(page, "Saved")).toBeVisible();
  await expect(button(page, "Undo")).toHaveCount(0);
  expect(await records(page)).toHaveLength(2);
  expect(await inStockNow(page, BUTTER[1]!)).toBe("440");
});

/** Changes the stock of a food from somewhere else. */
const adjust = async (page: Page, food_id: string, amount: string) => {
  const { foods } = await call<{
    foods: Array<{ id: string; balances: Array<{ version: number }> }>;
  }>(page, "GET", "/stock");
  const [{ version }] = foods.find(({ id }) => id === food_id)!.balances;
  await call(page, "POST", "/stock/change", {
    ...{ food_id, action: "recalibrate", version, amount, unit: "g" },
    reason: "Count",
  });
};

test("stock changed on the other device", async ({ page }) => {
  const { cook } = await kitchen(page);
  await open(page, cook.id);
  await face(page, "Clean plates").click();
  await button(page, "Garlic").click();
  await adjust(page, "food:garlic", "550");
  await adjust(page, BUTTER[1]!, "20");
  await done(page).click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("Nothing is saved yet");
  await expect(alert).toContainText("Butter: 20 g, was 50 g");
  await expect(alert).toContainText("The stock of Garlic changed");
  expect(await records(page)).toEqual([]);
  await expect(button(page, "Garlic")).toHaveAttribute("aria-pressed", "false");
  await expect(face(page, "Clean plates")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // More of a food changes nothing that this cook takes, so one press is enough.
  await adjust(page, "food:olive-oil", "600");
  await done(page).click();
  await expect(said(page, /^Saved/)).toBeVisible();
  expect(await inStockNow(page, "food:garlic")).toBe("535");
  expect(await inStockNow(page, "food:olive-oil")).toBe("570");
  expect(await balance(page, BUTTER[1]!)).toBe("0");
});

test("a lost Done and a reload make one record", async ({ page }) => {
  const { cook } = await kitchen(page);
  await open(page, cook.id);
  await face(page, "Clean plates").click();
  const sent = await loseDone(page, false);
  await done(page).click();
  await expect(page.getByRole("alert")).toContainText(
    "this cook may not be saved",
  );
  await page.reload();
  await expect(done(page)).toBeEnabled();
  await expect(page.getByRole("alert")).toContainText(
    "this cook may not be saved",
  );
  await done(page).click();
  await expect(page).toHaveURL("/meals");
  expect(sent[1]).toEqual(sent[0]);
  expect(await records(page)).toMatchObject([{ dishes: [{ rating: 5 }] }]);
  expect(await inStockNow(page, BUTTER[1]!)).toBe("450");
});

test("a lost Done that had arrived is found after a reload", async ({
  page,
}) => {
  const { cook } = await kitchen(page);
  await open(page, cook.id);
  await face(page, "Clean plates").click();
  const sent = await loseDone(page, true);
  await done(page).click();
  await expect.poll(async () => (await records(page)).length).toBe(1);
  await page.reload();
  await expect(page.getByText(/finished this cook on/)).toBeVisible();
  await expect(page.getByText("Clean plates", { exact: true })).toBeVisible();
  await expect(page.getByText(/not saved/)).toHaveCount(0);
  expect(sent[1]).toEqual(sent[0]);
  expect(await records(page)).toHaveLength(1);
  expect(await inStockNow(page, BUTTER[1]!)).toBe("450");
});

test("half of what the recipe asks stays half after an Undo and a bag bought by weight", async ({
  page,
}) => {
  const FLOUR = "food:flour";
  await register(page, { chef: true });
  await count(page, FLOUR, "1000", "ml");
  await call(page, "POST", "/measurements/evidence", {
    ...{ food: "wheat flour", food_id: FLOUR, context: "level" },
    from_amount: { value: "1", unit: "cup" },
    to_amount: { value: "120", unit: "g" },
    ...{ convention: "us_customary", source: "kitchen scale" },
    ...{ certainty: "exact", provenance: "measured" },
  });
  const choices = [
    {
      ...{ food: "wheat flour", food_id: FLOUR },
      amount: { value: "300", unit: "ml" },
    },
  ];
  const made = await seed(page, {
    title: "Flatbread",
    ingredients: [
      {
        ...{ id: "temp:flour", text: "300 ml flour" },
        interpretation: { requirements: [{ choices }] },
      },
    ],
    steps: [{ text: "Bake." }],
  });
  // A cup only has a weight for a cook that says how it is filled.
  const { document } = await call<{
    document: {
      ingredients: Array<{
        interpretation: {
          requirements: Array<{ id: string; choices: Array<{ id: string }> }>;
        };
      }>;
    };
  }>(page, "GET", "/recipes/" + made.id);
  const [asked] = document.ingredients[0].interpretation.requirements;
  const level = {
    choice_id: asked.choices[0].id,
    measurement_context: "level",
  };
  const body = {
    multiplier: "1",
    dishes: [
      {
        ...{ ...dish(made), id: "dish", included: true, component_choices: [] },
        selections: { [asked.id]: level },
      },
    ],
  };
  const { preview_digest } = await call<{ preview_digest: string }>(
    page,
    "POST",
    "/meals/preview",
    body,
  );
  const cook = await call<{ id: string }>(page, "POST", "/cook-sessions", {
    ...{ ...body, preview_digest },
  });
  await open(page, cook.id);
  await stock(page).click();
  await page.locator("summary").filter({ hasText: "Wheat flour" }).click();
  const amount = page.getByLabel(/^Amount used \(ml\) of Wheat flour/);
  await expect(amount).toHaveValue("300");
  await amount.fill("150");
  await done(page).click();
  await expect(said(page, /^Saved/)).toBeVisible();
  const { foods } = await call<{
    foods: Array<{ id: string; balances: Array<Record<string, unknown>> }>;
  }>(page, "GET", "/stock?view=all");
  expect(foods.find(({ id }) => id === FLOUR)!.balances).toMatchObject([
    { unit: "ml", value: "850" },
  ]);
  await call(page, "POST", "/stock/change", {
    ...{ food_id: FLOUR, action: "add", version: 0, amount: "1000" },
    ...{ unit: "g", reason: "Bought" },
  });
  await said(page, /^Saved/)
    .getByRole("button", { name: "Undo" })
    .click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText(/your 150 ml became 76(\.\d+)? g/);
  await done(page).click();
  // The message of the first Done can still be there.
  await expect.poll(async () => (await records(page)).length).toBe(1);
  const [record] = await records(page);
  const { scopes } = await call<{
    scopes: Array<{ lines: Array<{ unit: string; actual: string }> }>;
  }>(page, "GET", "/cook-records/meals/" + record.id);
  const [{ unit, actual }] = scopes[0].lines;
  expect(unit).toBe("g");
  const [top, bottom = "1"] = actual.split("/");
  expect(Number(top) / Number(bottom)).toBeCloseTo(76.08, 1);
});

test("Undo from another page", async ({ page }) => {
  const { cook } = await kitchen(page);
  await open(page, cook.id);
  await face(page, "It was fine").click();
  await button(page, "Garlic").click();
  await done(page).click();
  await expect(page).toHaveURL("/meals");
  await place(page, "Shopping").click();
  // Someone ticks it off, so Undo leaves it on the list.
  const [garlic] = (await listed(page)).items;
  await call(page, "POST", `/shopping-list/items/${garlic.id}/tick`, {
    version: garlic.version,
  });
  await said(page, /^Saved/)
    .getByRole("button", { name: "Undo" })
    .click();
  await expect(page).toHaveURL(/\/cooking\/.+\/finish$/);
  await expect(page).not.toHaveURL(finishAt(cook.id));
  const back = async () => {
    await expect(done(page)).toBeEnabled();
    await expect(page.getByText(/^This cook was taken back/)).toBeVisible();
    await expect(
      page.getByRole("listitem").filter({ hasText: /^Garlic: / }),
    ).toBeVisible();
    await expect(face(page, "It was fine")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(button(page, "Garlic")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  };
  await back();
  expect(await inStockNow(page, BUTTER[1]!)).toBe("500");
  expect(await inStockNow(page, "food:garlic")).toBe("500");
  await page.reload();
  await back();
});

test("past cooks of a recipe and a meal", async ({ page }) => {
  const { meal, cook } = await sunday(page);
  await open(page, cook.id);
  await face(page, "Clean plates", "Curry").click();
  await page.getByLabel("Note for Curry").fill("Less salt");
  await done(page).click();
  await expect(page).toHaveURL("/meals");
  const [made] = (
    await call<{ recipes: Array<{ id: string; title: string }> }>(
      page,
      "GET",
      "/recipe-summaries",
    )
  ).recipes.filter(({ title }) => title === "Curry");
  await page.goto("/recipes/" + made.id);
  await recipeLoaded(page);
  await fromMenu(page, "Past cooks");
  await expect(page).toHaveURL(`/recipes/${made.id}/cooks`);
  await expect(page.getByText("Clean plates")).toBeVisible();
  await expect(page.getByText("Less salt")).toBeVisible();
  await page.locator("summary").filter({ hasText: "What was used" }).click();
  await expect(page.getByText("Butter 50 g")).toBeVisible();

  await page.goto("/meals/" + meal.id);
  await button(page, "Past cooks").click();
  await expect(page).toHaveURL(`/meals/${meal.id}/cooks`);
  await page.locator("summary").filter({ hasText: "What was used" }).click();
  await button(page, "Undo the cook of Sunday dinner").click();
  await expect(page).toHaveURL(/\/cooking\/.+\/finish$/);
  await expect(face(page, "Clean plates", "Curry")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.goto(`/meals/${meal.id}/cooks`);
  await expect(
    page.getByText("You have not cooked this meal yet"),
  ).toBeVisible();
});

test("the cook of another household", async ({ browser, page }) => {
  const { made, cook } = await kitchen(page);
  const stranger = await (await browser.newContext()).newPage();
  await register(stranger, { chef: true });
  for (const at of [finishAt(cook.id), `/recipes/${made.id}/cooks`]) {
    await stranger.goto(at);
    await expect(stranger.getByRole("heading", { level: 1 })).toHaveText(
      /not found|nothing/i,
    );
    await expect(stranger.getByText(NAME)).toHaveCount(0);
  }
  await stranger.context().close();
});

/** Every kind of answer, Done and Undo, one way of pressing. */
async function journey(page: Page, act: (control: Locator) => Promise<void>) {
  const { cook } = await kitchen(page);
  await open(page, cook.id);
  await act(face(page, "Clean plates"));
  await act(button(page, "Garlic"));
  await act(button(page, "More leftovers of " + NAME));
  await act(button(page, "Change the day for leftovers of " + NAME));
  await act(page.getByLabel(/^Note for next time/));
  await page.keyboard.type("Less salt");
  await act(stock(page));
  await act(page.locator("summary").filter({ hasText: /^.?.?Butter/ }));
  await act(page.getByLabel(/^Amount used .* of Butter/));
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("40");
  await expect(done(page)).toBeEnabled();
  await act(done(page));
  await expect(page).toHaveURL("/meals");
  expect(await inStockNow(page, BUTTER[1]!)).toBe("460");
  await act(said(page, /^Saved/).getByRole("button", { name: "Undo" }));
  await expect(page).toHaveURL(/\/cooking\/.+\/finish$/);
  await expect(face(page, "Clean plates")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(await inStockNow(page, BUTTER[1]!)).toBe("500");
}
test("by keyboard", async ({ page }) => {
  await journey(page, async (control) => {
    if ((await control.getAttribute("type")) === "text")
      await tabTo(page, control);
    else await press(page, control);
  });
});
test.describe("touch", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("by touch", ({ page }) => journey(page, tap));
});

for (const [device, viewport] of Object.entries(SCREENS))
  test("layout, " + device, async ({ page }) => {
    await page.setViewportSize(viewport);
    const { made, cook } = await kitchen(page);
    const shots = async (name: string) => {
      for (const colorScheme of ["light", "dark"] as const) {
        // Nothing fades then, so no color is caught halfway.
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        await shot(page, `after-${name}-${viewport.width}-${colorScheme}`);
      }
    };
    await page.goto("/cooking/" + cook.id);
    await expect(
      page.getByRole("link", { name: "Finish", exact: true }),
    ).toBeVisible();
    await shots("cook-open");
    await open(page, cook.id);
    await shots("finish-unanswered");
    await face(page, "Clean plates").click();
    await button(page, "Garlic").click();
    await button(page, "More leftovers of " + NAME).click();
    await button(page, "More leftovers of " + NAME).click();
    await shots("finish");
    const tops = [];
    for (const part of [
      face(page, "Clean plates"),
      page.getByRole("heading", { name: "Did anything run out?" }),
      page.getByRole("heading", { name: "Leftovers" }),
      page.getByLabel(/^Note for next time/),
      stock(page),
      done(page),
    ])
      tops.push((await part.boundingBox())!.y);
    expect(tops).toEqual([...tops].sort((a, b) => a - b));
    await stock(page).click();
    await shots("finish-stock");
    await done(page).click();
    await expect(said(page, /^Saved/)).toBeVisible();
    await page.goto(`/recipes/${made.id}/cooks`);
    await page.locator("summary").filter({ hasText: "What was used" }).click();
    await expect(button(page, "Undo the cook of " + NAME)).toBeVisible();
    await shots("past");
    await page.goto(finishAt(cook.id));
    await expect(page.getByText(/finished this cook on/)).toBeVisible();
    await shots("finished");
    await page.goto("/cooking/" + cook.id);
    await expect(page.getByText(/finished this cook on/)).toBeVisible();
    await shots("cook");
  });

test("contrast, focus, names and target sizes", async ({ page }) => {
  await page.setViewportSize(SCREENS.phone);
  const { meal, cook } = await sunday(page);
  const check = async () => {
    await expectReadable(page);
    await expectTouchable(page);
  };
  await open(page, cook.id);
  await face(page, "Clean plates", "Curry").click();
  await button(page, "Garlic").click();
  await button(page, "More leftovers of Curry").click();
  await button(page, "Change the day for leftovers of Curry").click();
  await stock(page).click();
  await page
    .locator("summary")
    .filter({ hasText: /^.?.?Olive oil/ })
    .click();
  await check();
  await done(page).click();
  await expect(page).toHaveURL("/meals");
  await page.goto(`/meals/${meal.id}/cooks`);
  await page.locator("summary").filter({ hasText: "What was used" }).click();
  await expect(button(page, "Undo the cook of Sunday dinner")).toBeVisible();
  await check();
});

test("does not scroll sideways", async ({ page }) => {
  const { meal, cook } = await sunday(page);
  const sizes = [
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    SCREENS.desktop,
  ];
  const everywhere = async () => {
    for (const size of sizes) {
      await page.setViewportSize(size);
      await expectNoSideways(page);
    }
    await page.setViewportSize(sizes[0]);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await expectNoSideways(page);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "";
    });
  };
  await open(page, cook.id);
  await button(page, "More leftovers of the whole meal").click();
  await button(page, "Change the day for leftovers of the whole meal").click();
  await stock(page).click();
  await everywhere();
  await done(page).click();
  await expect(page).toHaveURL("/meals");
  await page.goto(`/meals/${meal.id}/cooks`);
  await page.locator("summary").filter({ hasText: "What was used" }).click();
  await expect(button(page, "Undo the cook of Sunday dinner")).toBeVisible();
  await everywhere();
});

test("the page follows the device", async ({ page }) => {
  const { cook } = await kitchen(page);
  await open(page, cook.id);
  const ground = () =>
    page.evaluate(
      () => getComputedStyle(document.querySelector("main")!).color,
    );
  await page.emulateMedia({ colorScheme: "light" });
  const light = await ground();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(ground).not.toBe(light);
});
