import { randomUUID } from "node:crypto";
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { apiUrl } from "./api-url";
import { tabTo as reach } from "./dinners";
import { expectFocusShown, pressEnter } from "./keyboard";
import {
  deeper,
  fromMenu,
  openChoices,
  recipeLoaded,
  saveChoices,
} from "./loaded";
import { devMode, onEachDevice, openLibrary, test } from "./fixtures";
import { openShopping } from "./shopping";

const shots = process.env.E02A2_SHOTS;

function line(
  id: string,
  text: string,
  food: string,
  value: string,
  unit: string,
  group: string,
) {
  return {
    id: "temp:" + id,
    text,
    group: "temp:" + group,
    interpretation: {
      requirements: [{ choices: [{ food, amount: { value, unit } }] }],
    },
  };
}

function carbonara() {
  const act = (id: string, label: string, step_id: string, extra: object) => ({
    id,
    step_id: "temp:" + step_id,
    label,
    prerequisites: [],
    inputs: [],
    outputs: [],
    ...extra,
  });
  return {
    title: "Carbonara",
    ingredient_groups: [
      { id: "temp:pasta", title: "Pasta" },
      { id: "temp:sauce", title: "Sauce" },
      { id: "temp:topping", title: "Topping" },
    ],
    ingredients: [
      line("pancetta", "100 g pancetta", "pancetta", "100", "g", "pasta"),
      line("spaghetti", "200 g spaghetti", "spaghetti", "200", "g", "pasta"),
      line("yolks", "80 g egg yolks", "egg yolks", "80", "g", "sauce"),
      line("parm1", "50 g parmesan", "parmesan", "50", "g", "sauce"),
      line("parm2", "50 g parmesan", "parmesan", "50", "g", "topping"),
    ],
    steps: [
      { id: "temp:s-crisp", text: "Crisp the pancetta. Reserve the fat [B]." },
      {
        id: "temp:s-boil",
        text: "Boil the spaghetti. Reserve pasta water [A].",
      },
      {
        id: "temp:s-toss",
        text: "Toss the spaghetti with the pancetta and [B].",
      },
      { id: "temp:s-whisk", text: "Whisk the yolks and parmesan." },
      { id: "temp:s-emulsify", text: "Emulsify with [A]." },
      { id: "temp:s-bake", text: "Bake the remaining parmesan." },
      { id: "temp:s-serve", text: "Serve at once." },
    ],
    engineering: {
      complete: true,
      totals: [
        { ingredient_id: "temp:pancetta", quantity: "100", unit: "g" },
        { ingredient_id: "temp:spaghetti", quantity: "200", unit: "g" },
        { ingredient_id: "temp:yolks", quantity: "80", unit: "g" },
        { ingredient_id: "temp:parm1", quantity: "50", unit: "g" },
        { ingredient_id: "temp:parm2", quantity: "50", unit: "g" },
      ],
      actions: [
        act("crisp", "Crisp pancetta", "s-crisp", {
          inputs: [
            {
              source: "ingredient",
              source_id: "temp:pancetta",
              quantity: "100",
            },
          ],
          outputs: [
            { id: "bits", label: "Crisped pancetta" },
            {
              id: "fat",
              label: "Pancetta fat",
              quantity: "30",
              unit: "g",
              reference: "B",
            },
          ],
        }),
        act("boil", "Boil spaghetti", "s-boil", {
          inputs: [
            {
              source: "ingredient",
              source_id: "temp:spaghetti",
              quantity: "200",
            },
          ],
          outputs: [
            { id: "drained", label: "Drained spaghetti" },
            {
              id: "water",
              label: "Pasta water",
              quantity: "150",
              unit: "ml",
              reference: "A",
            },
          ],
        }),
        act("toss", "Toss spaghetti", "s-toss", {
          inputs: [
            { source: "output", source_id: "drained" },
            { source: "output", source_id: "bits" },
            {
              source: "output",
              source_id: "fat",
              quantity: "30",
              reference: "B",
            },
          ],
          outputs: [{ id: "toss-out", label: "Tossed spaghetti" }],
        }),
        act("whisk", "Whisk sauce", "s-whisk", {
          inputs: [
            { source: "ingredient", source_id: "temp:yolks", quantity: "80" },
            { source: "ingredient", source_id: "temp:parm1", quantity: "50" },
          ],
          outputs: [{ id: "sauce", label: "Sauce" }],
        }),
        act("emulsify", "Emulsify sauce", "s-emulsify", {
          inputs: [
            { source: "output", source_id: "toss-out" },
            { source: "output", source_id: "sauce" },
            {
              source: "output",
              source_id: "water",
              quantity: "150",
              reference: "A",
            },
          ],
        }),
        act("bake", "Bake crisps", "s-bake", {
          prerequisites: ["whisk"],
          inputs: [
            { source: "ingredient", source_id: "temp:parm2", quantity: "50" },
          ],
        }),
      ],
    },
  };
}

async function signUp(page: Page, name: string) {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill(name);
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await devMode(page);
  await expect(page.getByRole("button", { name: "New recipe" })).toBeEnabled();
  return page.evaluate(() => sessionStorage.getItem("platform-token"));
}

async function openEngineering(page: Page, title = "Carbonara") {
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: title }));
  await recipeLoaded(page);
  await fromMenu(page, "How this recipe opens", pressEnter);
  await expect(
    page.getByRole("button", { name: "Save for this recipe" }),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: "Diagram" })).toBeEnabled();
  await pressEnter(page.getByRole("tab", { name: "Diagram" }));
  await expect(page.getByRole("group", { name: "Layout" })).toBeVisible();
}

async function createCarbonara(
  request: APIRequestContext,
  token: string,
  operation: string,
) {
  const created = await request.post(apiUrl + "/api/recipes", {
    headers: { Authorization: "Bearer " + token },
    data: { operation_id: operation, document: carbonara() },
  });
  expect(created.status()).toBe(201);
  return created.json();
}

async function saveScale2(page: Page) {
  const section = await openChoices(page, pressEnter);
  await pressEnter(deeper(section, /More$/));
  await section.getByLabel("Exact multiplier").fill("2");
  await pressEnter(
    section.getByRole("button", { name: "Use this multiplier" }),
  );
  await saveChoices(section, pressEnter);
  return section;
}

async function tabTo(page: Page, ariaLabel: string, backwards = false) {
  await page.evaluate(() =>
    (document.activeElement as HTMLElement | null)?.blur(),
  );
  for (let i = 0; i < 60; i++) {
    const current = await page.evaluate(
      () => document.activeElement?.getAttribute("aria-label") ?? "",
    );
    if (current === ariaLabel) return;
    await page.keyboard.press(backwards ? "Shift+Tab" : "Tab");
  }
  throw new Error("Tab never reached " + ariaLabel);
}

const inViewport = async (locator: Locator, page: Page) => {
  const box = await locator.boundingBox();
  if (!box) return false;
  const viewport = page.viewportSize()!;
  return box.y >= 0 && box.y + box.height <= viewport.height;
};

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("follows a reserve and returns by keyboard", async ({
    page,
    request,
  }) => {
    const token = await signUp(page, `e02a2_kb_${randomUUID()}`);
    await createCarbonara(request, token, "e02a2-kb");
    await openEngineering(page);
    await expect(
      page.getByRole("region", { name: "Steps from top to bottom" }),
    ).toBeVisible();
    await saveScale2(page);
    await expect(
      page.getByRole("article", { name: "Boil spaghetti" }),
    ).toContainText("Pasta water · 300 ml");
    await expect(
      page.getByRole("article", { name: "Emulsify sauce" }),
    ).toContainText("Pasta water from Boil spaghetti · 300 ml");
    const source = page.getByRole("button", { name: "[A] to Emulsify sauce" });
    const destination = page.getByRole("button", {
      name: "[A] from Boil spaghetti",
    });
    expect(await inViewport(destination, page)).toBe(false);
    await pressEnter(source);
    await expect(destination).toBeFocused();
    expect(await inViewport(destination, page)).toBe(true);
    await expect(destination).toHaveAttribute("aria-current", "true");
    await expect(source).toHaveAttribute("aria-current", "true");
    await expect(
      page.getByRole("button", { name: "[B] to Toss spaghetti" }),
    ).not.toHaveAttribute("aria-current");
    if (shots)
      await page.screenshot({
        path: `${shots}/phone-reference-destination.png`,
      });
    if (shots)
      await page.screenshot({
        path: `${shots}/phone-vertical-trace.png`,
        fullPage: true,
      });
    await pressEnter(destination);
    await expect(source).toBeFocused();
    expect(await inViewport(source, page)).toBe(true);
    if (shots)
      await page.screenshot({ path: `${shots}/phone-reference-return.png` });
    // Keyboard-only focus: Tab to a Trace button, then a group button.
    await tabTo(page, "Trace 50 g parmesan (ingredient 4) from Whisk sauce");
    if (shots)
      await page.screenshot({ path: `${shots}/phone-focus-trace.png` });
    await tabTo(page, "Sauce (2)", true);
    if (shots)
      await page.screenshot({ path: `${shots}/phone-focus-group.png` });
    await page.keyboard.press("Escape");
    await expect(page.getByText(/Tracing/)).toHaveCount(0);
    if (shots)
      await page.screenshot({
        path: `${shots}/phone-vertical.png`,
        fullPage: true,
      });
  });

  test("reads by touch, clears, switches layout and collapses a group", async ({
    page,
    request,
  }) => {
    const token = await signUp(page, `e02a2_touch_${randomUUID()}`);
    await createCarbonara(request, token, "e02a2-touch");
    await openEngineering(page);
    await page.getByRole("button", { name: "[A] to Emulsify sauce" }).tap();
    await expect(
      page.getByRole("button", { name: "[A] from Boil spaghetti" }),
    ).toBeFocused();
    await page.getByRole("button", { name: "[A] from Boil spaghetti" }).tap();
    await expect(
      page.getByRole("button", { name: "[A] to Emulsify sauce" }),
    ).toBeFocused();
    await page.getByRole("button", { name: "Clear trace" }).tap();
    await expect(page.getByText(/Tracing/)).toHaveCount(0);
    await page.getByRole("button", { name: "Table", exact: true }).tap();
    await expect(page.getByRole("table")).toBeVisible();
    await page.getByRole("button", { name: "Sauce (2)" }).tap();
    await expect(
      page.getByRole("button", { name: "Sauce (2)" }),
    ).toHaveAttribute("aria-expanded", "false");
    await expect(
      page.getByRole("article", { name: "Whisk sauce" }),
    ).toBeVisible();
    await expect(
      page.getByRole("article", { name: "Emulsify sauce" }),
    ).toBeVisible();
    if (shots)
      await page.screenshot({ path: `${shots}/phone-collapsed-top.png` });
    await page
      .getByRole("region", { name: "Table of the diagram" })
      .evaluate((node) => node.scrollTo(0, node.scrollHeight));
    if (shots) await page.screenshot({ path: `${shots}/phone-collapsed.png` });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  });

  test("layout follows width and keeps trace and scale", async ({
    page,
    request,
  }) => {
    const token = await signUp(page, `e02a2_layout_${randomUUID()}`);
    await createCarbonara(request, token, "e02a2-layout");
    await openEngineering(page);
    await saveScale2(page);
    await page
      .getByRole("button", {
        name: "Trace 50 g parmesan (ingredient 4) from Whisk sauce",
      })
      .tap();
    await expect(page.getByText(/Tracing 50 g parmesan/)).toBeVisible();
    const bothEnds = async () => {
      await expect(
        page.getByRole("article", { name: "Boil spaghetti" }),
      ).toContainText("Pasta water · 300 ml");
      await expect(
        page.getByRole("article", { name: "Emulsify sauce" }),
      ).toContainText("Pasta water from Boil spaghetti · 300 ml");
    };
    await page.setViewportSize({ width: 768, height: 900 });
    await expect(page.getByRole("table")).toBeVisible();
    if (shots)
      await page.screenshot({
        path: `${shots}/layout-auto-768.png`,
        fullPage: true,
      });
    await expect(page.getByText(/Tracing 50 g parmesan/)).toBeVisible();
    await bothEnds();
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(page.getByRole("table")).toBeVisible();
    await bothEnds();
    if (shots)
      await page.screenshot({
        path: `${shots}/layout-auto-1280.png`,
        fullPage: true,
      });
    await page
      .getByRole("article", { name: "Emulsify sauce" })
      .scrollIntoViewIfNeeded();
    if (shots)
      await page.screenshot({
        path: `${shots}/layout-1280-emulsify.png`,
        fullPage: true,
      });
    await page.getByRole("button", { name: "Vertical", exact: true }).tap();
    await expect(
      page.getByRole("region", { name: "Steps from top to bottom" }),
    ).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(
      page.getByRole("region", { name: "Steps from top to bottom" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Table", exact: true }).tap();
    await expect(page.getByRole("table")).toBeVisible();
    await page.getByRole("button", { name: "Auto", exact: true }).tap();
    await expect(
      page.getByRole("region", { name: "Steps from top to bottom" }),
    ).toBeVisible();
    if (shots)
      await page.screenshot({
        path: `${shots}/phone-auto.png`,
        fullPage: true,
      });
    await page.getByRole("button", { name: "Table", exact: true }).tap();
    const region = page.getByRole("region", {
      name: "Table of the diagram",
    });
    await region.scrollIntoViewIfNeeded();
    expect(
      await region.evaluate((node) => node.scrollWidth > node.clientWidth),
    ).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    if (shots) await page.screenshot({ path: `${shots}/phone-table.png` });
  });

  test("tracing a hidden ingredient expands its group and keeps other collapses", async ({
    page,
    request,
  }) => {
    const token = await signUp(page, `e02a2_hidden_${randomUUID()}`);
    await createCarbonara(request, token, "e02a2-hidden");
    await openEngineering(page);
    await expect(
      page.getByRole("region", { name: "Steps from top to bottom" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Sauce (2)" }).tap();
    await expect(
      page.getByRole("button", { name: "Sauce (2)" }),
    ).toHaveAttribute("aria-expanded", "false");
    if (shots)
      await page.screenshot({
        path: `${shots}/phone-hidden-before.png`,
        fullPage: true,
      });
    await page
      .getByRole("button", {
        name: "Trace 50 g parmesan (ingredient 4) from Whisk sauce",
      })
      .tap();
    await expect(
      page.getByRole("button", { name: "Sauce (2)" }),
    ).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText(/Tracing 50 g parmesan/)).toBeVisible();
    if (shots)
      await page.screenshot({
        path: `${shots}/phone-hidden-after.png`,
        fullPage: true,
      });
    await page.getByRole("button", { name: "Topping (1)" }).tap();
    await page.getByRole("button", { name: "Table", exact: true }).tap();
    await expect(
      page.getByRole("button", { name: "Sauce (2)" }),
    ).toHaveAttribute("aria-expanded", "true");
    await expect(
      page.getByRole("button", { name: "Topping (1)" }),
    ).toHaveAttribute("aria-expanded", "false");
    await page
      .getByRole("region", { name: "Table of the diagram" })
      .evaluate((node) => node.scrollTo(0, node.scrollHeight));
    if (shots)
      await page.screenshot({ path: `${shots}/phone-collapsed-table.png` });
  });

  test("quantity details keep the trace and the checked row", async ({
    page,
    request,
  }) => {
    const token = await signUp(page, `e02a2_qq_${randomUUID()}`);
    await createCarbonara(request, token, "e02a2-qq");
    await openEngineering(page);
    const section = await saveScale2(page);
    await pressEnter(deeper(section, "Checklist"));
    await section
      .getByLabel("Boil the spaghetti. Reserve pasta water [A].")
      .check();
    await saveChoices(section, pressEnter);
    await page.getByRole("button", { name: "Table", exact: true }).tap();
    await page
      .getByRole("button", { name: "Trace 50 g parmesan (ingredient 4)" })
      .tap();
    await expect(page.getByText(/Tracing 50 g parmesan/)).toBeVisible();
    const quantity = page.getByRole("button", {
      name: "Convert quantity for 200 g spaghetti (ingredient 2)",
    });
    await quantity.tap();
    await expect(page.getByText("Original · 200 g spaghetti")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(quantity).toBeFocused();
    await expect(
      page.getByRole("article", { name: "Whisk sauce" }),
    ).toContainText("In trace");
    await expect(
      section.getByLabel("Boil the spaghetti. Reserve pasta water [A]."),
    ).toBeChecked();
  });

  test("large text keeps every row reachable without page overflow", async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    const token = await signUp(page, `e02a2_zoom_${randomUUID()}`);
    await createCarbonara(request, token, "e02a2-zoom");
    await openEngineering(page);
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    expect(
      await page.evaluate(
        () => getComputedStyle(document.documentElement).fontSize,
      ),
    ).toBe("32px");
    await expect(
      page.getByRole("region", { name: "Steps from top to bottom" }),
    ).toBeVisible();
    if (shots)
      await page.screenshot({
        path: `${shots}/zoom-vertical.png`,
        fullPage: true,
      });
    for (const label of [
      "Crisp pancetta",
      "Boil spaghetti",
      "Toss spaghetti",
      "Whisk sauce",
      "Emulsify sauce",
      "Bake crisps",
    ]) {
      await page.getByRole("article", { name: label }).scrollIntoViewIfNeeded();
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.getByRole("button", { name: "Table", exact: true }).tap();
    await expect(page.getByRole("table")).toBeVisible();
    const lastRow = page
      .getByRole("rowheader", { name: /50 g parmesan/ })
      .last();
    await lastRow.scrollIntoViewIfNeeded();
    await expect(lastRow).toBeVisible();
    const lastBox = await lastRow.boundingBox();
    expect(
      lastBox &&
        lastBox.y < page.viewportSize()!.height &&
        lastBox.y + lastBox.height > 0,
    ).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    if (shots)
      await page.screenshot({
        path: `${shots}/zoom-table.png`,
        fullPage: true,
      });
    if (shots)
      await page.screenshot({ path: `${shots}/zoom-table-bottom.png` });
    await page
      .getByRole("article", { name: "Crisp pancetta" })
      .scrollIntoViewIfNeeded();
    if (shots) await page.screenshot({ path: `${shots}/zoom-table-stage.png` });
  });
});

test("desktop vertical override shows every action with inputs", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const token = await signUp(page, `e02a2_desktop_${randomUUID()}`);
  await createCarbonara(request, token, "e02a2-desktop");
  await openEngineering(page);
  await expect(page.getByRole("table")).toBeVisible();
  await pressEnter(page.getByRole("button", { name: "Vertical", exact: true }));
  const region = page.getByRole("region", { name: "Steps from top to bottom" });
  await expect(region).toBeVisible();
  for (const label of [
    "Crisp pancetta",
    "Boil spaghetti",
    "Toss spaghetti",
    "Whisk sauce",
    "Emulsify sauce",
    "Bake crisps",
  ]) {
    await expect(region.getByRole("article", { name: label })).toBeVisible();
  }
  await expect(region).toContainText("Pasta water from Boil spaghetti");
  await expect(region).toContainText("Sauce from Whisk sauce");
  await expect(region).toContainText("Serve at once.");
  await region
    .getByRole("article", { name: "Crisp pancetta" })
    .locator("summary")
    .click();
  await expect(
    region.getByRole("article", { name: "Crisp pancetta" }),
  ).toContainText("Crisp the pancetta. Reserve the fat [B].");
  if (shots)
    await page.screenshot({ path: `${shots}/desktop-vertical-fullstep.png` });
  if (shots)
    await page.screenshot({
      path: `${shots}/desktop-vertical.png`,
      fullPage: true,
    });
});

test("rest instructions and waiting survive layout switches", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const token = await signUp(page, `e02a2_rest_${randomUUID()}`);
  const act = (id: string, label: string, step_id: string, extra: object) => ({
    id,
    step_id: "temp:" + step_id,
    label,
    prerequisites: [],
    inputs: [],
    outputs: [],
    ...extra,
  });
  const created = await request.post(apiUrl + "/api/recipes", {
    headers: { Authorization: "Bearer " + token },
    data: {
      operation_id: "e02a2-rest",
      document: {
        title: "Pancakes",
        ingredients: [
          { id: "temp:milk", text: "200 ml milk" },
          { id: "temp:flour", text: "125 g flour" },
          { id: "temp:butter", text: "50 g butter" },
        ],
        steps: [
          { id: "temp:s-whisk", text: "Whisk the milk." },
          { id: "temp:s-sift", text: "Sift the flour." },
          { id: "temp:s-combine", text: "Combine both." },
          { id: "temp:s-rest", text: "Rest batter 5 minutes." },
          { id: "temp:s-fry", text: "Fry in the pan." },
        ],
        engineering: {
          complete: true,
          totals: [
            { ingredient_id: "temp:milk", quantity: "200", unit: "ml" },
            { ingredient_id: "temp:flour", quantity: "125", unit: "g" },
            { ingredient_id: "temp:butter", quantity: "50", unit: "g" },
          ],
          actions: [
            act("whisk", "Whisk milk", "s-whisk", {
              inputs: [
                {
                  source: "ingredient",
                  source_id: "temp:milk",
                  remainder: true,
                },
              ],
              outputs: [{ id: "wet", label: "Wet" }],
            }),
            act("sift", "Sift flour", "s-sift", {
              inputs: [
                {
                  source: "ingredient",
                  source_id: "temp:flour",
                  remainder: true,
                },
              ],
              outputs: [{ id: "dry", label: "Dry" }],
            }),
            act("combine", "Combine", "s-combine", {
              inputs: [
                { source: "output", source_id: "wet" },
                { source: "output", source_id: "dry" },
              ],
              outputs: [{ id: "batter", label: "Batter" }],
            }),
            act("rest", "Rest batter", "s-rest", {
              passive_minutes: "5",
              inputs: [{ source: "output", source_id: "batter" }],
              outputs: [{ id: "rested", label: "Rested batter" }],
            }),
            act("fry", "Fry", "s-fry", {
              inputs: [
                { source: "output", source_id: "rested" },
                { source: "ingredient", source_id: "temp:butter" },
              ],
              outputs: [],
            }),
          ],
        },
      },
    },
  });
  expect(created.status()).toBe(201);
  await openEngineering(page, "Pancakes");
  await expect(
    page.getByRole("region", { name: "Steps from top to bottom" }),
  ).toContainText("Rest batter 5 minutes.");
  if (shots)
    await page.screenshot({
      path: `${shots}/phone-rest-vertical.png`,
      fullPage: true,
    });
  await pressEnter(page.getByRole("button", { name: "Table", exact: true }));
  const table = page.getByRole("table");
  await expect(table).toContainText("Rest batter 5 minutes.");
  await expect(page.locator("[data-idle]")).toHaveCount(3);
  if (shots)
    await page.screenshot({
      path: `${shots}/phone-rest-table.png`,
      fullPage: true,
    });
});

/** The table names the ingredient alone, and the steps also say where it goes. */
const parmesan = (page: Page) =>
  page
    .getByRole("button", { name: /^Trace 50 g parmesan \(ingredient 4\)/ })
    .filter({ visible: true })
    .first();

onEachDevice(() => {
  test("reading by touch writes nothing and adds no shopping demand", async ({
    page,
    request,
  }) => {
    const token = await signUp(page, `e02a2_read_${randomUUID()}`);
    const recipe = await createCarbonara(request, token, "e02a2-read");
    await openEngineering(page);
    await saveScale2(page);
    const writes: string[] = [];
    page.on("request", (req) => {
      if (!["GET", "HEAD"].includes(req.method()))
        writes.push(req.method() + " " + req.url());
    });
    await parmesan(page).tap();
    await page.getByRole("button", { name: "[A] to Emulsify sauce" }).tap();
    await page.getByRole("button", { name: "Vertical", exact: true }).tap();
    await page.getByRole("button", { name: "Table", exact: true }).tap();
    await page.getByRole("button", { name: "Sauce (2)" }).tap();
    await expect(page.getByText(/Tracing/)).toBeVisible();
    expect(writes).toEqual([]);
    const after = await request.get(apiUrl + "/api/recipes/" + recipe.id, {
      headers: { Authorization: "Bearer " + token },
    });
    expect((await after.json()).revision_id).toBe(recipe.revision_id);
    await pressEnter(
      page.getByRole("button", { name: "Add to shopping list" }),
    );
    await openShopping(page, pressEnter);
    const list = page.locator("main");
    await expect(list).toContainText("pancetta");
    await expect(list).not.toContainText("Pasta water");
    await expect(list).not.toContainText("Pancetta fat");
  });

  test("the reserve and a trace are followed by keyboard alone", async ({
    page,
    request,
  }) => {
    const token = await signUp(page, `e02a2_keys_${randomUUID()}`);
    await createCarbonara(request, token, "e02a2-keys");
    await openEngineering(page);
    await saveScale2(page);
    // Both ends say the amount, whichever layout the width chose.
    await expect(
      page.getByRole("article", { name: "Boil spaghetti" }),
    ).toContainText("Pasta water · 300 ml");
    await expect(
      page.getByRole("article", { name: "Emulsify sauce" }),
    ).toContainText("Pasta water from Boil spaghetti · 300 ml");
    await reach(page, page.getByRole("button", { name: "[A] to Emulsify" }));
    await page.keyboard.press("Enter");
    const other = page.getByRole("button", { name: "[A] from Boil spaghetti" });
    await expect(other).toBeFocused();
    await expect(other).toBeInViewport();
    await expectFocusShown(other);
    await reach(page, parmesan(page));
    await page.keyboard.press("Enter");
    await expect(page.getByText(/^Tracing 50 g parmesan/)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByText(/Tracing/)).toHaveCount(0);
  });
});
