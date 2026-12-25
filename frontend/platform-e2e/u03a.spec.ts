import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import {
  expect,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import { apiUrl } from "./api-url";
import {
  button,
  butter,
  call,
  count,
  dish,
  press,
  seed,
  type Seeded,
} from "./dinners";
import {
  openCooks,
  openLibrary,
  place,
  register,
  SCREENS,
  storedText,
  tap,
  test,
  signOut,
  settings,
} from "./fixtures";
import { recipeLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

const PLACES = ["Recipes", "Meals", "Shopping", "Stock"] as const;
const menu = (page: Page) => page.getByRole("navigation", { name: "Pages" });
const heading = (page: Page, name: string | RegExp) =>
  page.getByRole("heading", { name, exact: true });
const list = (page: Page) => page.getByRole("region", { name: "Grocery list" });
const resume = (page: Page) =>
  page.getByRole("link", { name: "Resume cooking" });
const missing = (page: Page) => heading(page, "Page not found");
const at = (page: Page) => page.url().replace(new URL(page.url()).origin, "");

const cookPlan = (recipe: Seeded, scale = "2") => ({
  base_revision: recipe.revision_id,
  version: 0,
  scale,
  selections: {},
  checked: [],
  component_choices: [],
});
/** A recipe's list, a dinner's list, and one record behind every other address. */
async function household(page: Page) {
  await count(page, "food:butter", "10");
  const soup = await seed(page, {
    title: "Soup",
    ingredients: [butter("50")],
    steps: [{ text: "Melt the butter." }],
  });
  const plan = await call<{ version: number }>(
    page,
    "PUT",
    `/recipes/${soup.id}/cooking-plan`,
    cookPlan(soup),
  );
  const forSoup = await call<{ id: string }>(
    page,
    "POST",
    `/recipes/${soup.id}/cooking-plan/groceries`,
    { version: plan.version },
  );
  const dishes = [
    {
      id: "a",
      ...dish(soup, "3"),
      included: true,
      selections: {},
      component_choices: [],
    },
  ];
  const body = { multiplier: "1", dishes };
  const meal = await call<{ id: string }>(page, "POST", "/meals", {
    name: "Sunday",
    multiplier: "1",
    dishes: [dish(soup, "3")],
  });
  const { preview_digest } = await call<{ preview_digest: string }>(
    page,
    "POST",
    "/meals/preview",
    body,
  );
  const forSunday = await call<{ id: string }>(
    page,
    "POST",
    "/meals/groceries",
    { ...body, preview_digest, name: "Sunday" },
  );
  const cook = () =>
    call<{ id: string; version: number }>(page, "POST", "/cook-sessions", {
      ...body,
      preview_digest,
    });
  return { soup, meal, forSoup, forSunday, cook };
}
/** A page and a picture that wait for their review. Each needs its bytes sent as they are. */
async function sources(page: Page) {
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const send = async (path: string, type: string, data: string | Buffer) => {
    const reply = await page.request.post(apiUrl + "/api" + path, {
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": type,
        "X-Operation-Key": randomUUID(),
      },
      data,
    });
    expect(reply.ok(), await reply.text()).toBe(true);
    return (await reply.json()) as { id: string };
  };
  return {
    source: await send(
      "/imports",
      "text/html",
      "<h1>Stew</h1><h2>Ingredients</h2><ul><li>Salt</li></ul><h2>Directions</h2><ol><li>Simmer</li></ol>",
    ),
    card: await send(
      "/image-sources",
      "image/jpeg",
      readFileSync("platform-e2e/images/rotated-photo.jpg"),
    ),
  };
}
/** Another person, in a household of their own. */
async function stranger(browser: Browser) {
  const page = await (await browser.newContext()).newPage();
  await register(page);
  return page;
}
async function enter(page: Page, name: string, asNew = false) {
  await page.getByLabel("Username").fill(name);
  await page.getByLabel("Password").fill("password123");
  if (asNew) await page.getByLabel("Registration code").fill("p01-fixture");
  await button(page, asNew ? "Register" : "Sign in").click();
  await expect(menu(page)).toBeVisible();
}
const shot = async (page: Page, name: string) => {
  mkdirSync("shots/u03a", { recursive: true });
  await page.screenshot({ path: `shots/u03a/${name}.png` });
};
/** Holds one request back. Call the result to let it go on. */
async function hold(page: Page, method: string, path: RegExp) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const sent: string[] = [];
  await page.route(path, async (route) => {
    if (route.request().method() !== method) return route.fallback();
    sent.push(route.request().postData() ?? "");
    await gate;
    await route.continue().catch(() => {});
  });
  return { sent, release };
}

const GROUPS = [
  "recipes",
  "one recipe",
  "imports and images",
  "meals and shopping",
  "stock and cooking",
  "the rest",
] as const;
type Address = [address: string, shown: (on: Page) => Locator];
/** Every address with a page, and what shows that the page is in. */
async function addresses(page: Page) {
  const { soup, meal, forSoup, cook } = await household(page);
  const session = await cook();
  const { source, card } = await sources(page);
  const recipe = "/recipes/" + soup.id;
  const groups: Record<(typeof GROUPS)[number], Address[]> = {
    recipes: [
      ["/recipes", (on) => button(on, "Soup")],
      ["/recipes/new", (on) => heading(on, "New recipe")],
      ["/recipes/import-text", (on) => on.getByLabel("Recipe YAML document")],
    ],
    "one recipe": [
      [recipe, (on) => button(on, "Edit recipe")],
      [recipe + "/edit", (on) => heading(on, "Edit recipe")],
      [recipe + "/history", (on) => on.getByLabel("Variant title")],
      [recipe + "/convert", (on) => heading(on, "Convert Soup")],
      [
        recipe + "/edit-text?format=json",
        (on) => on.getByLabel("Recipe JSON document"),
      ],
      [recipe + "/export?format=yaml", (on) => on.getByText("title: Soup")],
    ],
    "imports and images": [
      ["/imports", (on) => on.getByLabel("Public recipe URL")],
      ["/imports/" + source.id, (on) => button(on, "Edit Salt")],
      ["/images", (on) => heading(on, "Saved images")],
      ["/images/" + card.id, (on) => on.getByLabel("Transcription")],
    ],
    "meals and shopping": [
      ["/meals", (on) => button(on, "New meal")],
      ["/meals/new", (on) => on.getByLabel("Add a dish")],
      ["/meals/" + meal.id, (on) => on.getByLabel("Meal name")],
      ["/shopping", (on) => on.getByRole("link", { name: "Sunday" })],
      ["/shopping/" + forSoup.id, (on) => list(on)],
    ],
    "stock and cooking": [
      ["/stock", (on) => heading(on, "Food stock")],
      ["/cooking", (on) => button(on, /^Resume Soup/)],
      ["/cooking/" + session.id, (on) => heading(on, "Cooking Soup")],
    ],
    "the rest": [
      ["/foods", (on) => heading(on, "Foods")],
      ["/foods/food:onion", (on) => heading(on, "Onion (fresh)")],
      ["/settings", (on) => heading(on, "Settings")],
      ["/preferences", (on) => heading(on, "What the app learned")],
      ["/evaluations", (on) => heading(on, "Evaluation runs")],
      ["/evaluations/compare", (on) => heading(on, "Compare two models")],
      ["/evaluations/export", (on) => heading(on, "Export cases")],
      ["/evaluations/import", (on) => heading(on, "Import cases")],
      ["/evaluations/training", (on) => heading(on, "Training examples")],
      ["/evaluations/challenges", (on) => heading(on, "Challenge cases")],
    ],
  };
  const linked = [recipe, "/meals/" + meal.id, "/shopping/" + forSoup.id];
  return { groups, linked };
}

async function opens(on: Page, [address, shown]: Address, how: string) {
  await expect(shown(on).first(), `${how} ${address}`).toBeVisible();
  expect(at(on), how).toBe(address);
}

for (const group of GROUPS)
  test(`every address survives back, forward and reload · ${group}`, async ({
    signedInPage: page,
  }) => {
    const pages = (await addresses(page)).groups[group];
    for (const entry of pages) {
      await page.goto(entry[0]);
      await opens(page, entry, "opened");
      await page.reload();
      await opens(page, entry, "reloaded");
    }
    for (const entry of pages.slice(0, -1).reverse()) {
      await page.goBack();
      await opens(page, entry, "back to");
    }
    for (const entry of pages.slice(1)) {
      await page.goForward();
      await opens(page, entry, "forward to");
    }
  });

test("the address of a recipe, a meal and a list opens in a new tab", async ({
  signedInPage: page,
  context,
}) => {
  const { groups, linked } = await addresses(page);
  const pages = Object.values(groups).flat();
  const tab = await context.newPage();
  for (const address of linked) {
    await tab.goto(address);
    await opens(
      tab,
      pages.find(([own]) => own === address)!,
      "in a new tab",
    );
  }
});

test("the app keeps its history without loading again", async ({
  signedInPage: page,
}) => {
  const { soup } = await household(page);
  await page.evaluate(() => ((window as { kept?: boolean }).kept = true));
  await openLibrary(page);
  await button(page, "Soup").click();
  await recipeLoaded(page);
  await button(page, "Edit recipe").click();
  await expect(heading(page, "Edit recipe")).toBeVisible();
  // Cancel goes back, so Back does not open the editor again.
  await button(page, "Cancel").click();
  await expect(button(page, "Edit recipe")).toBeVisible();
  expect(at(page)).toBe("/recipes/" + soup.id);
  await page.goBack();
  await expect(button(page, "Soup")).toBeVisible();
  expect(at(page)).toBe("/recipes");
  for (const name of PLACES) {
    await place(page, name).click();
    await expect(place(page, name)).toHaveAttribute("aria-current", "page");
  }
  await page.goBack();
  await expect(heading(page, "Shopping")).toBeVisible();
  expect(await page.evaluate(() => (window as { kept?: boolean }).kept)).toBe(
    true,
  );
  await expect(page).toHaveTitle("Shopping · Stockpot");
});

test("the start page and an unknown address", async ({
  signedInPage: page,
}) => {
  for (const start of ["/", "/platform.html"]) {
    await page.goto(start);
    await expect(heading(page, "Recipes")).toBeVisible();
    expect(at(page)).toBe("/recipes");
  }
  for (const nowhere of ["/nope", "/recipes/x/nope", "/shopping/a/b"]) {
    await page.goto(nowhere);
    await expect(missing(page)).toBeVisible();
    await expect(menu(page)).toBeVisible();
    expect(at(page)).toBe(nowhere);
  }
  await page.getByRole("link", { name: "Open Recipes" }).click();
  await expect(heading(page, "Recipes")).toBeVisible();
});

test("a link opens after signing in", async ({ page, browser }) => {
  await page.goto("/shopping/x");
  await expect(page.getByLabel("Username")).toBeVisible();
  await expect(menu(page)).toHaveCount(0);
  const name = "link_" + randomUUID();
  await enter(page, name, true);
  await expect(missing(page)).toBeVisible();
  const { soup } = await household(page);
  const other = await (await browser.newContext()).newPage();
  await other.goto("/recipes/" + soup.id);
  await enter(other, name);
  await expect(heading(other, "Soup").first()).toBeVisible();
  expect(at(other)).toBe("/recipes/" + soup.id);
});

test("a page of another household is not found", async ({
  signedInPage: page,
  browser,
}) => {
  const { soup, meal, forSoup, forSunday, cook } = await household(page);
  const session = await cook();
  const other = await stranger(browser);
  for (const address of [
    `/recipes/${soup.id}`,
    `/recipes/${soup.id}/edit`,
    `/meals/${meal.id}`,
    `/shopping/${forSoup.id}`,
    `/shopping/${forSunday.id}`,
    `/cooking/${session.id}`,
    "/imports/x",
    "/images/x",
  ]) {
    await other.goto(address);
    await expect(missing(other), address).toBeVisible();
    await expect(other.getByText(/Soup|Sunday/)).toHaveCount(0);
    await expect(menu(other)).toBeVisible();
  }
});

test("the menu at 390 and 1280 px", async ({ signedInPage: page }) => {
  await household(page);
  const box = async () => (await menu(page).boundingBox())!;
  for (const [device, viewport] of Object.entries(SCREENS)) {
    await page.setViewportSize(viewport);
    for (const name of PLACES) {
      await place(page, name).click();
      await expect(menu(page).getByRole("link")).toHaveText([...PLACES]);
      await expect(menu(page).locator("[aria-current=page]")).toHaveText(name);
      const { y, height } = await box();
      if (device === "phone")
        expect(Math.round(y + height)).toBe(viewport.height);
      else expect(y + height).toBeLessThan(100);
    }
  }
});

test("no menu while signed out or in Kitchen view", async ({
  signedInPage: page,
}) => {
  const { soup, cook } = await household(page);
  await cook();
  await page.goto("/recipes/" + soup.id);
  await recipeLoaded(page);
  await expect(resume(page)).toBeVisible();
  await button(page, "Kitchen view").click();
  await expect(button(page, "Exit kitchen view")).toBeVisible();
  await expect(menu(page)).toHaveCount(0);
  await expect(resume(page)).toHaveCount(0);
  await button(page, "Exit kitchen view").click();
  await expect(menu(page)).toBeVisible();
  await signOut(page);
  await expect(page.getByLabel("Username")).toBeVisible();
  await expect(menu(page)).toHaveCount(0);
  await expect(resume(page)).toHaveCount(0);
});

test("Resume cooking comes and goes with a cook", async ({
  signedInPage: page,
}) => {
  const { cook } = await household(page);
  await openLibrary(page);
  await expect(resume(page)).toHaveCount(0);
  const { id, version } = await cook();
  for (const name of PLACES) {
    await place(page, name).click();
    await expect(resume(page)).toBeVisible();
    await expect(page.getByText("Cooking Soup")).toBeVisible();
  }
  await resume(page).click();
  await button(page, /^Resume Soup/).click();
  await expect(heading(page, "Cooking Soup")).toBeVisible();
  await call(page, "POST", `/cook-sessions/${id}/abandon`, { version });
  await place(page, "Stock").click();
  await expect(resume(page)).toHaveCount(0);
  // The page on which a cook ends says so at once.
  await cook();
  await openCooks(page);
  await button(page, /^Resume Soup/).click();
  await expect(resume(page)).toBeVisible();
  await button(page, "Abandon cook session").click();
  await button(page, "Confirm abandon").click();
  await expect(page.getByText("Abandoned.", { exact: true })).toBeVisible();
  await expect(resume(page)).toHaveCount(0);
});

test("recipes load by themselves", async ({ signedInPage: page }) => {
  await household(page);
  await page.goto("/");
  await expect(button(page, "Soup")).toBeVisible();
  await expect(page.getByText("Load library")).toHaveCount(0);
});

test("Shopping names each list and opens it", async ({
  signedInPage: page,
}) => {
  await place(page, "Shopping").click();
  await expect(page.getByText("You have no shopping lists yet")).toBeVisible();
  const { soup, forSoup, forSunday } = await household(page);
  // An archived recipe keeps its lists.
  await call(page, "POST", `/recipes/${soup.id}/archive`, {
    base_revision: soup.revision_id,
  });
  await place(page, "Shopping").click();
  const cards = page.getByRole("main").getByRole("link");
  await expect(cards).toHaveText(["Sunday", "Soup"]);
  const words = await page.getByRole("main").innerText();
  for (const id of [soup.id, forSoup.id, forSunday.id])
    expect(words).not.toContain(id);
  await cards.filter({ hasText: "Soup" }).click();
  await expect(heading(page, "Soup")).toBeVisible();
  await expect(list(page)).toBeVisible();
  expect(at(page)).toBe("/shopping/" + forSoup.id);
  await button(page, "Close grocery list").click();
  await expect(cards).toHaveCount(2);
  await cards.filter({ hasText: "Sunday" }).click();
  await expect(list(page)).toContainText("Grocery list for Sunday");
  await button(page, "Remove grocery list").click();
  await button(page, "Confirm remove list").click();
  await expect(cards).toHaveText(["Soup"]);
  expect(at(page)).toBe("/shopping");
});

test("leaving keeps the draft of each page that has one", async ({
  signedInPage: page,
}) => {
  const { soup, meal, forSoup } = await household(page);
  const { source, card } = await sources(page);
  const away = async () => {
    await place(page, "Stock").click();
    await expect(heading(page, "Food stock")).toBeVisible();
    await page.goBack();
  };
  for (const [address, field, typed] of [
    ["/recipes/new", "Title", "Private stew"],
    [`/recipes/${soup.id}/edit`, "Title", "Private soup"],
    ["/meals/" + meal.id, "Meal name", "Private Sunday"],
    ["/shopping/" + forSoup.id, /^Purchase amount/, "95"],
    ["/imports/" + source.id, /^Ingredient$/, "Private salt"],
    ["/images/" + card.id, "Transcription", "Private card"],
  ] as const) {
    await page.goto(address);
    if (address.startsWith("/imports/"))
      await button(page, "Edit Salt").click();
    await page.getByLabel(field).fill(typed);
    await away();
    await expect(page.getByLabel(field), address).toHaveValue(typed);
    await page.reload();
    await expect(page.getByLabel(field), address).toHaveValue(typed);
  }
});

test("a conflict survives leaving", async ({ signedInPage: page }) => {
  const { soup } = await household(page);
  await page.goto(`/recipes/${soup.id}/edit`);
  await page.getByLabel("Title").fill("Mine");
  await call(page, "PUT", "/recipes/" + soup.id, {
    base_revision: soup.revision_id,
    document: { ...soup.document, title: "Theirs" },
  });
  await button(page, "Save recipe").click();
  const keep = button(page, "Keep my draft against this revision");
  await expect(keep).toBeVisible();
  await place(page, "Stock").click();
  await expect(heading(page, "Food stock")).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel("Title")).toHaveValue("Mine");
  await keep.click();
  await button(page, "Save recipe").click();
  await expect(page.getByText("Revision 3")).toBeVisible();
  await expect(heading(page, "Mine").first()).toBeVisible();
});

test("a list someone else changed", async ({ signedInPage: page }) => {
  const { forSunday } = await household(page);
  const url = "/groceries/" + forSunday.id;
  await page.goto("/shopping/" + forSunday.id);
  const amount = page.getByLabel(/^Purchase amount/);
  await amount.fill("222");
  type Line = { id: string; unit: string };
  const { version, lines } = await call<{ version: number; lines: Line[] }>(
    page,
    "GET",
    url,
  );
  await call(page, "PUT", url, {
    version,
    lines: lines.map(({ id, unit }) => ({
      id,
      selected: true,
      package_size: null,
      packages: null,
      purchase_amount: "333",
      unit,
    })),
  });
  await button(page, "Save grocery list").click();
  await button(page, "Compare latest list").click();
  await place(page, "Stock").click();
  await expect(heading(page, "Food stock")).toBeVisible();
  await page.goBack();
  await expect(amount).toHaveValue("222");
  await button(page, "Keep my edits against latest list").click();
  await button(page, "Acknowledge conflict summary").click();
  await button(page, "Save grocery list").click();
  await expect(list(page).getByText("Grocery list saved.")).toBeVisible();
  await page.reload();
  await expect(amount).toHaveValue("222");
});

test("the menu and the page work while a save waits", async ({
  signedInPage: page,
}) => {
  const { soup } = await household(page);
  await page.goto(`/recipes/${soup.id}/edit`);
  await page.getByLabel("Title").fill("Soup one");
  const save = await hold(page, "PUT", /\/api\/recipes\/[^/]+$/);
  await button(page, "Save recipe").click();
  await expect(button(page, "Saving…")).toBeDisabled();
  await page.getByLabel("Title").fill("Soup one and a half");
  await place(page, "Meals").click();
  await expect(button(page, "New meal")).toBeEnabled();
  await page.goBack();
  // As the page was left: the words typed since the save began are here too.
  await expect(page.getByLabel("Title")).toHaveValue("Soup one and a half");
  await page.getByLabel("Title").fill("Soup two");
  const answered = page.waitForResponse(
    (reply) => reply.request().method() === "PUT",
  );
  save.release();
  await answered;
  await expect(page.getByLabel("Title")).toHaveValue("Soup two");
  await page.reload();
  await expect(page.getByLabel("Title")).toHaveValue("Soup two");
});

test("two presses send one request", async ({ signedInPage: page }) => {
  await page.goto("/recipes/new");
  await page.getByLabel("Title").fill("Stew");
  const save = await hold(page, "POST", /\/api\/recipes$/);
  await button(page, "Save recipe").dblclick();
  await expect.poll(() => save.sent.length).toBe(1);
  save.release();
  await expect(page.getByText("Revision 1")).toBeVisible();
  expect(save.sent).toHaveLength(1);
  const { recipes } = await call<{ recipes: object[] }>(
    page,
    "GET",
    "/recipes",
  );
  expect(recipes).toHaveLength(1);
});

test("a saved recipe and list after a reload", async ({
  signedInPage: page,
}) => {
  const { soup, forSoup } = await household(page);
  await page.goto(`/recipes/${soup.id}/edit`);
  await page.getByLabel("Title").fill("Better soup");
  await button(page, "Save recipe").click();
  await expect(page.getByText("Revision 2")).toBeVisible();
  await page.reload();
  await expect(heading(page, "Better soup").first()).toBeVisible();
  await page.goto("/shopping/" + forSoup.id);
  await page.getByLabel(/^Purchase amount/).fill("95");
  await button(page, "Save grocery list").click();
  await expect(list(page).getByText("Grocery list saved.")).toBeVisible();
  await page.reload();
  await expect(heading(page, "Better soup")).toBeVisible();
  await expect(page.getByLabel(/^Purchase amount/)).toHaveValue("95");
});

test("stock is claimed only once confirmed", async ({ signedInPage: page }) => {
  const { forSoup } = await household(page);
  await place(page, "Shopping").click();
  await page.getByRole("link", { name: "Soup" }).click();
  await page.getByLabel(/^Mark for purchase/).check();
  await button(page, "Save grocery list").click();
  await expect(list(page).getByText("Grocery list saved.")).toBeVisible();
  const receive = await hold(page, "POST", /\/receive$/);
  await button(page, "Receive checked purchases").click();
  await expect.poll(() => receive.sent.length).toBe(1);
  const received = page.getByText(/^Purchases received/);
  await expect(received).toHaveCount(0);
  // Nothing was sent yet, so the stock is as it was.
  await place(page, "Stock").click();
  await expect(page.getByText(/10 g/).first()).toBeVisible();
  receive.release();
  await expect
    .poll(async () => {
      const { lines } = await call<{
        lines: Array<{ outstanding_amount: string }>;
      }>(page, "GET", "/groceries/" + forSoup.id);
      return Number(lines[0].outstanding_amount);
    })
    .toBe(0);
  await page.goto("/shopping/" + forSoup.id);
  await expect(list(page).getByText(/Received so far/)).toBeVisible();
});

const DRAFTS = [
  "new recipe",
  "recipe",
  "new meal",
  "meal",
  "shopping list",
] as const;
for (const draft of DRAFTS)
  test(`signing out clears drafts on every page · ${draft}`, async ({
    page,
  }) => {
    const owner = "owner_" + randomUUID();
    await page.goto("/");
    await enter(page, owner, true);
    const { soup, meal, forSoup } = await household(page);
    const [address, label, typed] = (
      {
        "new recipe": ["/recipes/new", "Title", "Private words"],
        recipe: [`/recipes/${soup.id}/edit`, "Title", "Private words"],
        "new meal": ["/meals/new", "Meal name", "Private words"],
        meal: ["/meals/" + meal.id, "Meal name", "Private words"],
        "shopping list": [
          "/shopping/" + forSoup.id,
          /^Purchase amount/,
          "987654",
        ],
      } as const
    )[draft];
    await page.goto(address);
    const field = page.getByLabel(label);
    await field.fill(typed);
    await expect.poll(() => storedText(page), address).toContain(typed);
    await signOut(page);
    await expect(page.getByLabel("Username")).toBeVisible();
    expect(await storedText(page), address).toBe("{}{}");
    // The next person at that address has a new record of their own, or none.
    await enter(page, "next_" + randomUUID(), true);
    await page.goto(address);
    if (address.endsWith("/new")) await expect(field).toHaveValue("");
    else await expect(missing(page)).toBeVisible();
    await expect(page.getByText(typed)).toHaveCount(0);
    expect(await storedText(page)).not.toContain(typed);
    await signOut(page);
    await enter(page, owner);
  });

const NEW_PAGES = [
  "an error",
  "Shopping",
  "a list",
  "no such page",
  "no such recipe",
] as const;
/** `NEW_PAGES`, made of the new parts, with their address and what shows that they are in. */
async function newPages(page: Page) {
  const { soup, forSoup, cook } = await household(page);
  await cook();
  // An answer that the page cannot show.
  await page.route(/\/api\/recipe-summaries$/, (route) =>
    route.fulfill({ json: { recipes: [null] } }),
  );
  return [
    ["/recipes", heading(page, "Something went wrong")],
    ["/shopping", page.getByRole("link", { name: "Sunday" })],
    ["/shopping/" + forSoup.id, list(page)],
    ["/nope", missing(page)],
    ["/recipes/" + soup.id + "x", missing(page)],
  ] as const;
}

test("does not scroll sideways", async ({ signedInPage: page }) => {
  for (const [address, shown] of await newPages(page)) {
    await page.goto(address);
    await expect(shown).toBeVisible();
    await expect(resume(page)).toBeVisible();
    for (const width of [390, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await expectNoSideways(page);
    }
    await page.setViewportSize(SCREENS.phone);
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    await expectNoSideways(page);
    await expect(menu(page).getByRole("link")).toHaveCount(4);
  }
});

test("the menu covers no control", async ({ signedInPage: page }) => {
  const { soup, cook } = await household(page);
  await cook();
  await page.setViewportSize(SCREENS.phone);
  for (const address of ["/recipes", "/recipes/" + soup.id, "/stock"]) {
    await page.goto(address);
    await expect(resume(page)).toBeVisible();
    if (address.includes(soup.id)) await recipeLoaded(page);
    const last = page
      .getByRole("main")
      .locator("button, a, input, summary")
      .filter({ visible: true })
      .last();
    // Again while the page still grows, as its lists come in.
    await expect(async () => {
      const clear = await last.evaluate((control) => {
        window.scrollTo(0, document.body.scrollHeight);
        const { bottom } = control.getBoundingClientRect();
        const top = document
          .querySelector("[data-stays]")!
          .getBoundingClientRect().top;
        return bottom <= top;
      });
      expect(clear, address).toBe(true);
    }).toPass({ timeout: 5_000 });
  }
  // By keyboard a control stops above the menu too.
  await page.goto("/recipes/" + soup.id);
  await recipeLoaded(page);
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press("Tab");
    const hidden = await page.evaluate(() => {
      const control = document.activeElement!;
      if (!control.closest("main")) return null;
      const box = control.getBoundingClientRect();
      const top = document
        .querySelector("[data-stays]")!
        .getBoundingClientRect().top;
      return box.height < 300 && box.bottom > top + 1
        ? control.outerHTML.slice(0, 90)
        : null;
    });
    expect(hidden).toBeNull();
  }
});

const background = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);
test("the new pages follow the device", async ({ signedInPage: page }) => {
  for (const [address, shown] of await newPages(page)) {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(address);
    await expect(shown).toBeVisible();
    await expect.poll(() => background(page)).toBe("rgb(255, 255, 255)");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect.poll(() => background(page)).toBe("rgb(27, 18, 12)");
  }
  // A screen with an old sheet stays light, and so does its menu.
  await place(page, "Stock").click();
  await expect(heading(page, "Food stock")).toBeVisible();
  await expect.poll(() => background(page)).toBe("rgb(249, 250, 246)");
});

for (const [device, viewport] of Object.entries(SCREENS)) {
  for (const [index, name] of NEW_PAGES.entries())
    test(`contrast, focus, names and target sizes · ${device} · ${name}`, async ({
      signedInPage: page,
    }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: "reduce" });
      const [address, shown] = (await newPages(page))[index];
      await page.goto(address);
      await expect(shown).toBeVisible();
      await expect(resume(page)).toBeVisible();
      await expectReadable(page);
      // The panel of the list keeps its old look until U14.
      if (!address.startsWith("/shopping/")) await expectTouchable(page);
      for (const control of await page
        .locator("a, button, input, select")
        .all())
        await expect(control).toHaveAccessibleName(/\S/);
    });

  test(`target sizes of the menu on an old screen · ${device}`, async ({
    signedInPage: page,
  }) => {
    await page.setViewportSize(viewport);
    const { cook } = await household(page);
    await cook();
    await page.goto("/stock");
    await expect(resume(page)).toBeVisible();
    for (const control of [
      ...PLACES.map((name) => place(page, name)),
      page.getByRole("link", { name: "Stockpot" }),
      settings(page),
      resume(page),
    ]) {
      const { width, height } = (await control.boundingBox())!;
      expect(height).toBeGreaterThanOrEqual(44);
      expect(width).toBeGreaterThanOrEqual(24);
    }
  });
}

test("by keyboard", async ({ signedInPage: page }) => {
  await household(page);
  await openLibrary(page, (link) => press(page, link));
  await press(page, button(page, "Soup"));
  await expect(button(page, "Edit recipe")).toBeVisible();
  await press(page, place(page, "Shopping"));
  // The whole card shows the focus of its link.
  const card = page.getByRole("link", { name: "Sunday" });
  await expect(card).toBeVisible();
  await expect(async () => {
    await page.keyboard.press("Tab");
    await expect(card).toBeFocused({ timeout: 50 });
  }).toPass({ timeout: 5_000 });
  await expect(page.locator("li > [data-ui]:has(a:focus)")).not.toHaveCSS(
    "outline-style",
    "none",
  );
  await page.keyboard.press("Enter");
  await expect(list(page)).toBeVisible();
  for (const name of PLACES) {
    await press(page, place(page, name));
    await expect(place(page, name)).toHaveAttribute("aria-current", "page");
  }
});

test.describe("on a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("by touch at 390 px", async ({ signedInPage: page }) => {
    const { cook } = await household(page);
    await cook();
    await openLibrary(page, tap);
    await button(page, "Soup").tap();
    await recipeLoaded(page);
    await place(page, "Shopping").tap();
    await page.getByRole("link", { name: "Sunday" }).tap();
    await expect(list(page)).toBeVisible();
    await resume(page).tap();
    await button(page, /^Resume Soup/).tap();
    await expect(heading(page, "Cooking Soup")).toBeVisible();
    for (const name of PLACES) {
      await place(page, name).tap();
      await expect(place(page, name)).toHaveAttribute("aria-current", "page");
    }
  });
});

test("nothing moves with reduced motion", async ({ signedInPage: page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [address, shown] of await newPages(page)) {
    await page.goto(address);
    await expect(shown).toBeVisible();
    for (const control of await page
      .locator("[data-ui] a, [data-ui] button")
      .filter({ visible: true })
      .all()) {
      await control.hover();
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(
        0,
      );
    }
  }
});

test("a lost connection says so and is tried again", async ({
  signedInPage: page,
  context,
}) => {
  await household(page);
  await openLibrary(page);
  await expect(button(page, "Soup")).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByText(/^Connection interrupted/)).toBeVisible();
  await place(page, "Shopping").click();
  await expect(
    page.getByText("Your shopping lists could not load."),
  ).toBeVisible();
  await context.setOffline(false);
  await button(page, "Retry connection").click();
  await expect(page.getByRole("link", { name: "Sunday" })).toBeVisible();
  await expect(page.getByText(/^Connection interrupted/)).toHaveCount(0);
  await shot(page, "shopping-1280");
});
