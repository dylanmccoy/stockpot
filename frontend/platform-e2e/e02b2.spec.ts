import { randomUUID } from "node:crypto";
import {
  expect,
  type APIRequestContext,
  type Browser,
  type Page,
} from "@playwright/test";
import { apiUrl } from "./api-url";
import { test, openLibrary, devMode } from "./fixtures";
import { pressEnter } from "./keyboard";
import { recipeLoaded, settingsLoaded } from "./loaded";

const LINES = {
  egg: "1 egg",
  milk: "250 ml milk",
  flour: "125 g flour",
  sugar: "20 g sugar",
  lemon: "1 lemon",
};
const AUTOMATIC = [
  "1 egg",
  "250 ml milk",
  "125 g flour",
  "20 g sugar",
  "1 lemon",
  "No ingredients",
];
const SWAPPED = [
  "125 g flour",
  "20 g sugar",
  "1 egg",
  "250 ml milk",
  "1 lemon",
  "No ingredients",
];

function pancakes(lines: Record<string, string>, heat = true) {
  const ing = (id: string) => ({ source: "ingredient", source_id: lines[id] });
  const out = (id: string) => ({ source: "output", source_id: id + "-out" });
  const act = (
    id: string,
    label: string,
    inputs: object[],
    prerequisites: string[] = [],
  ) => ({
    id,
    label,
    step_id: "temp:" + id,
    prerequisites,
    inputs,
    outputs: [{ id: id + "-out", label: label + " result" }],
  });
  const actions = [
    act("wet", "Whisk wet", [ing("egg"), ing("milk")]),
    act("dry", "Whisk dry", [ing("flour"), ing("sugar")]),
    act("mix", "Mix batter", [out("wet"), out("dry")]),
    act("zest", "Slice lemon", [ing("lemon")], ["mix"]),
    ...(heat ? [act("heat", "Heat pan", [])] : []),
    act("cook", "Cook pancakes", [out("mix")], heat ? ["heat"] : []),
  ];
  return {
    title: "Pancakes",
    ingredients: Object.entries(LINES).map(([key, text]) => ({
      id: lines[key],
      text,
    })),
    steps: actions.map((a) => ({ id: a.step_id, text: a.label + "." })),
    engineering: { complete: true, totals: [], actions },
  };
}

type Saved = {
  id: string;
  revision_id: string;
  document: {
    ingredients: Array<{ id: string }>;
    steps: Array<{ id: string; text: string }>;
    engineering: unknown;
  };
};

async function seed(page: Page, request: APIRequestContext, heat = true) {
  const username = "fixture_" + randomUUID();
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await page.getByRole("button", { name: "New recipe" }).waitFor();
  await devMode(page);
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  const temporary = Object.fromEntries(
    Object.keys(LINES).map((key) => [key, "temp:" + key]),
  );
  const created = await request.post(apiUrl + "/api/recipes", {
    headers,
    data: { operation_id: "create", document: pancakes(temporary, heat) },
  });
  expect(created.status()).toBe(201);
  const recipe: Saved = await created.json();
  const lines = Object.fromEntries(
    Object.keys(LINES).map((key, i) => [
      key,
      recipe.document.ingredients[i].id,
    ]),
  );
  const format = await request.patch(apiUrl + "/api/preferences/recipe-view", {
    headers,
    data: { operation_id: "format", version: 0, format: "engineering" },
  });
  expect(format.status()).toBe(200);
  const url = apiUrl + "/api/recipes/" + recipe.id;
  const read = async (): Promise<Saved> =>
    (await request.get(url, { headers })).json();
  const revisions = async () =>
    (await (await request.get(url + "/history", { headers })).json()).revisions
      .length;
  const layout = async () =>
    (
      await request.get(
        apiUrl + "/api/preferences/diagram-layout?recipe_id=" + recipe.id,
        { headers },
      )
    ).json();
  return { username, recipe, lines, headers, read, revisions, layout };
}

async function open(page: Page) {
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Pancakes" }));
  await expect(page.getByRole("button", { name: "Edit recipe" })).toBeEnabled();
  await recipeLoaded(page);
}

async function secondDevice(browser: Browser, username: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill("password123");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "New recipe" }).waitFor();
  return { context, page };
}

const panel = (page: Page) =>
  page.getByRole("region", { name: "Arrange diagram" });
const press = (page: Page, name: string) =>
  pressEnter(page.getByRole("button", { name, exact: true }));
const table = (page: Page) => page.getByRole("table");
const rows = (page: Page) =>
  table(page).getByRole("rowheader").locator("strong");
const header = (page: Page, stage: number) =>
  page.getByRole("columnheader", { name: "Phase " + stage });
const width = async (page: Page, stage: number) =>
  (await header(page, stage).boundingBox())!.width;
const field = (page: Page, stage: number) =>
  page.getByRole("spinbutton", { name: `Phase ${stage} width` });

async function size(page: Page, stage: number, value: string) {
  await field(page, stage).fill(value);
  await pressEnter(field(page, stage));
}

/** Nothing inside a table cell runs past the cell's own box. */
const clipped = (page: Page) =>
  table(page).evaluate((el) =>
    [...el.querySelectorAll("td, td *")]
      .filter(
        (node) =>
          !node.closest(".sr-only") &&
          node.clientWidth > 0 &&
          node.scrollWidth > node.clientWidth + 1,
      )
      .map((node) => node.textContent),
  );

test("a keyboard reader arranges, saves, resolves a conflict and resets", async ({
  page,
  request,
  browser,
}) => {
  const { username, read, revisions, layout } = await seed(page, request);
  const before = await read();
  await open(page);
  await expect(rows(page)).toHaveText(AUTOMATIC);
  await press(page, "Adjust layout");

  await press(page, "Move branch Slice lemon up");
  await expect(panel(page).getByRole("alert")).toHaveText(
    "Slice lemon needs Mix batter first, so it must stay below it.",
  );
  await press(page, "Move 125 g flour (ingredient 3) up");
  await expect(panel(page).getByRole("alert")).toHaveText(
    "Whisk wet must keep its ingredients together.",
  );
  await expect(rows(page)).toHaveText(AUTOMATIC);

  await press(page, "Move branch Whisk dry up");
  await expect(rows(page)).toHaveText(SWAPPED);
  const pressed = page.getByRole("button", {
    name: "Move branch Whisk dry up",
  });
  await expect(pressed).toBeFocused();
  expect(
    await pressed.evaluate((el) => getComputedStyle(el).outlineStyle),
  ).not.toBe("none");

  await size(page, 1, "14");
  await size(page, 3, "20");
  await expect.poll(() => width(page, 3)).toBeCloseTo(320, 0);
  await expect.poll(() => width(page, 1)).toBeCloseTo(224, 0);
  await size(page, 1, "5");
  await expect(panel(page).getByRole("alert")).toHaveText(
    "Phase 1 stays at 14. Enter a whole number from 12 to 40.",
  );
  await expect(field(page, 1)).toHaveValue("14");
  expect(await width(page, 1)).toBeCloseTo(224, 0);

  // Reload restores the saved layout, not the unsaved arrangement.
  await expect(page.getByText("Layout changes are not saved.")).toBeVisible();
  expect((await layout()).version).toBe(0);
  await open(page);
  await expect(rows(page)).toHaveText(AUTOMATIC);

  await press(page, "Adjust layout");
  await press(page, "Move branch Whisk dry up");
  await size(page, 3, "20");
  await press(page, "Save layout");
  await expect(panel(page).getByText("Layout saved.")).toBeVisible();
  await page.screenshot({
    path: "shots/e02b2-desktop-saved.png",
    fullPage: true,
  });

  const other = await secondDevice(browser, username);
  await open(other.page);
  await expect(rows(other.page)).toHaveText(SWAPPED);
  await expect.poll(() => width(other.page, 3)).toBeCloseTo(320, 0);
  await press(other.page, "Adjust layout");
  await size(other.page, 1, "16");
  await press(other.page, "Save layout");
  await expect(panel(other.page).getByText("Layout saved.")).toBeVisible();
  await other.context.close();

  // This device still holds the older version.
  await press(page, "Move 1 lemon (ingredient 5) down");
  await press(page, "Save layout");
  await expect(panel(page).getByRole("alert")).toContainText(
    "Your layout was saved elsewhere.",
  );
  await expect(rows(page).nth(4)).toHaveText("No ingredients");
  await page.screenshot({
    path: "shots/e02b2-desktop-conflict.png",
    fullPage: true,
  });
  await press(page, "Load the saved layout");
  await expect(rows(page)).toHaveText(SWAPPED);
  await expect(field(page, 1)).toHaveValue("16");

  await press(page, "Vertical");
  await press(page, "Table");
  await pressEnter(page.getByRole("tab", { name: "Recipe" }));
  await pressEnter(page.getByRole("tab", { name: "Diagram" }));
  await expect.poll(() => width(page, 3)).toBeCloseTo(320, 0);

  await press(page, "Reset to automatic");
  await expect(rows(page)).toHaveText(AUTOMATIC);
  await expect(
    panel(page).getByText("This layout is already automatic."),
  ).toBeVisible();
  await open(page);
  await expect(rows(page)).toHaveText(AUTOMATIC);
  expect(await read()).toEqual(before);
  expect(await revisions()).toBe(1);
});

test("surviving placements stay when an action is removed or a revision restored", async ({
  page,
  request,
}) => {
  const { recipe, lines, headers, read, revisions, layout } = await seed(
    page,
    request,
    false,
  );
  const url = apiUrl + "/api/recipes/" + recipe.id;
  const added = await request.put(url, {
    headers,
    data: {
      operation_id: "add",
      base_revision: recipe.revision_id,
      document: { ...recipe.document, ...pancakes(lines) },
    },
  });
  expect(added.status()).toBe(200);
  const saved = await request.put(apiUrl + "/api/preferences/diagram-layout", {
    headers,
    data: {
      operation_id: "layout",
      recipe_id: recipe.id,
      version: 0,
      base_revision: (await read()).revision_id,
      rows: [
        "heat",
        lines.flour,
        lines.sugar,
        lines.egg,
        lines.milk,
        lines.lemon,
      ],
      widths: { wet: 14, dry: 14, heat: 14, zest: 20, cook: 20 },
    },
  });
  expect(saved.status()).toBe(200);
  await open(page);
  await expect(rows(page)).toHaveText([
    "No ingredients",
    ...SWAPPED.slice(0, 5),
  ]);

  await press(page, "Edit recipe");
  await pressEnter(
    page
      .locator("fieldset:has(> legend:text-is('Heat pan'))")
      .getByRole("button", { name: "Remove action" }),
  );
  await pressEnter(
    page
      .getByRole("dialog", { name: "Remove the action Heat pan?" })
      .getByRole("button", { name: "Remove action" }),
  );
  const preview =
    "Saving this recipe leaves out these diagram placements: Heat pan · row position and phase width.";
  await expect(page.getByText(preview)).toBeVisible();
  await page.getByText(preview).scrollIntoViewIfNeeded();
  await page.screenshot({ path: "shots/e02b2-editor-discards.png" });
  await pressEnter(page.getByRole("button", { name: "Cancel", exact: true }));

  await press(page, "History and lifecycle");
  const history = page.getByRole("region", { name: "Recipe history" });
  await history.getByLabel("Revision to use").selectOption(recipe.revision_id);
  await pressEnter(
    history.getByRole("button", { name: "Restore selected revision" }),
  );
  await expect.poll(revisions).toBe(3);
  await open(page);
  await expect(rows(page)).toHaveText(SWAPPED.slice(0, 5));
  await expect.poll(() => width(page, 3)).toBeCloseTo(320, 0);
  const notice =
    "Not used in this version: Heat pan · row position and phase width.";
  await expect(page.getByText(notice)).toBeVisible();
  expect((await layout()).rows[0]).toBe("heat");

  await press(page, "Adjust layout");
  await press(page, "Save layout");
  await expect(panel(page).getByText("Layout saved.")).toBeVisible();
  await expect(page.getByText(notice)).toHaveCount(0);
  const kept = await layout();
  expect(kept.rows).toEqual([
    lines.flour,
    lines.sugar,
    lines.egg,
    lines.milk,
    lines.lemon,
  ]);
  expect(kept.widths).toEqual({ wet: 14, dry: 14, zest: 20, cook: 20 });
  expect(await revisions()).toBe(3);
});

test("sizing one stage leaves the others wrapped", async ({
  page,
  request,
}) => {
  const { headers } = await seed(page, request);
  const long =
    "until completely smooth with no lumps left anywhere in the bowl or on the whisk";
  const line = (id: string) => ({
    source: "ingredient",
    source_id: "temp:" + id,
  });
  const from = (...ids: string[]) =>
    ids.map((id) => ({ source: "output", source_id: id }));
  const act = (
    id: string,
    label: string,
    inputs: object[],
    outputs = [id + "-out"],
  ) => ({
    id,
    label,
    step_id: "temp:s",
    prerequisites: [],
    inputs,
    outputs: outputs.map((output) => ({ id: output, label: output })),
  });
  // Whisk's second row is not beside its first, and Coat's sugar already feeds Dust.
  const created = await request.post(apiUrl + "/api/recipes", {
    headers,
    data: {
      operation_id: "shortbread",
      document: {
        title: "Shortbread",
        ingredients: [
          { id: "temp:flour", text: "125 g flour" },
          {
            id: "temp:sugar",
            text:
              "20 g golden caster sugar, plus a little more for the top, " +
              long,
          },
          { id: "temp:milk", text: "250 ml milk" },
          { id: "temp:egg", text: "1 egg" },
        ],
        steps: [{ id: "temp:s", text: "Make shortbread." }],
        engineering: {
          complete: true,
          totals: [],
          actions: [
            act("sift", "Sift", [line("sugar")], ["fine", "rest"]),
            act("whisk", "Whisk " + long, [line("flour"), line("milk")]),
            act("dust", "Dust", from("fine")),
            act("coat", "Coat", [...from("rest"), line("egg")]),
            act("bake", "Bake", from("whisk-out", "dust-out", "coat-out")),
          ],
        },
      },
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Shortbread" }));
  await expect(table(page).getByText("Into Whisk")).toBeVisible();
  await expect(table(page).getByText("also into Coat")).toBeVisible();
  await press(page, "Adjust layout");
  await size(page, 3, "14");
  await expect.poll(() => width(page, 3)).toBeCloseTo(224, 0);
  // An automatic cell holds at most 16rem of text, plus its card's and cell's padding and borders.
  for (const stage of [1, 2])
    expect(await width(page, stage)).toBeLessThanOrEqual(16 * 16 + 32);
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("moves a branch and saves by touch, with readable widths", async ({
    page,
    request,
  }) => {
    const { layout, revisions } = await seed(page, request);
    await open(page);
    await page.getByRole("button", { name: "Adjust layout" }).tap();
    await page
      .getByRole("button", { name: "Move branch Slice lemon up" })
      .tap();
    await expect(panel(page).getByRole("alert")).toContainText(
      "needs Mix batter first",
    );
    await page.screenshot({
      path: "shots/e02b2-phone-refused.png",
      fullPage: true,
    });
    await page.getByRole("button", { name: "Move branch Whisk dry up" }).tap();
    await expect(page.getByText("Layout changes are not saved.")).toBeVisible();

    // Auto shows the branches beside each other on a phone, in the same order.
    const left = async (step: string) =>
      (await page.getByRole("article", { name: step }).boundingBox())!.x;
    await expect
      .poll(async () => (await left("Whisk dry")) < (await left("Whisk wet")))
      .toBe(true);
    await expect(
      page
        .getByRole("region", { name: "Ingredients", exact: true })
        .locator("strong"),
    ).toHaveText(SWAPPED.slice(0, 5));
    await page.getByRole("button", { name: "Save layout" }).tap();
    await expect(panel(page).getByText("Layout saved.")).toBeVisible();
    await page.screenshot({
      path: "shots/e02b2-phone-vertical.png",
      fullPage: true,
    });

    await page.getByRole("button", { name: "Table", exact: true }).tap();
    await size(page, 1, "12");
    await size(page, 3, "20");
    await expect.poll(() => width(page, 1)).toBeCloseTo(192, 0);
    await expect.poll(() => width(page, 3)).toBeCloseTo(320, 0);
    expect(await clipped(page)).toEqual([]);
    await page.getByRole("button", { name: "Save layout" }).tap();
    await expect(panel(page).getByText("Layout saved.")).toBeVisible();
    expect((await layout()).widths).toEqual({
      wet: 12,
      dry: 12,
      heat: 12,
      zest: 20,
      cook: 20,
    });
    await page.screenshot({
      path: "shots/e02b2-phone-widths.png",
      fullPage: true,
    });
    await table(page).screenshot({ path: "shots/e02b2-phone-table.png" });

    // Kitchen view keeps the order without controls. Large text ignores the saved widths.
    await page.getByRole("button", { name: "Kitchen view" }).tap();
    await expect(
      page.getByRole("button", { name: "Adjust layout" }),
    ).toHaveCount(0);
    await expect(panel(page)).toHaveCount(0);
    await settingsLoaded(page);
    await page.getByText("Kitchen settings").tap();
    await page.getByRole("button", { name: "200%" }).tap();
    await expect.poll(() => width(page, 3)).toBeLessThan(390);
    await expect(rows(page)).toHaveText(SWAPPED);
    await page
      .getByRole("region", { name: "Table of the diagram" })
      .scrollIntoViewIfNeeded();
    await page.screenshot({ path: "shots/e02b2-phone-kitchen-200.png" });
    expect(await revisions()).toBe(1);
  });
});
