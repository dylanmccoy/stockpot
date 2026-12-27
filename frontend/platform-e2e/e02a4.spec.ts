import { writeFileSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { APIRequestContext, Page } from "@playwright/test";
import { apiUrl } from "./api-url";
import { expect } from "@playwright/test";
import { test, openLibrary } from "./fixtures";
import { pressEnter } from "./keyboard";
import {
  deeper,
  fromMenu,
  openChoices,
  recipeLoaded,
  saveChoices,
} from "./loaded";

const shots = process.env.E02A4_SHOTS;

type Line = { id: string; text: string };

function act(id: string, label: string, step: string, extra: object = {}) {
  return {
    id,
    step_id: "temp:" + step,
    label,
    prerequisites: [],
    inputs: [],
    outputs: [],
    ...extra,
  };
}
const take = (id: string, extra: object = {}) => ({
  source: "ingredient",
  source_id: "temp:" + id,
  remainder: true,
  ...extra,
});
const made = (id: string, extra: object = {}) => ({
  source: "output",
  source_id: id,
  ...extra,
});
const line = (
  id: string,
  text: string,
  food: string,
  value: string,
  unit: string,
) => ({
  id: "temp:" + id,
  text,
  group: null as string | null,
  interpretation: {
    requirements: [{ choices: [{ food, amount: { value, unit } }] }],
  },
});

function carbonara() {
  const ingredients = [
    line("spaghetti", "200 g spaghetti", "spaghetti", "200", "g"),
    line("yolks", "80 g egg yolks", "egg yolks", "80", "g"),
    line("parm", "50 g parmesan", "parmesan", "50", "g"),
    {
      id: "temp:pepper",
      text: "black pepper",
      group: null as string | null,
      interpretation: undefined as never,
    },
  ];
  ingredients[1].group = ingredients[2].group = "temp:sauce";
  return {
    title: "Carbonara",
    ingredient_groups: [{ id: "temp:sauce", title: "Sauce" }],
    ingredients,
    steps: [
      {
        id: "temp:boil",
        text: "Boil the spaghetti. Reserve 150 ml pasta water [A].",
      },
      { id: "temp:whisk", text: "Whisk the yolks and parmesan." },
      { id: "temp:emulsify", text: "Emulsify with [A]." },
      { id: "temp:serve", text: "Serve at once." },
    ],
    engineering: {
      complete: true,
      totals: [
        { ingredient_id: "temp:spaghetti", quantity: "200", unit: "g" },
        { ingredient_id: "temp:yolks", quantity: "80", unit: "g" },
        { ingredient_id: "temp:parm", quantity: "50", unit: "g" },
      ],
      actions: [
        act("boil", "Boil spaghetti", "boil", {
          inputs: [take("spaghetti")],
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
        act("whisk", "Whisk sauce", "whisk", {
          inputs: [
            take("yolks"),
            take("parm"),
            { source: "ingredient", source_id: "temp:pepper" },
          ],
          outputs: [{ id: "sauce", label: "Sauce" }],
        }),
        act("emulsify", "Emulsify sauce", "emulsify", {
          passive_minutes: "1",
          inputs: [
            made("drained"),
            made("sauce"),
            made("water", { quantity: "150", reference: "A" }),
          ],
        }),
      ],
    },
  };
}

/** Carbonara with enough between the two [A] ends to put them on different pages. */
function carbonaraAcrossPages() {
  const recipe = carbonara();
  const [boil, whisk, emulsify, serve] = recipe.steps;
  const filler = Array.from({ length: 30 }, (_, n) => ({
    id: "temp:f" + n,
    text: `Meanwhile ${n + 1}. ` + sentence.repeat(2),
  }));
  const warm = [0, 1, 2].map((n) =>
    act("warm" + n, "Warm bowl " + (n + 1), "f" + n, {
      prerequisites: [n ? "warm" + (n - 1) : "whisk"],
    }),
  );
  recipe.title = "Carbonara across pages";
  recipe.steps = [boil, whisk, ...filler, emulsify, serve];
  recipe.engineering.actions[2] = {
    ...recipe.engineering.actions[2],
    prerequisites: ["warm2"] as never[],
  };
  recipe.engineering.actions.splice(2, 0, ...warm);
  return recipe;
}

function pancakes() {
  return {
    title: "Pancakes",
    ingredients: [
      line("flour", "125 g flour", "flour", "125", "g"),
      line("milk", "200 ml milk", "milk", "200", "ml"),
    ],
    steps: [
      { id: "temp:whisk", text: "Whisk the flour and milk." },
      { id: "temp:rest", text: "Rest batter 5 minutes." },
      { id: "temp:fry", text: "Fry and serve with a final squeeze of lemon." },
    ],
    engineering: {
      complete: true,
      totals: [
        { ingredient_id: "temp:flour", quantity: "125", unit: "g" },
        { ingredient_id: "temp:milk", quantity: "200", unit: "ml" },
      ],
      actions: [
        act("whisk", "Whisk batter", "whisk", {
          inputs: [take("flour"), take("milk")],
          outputs: [{ id: "batter", label: "Batter" }],
        }),
        act("rest", "Rest batter", "rest", {
          passive_minutes: "5",
          inputs: [made("batter")],
          outputs: [{ id: "rested", label: "Rested batter" }],
        }),
        act("fry", "Fry pancakes", "fry", { inputs: [made("rested")] }),
      ],
    },
  };
}

const sentence =
  "Stir gently over a low heat, scraping the base of the pan, until the mixture thickens and smells sweet. ";

/** Prose only, long enough for several pages. */
function longPlain() {
  return {
    title: "Long plain recipe",
    ingredients: Array.from({ length: 45 }, (_, n) => ({
      id: "temp:i" + n,
      text: `${n + 1} g ingredient number ${n + 1}`,
    })),
    steps: [
      ...Array.from({ length: 40 }, (_, n) => ({
        id: "temp:s" + n,
        text: `Step ${n + 1}. ` + sentence.repeat(2),
      })),
      { id: "temp:last", text: "FINAL INSTRUCTION: serve." },
    ],
  };
}

/** Forty rows and eight stages, with one cell spanning every row and a reserve used at the end. */
function longWide() {
  const ingredients: Line[] = Array.from({ length: 40 }, (_, n) =>
    line(
      "i" + n,
      `${n + 1} g spice ${n + 1}`,
      "spice " + (n + 1),
      String(n + 1),
      "g",
    ),
  );
  const batches = Array.from({ length: 10 }, (_, b) =>
    act("batch" + b, "Toast batch " + (b + 1), "toast", {
      inputs: [0, 1, 2, 3].map((k) => take("i" + (b * 4 + k))),
      // Taller than one row, so a merged cell starting near a page end has to flow on.
      cue: sentence.repeat(3) + "END" + (b + 1),
      outputs: [
        { id: "out" + b, label: "Toasted mix " + (b + 1) },
        ...(b === 0
          ? [
              {
                id: "water",
                label: "Soaking water",
                quantity: "150",
                unit: "ml",
                reference: "A",
              },
            ]
          : []),
      ],
    }),
  );
  let last = "all";
  const chain = Array.from({ length: 6 }, (_, n) => {
    const action = act("c" + n, "Simmer round " + (n + 1), "simmer", {
      passive_minutes: "10",
      cue: "Stir until glossy",
      inputs: [
        made(last),
        ...(n === 5
          ? [made("water", { quantity: "150", reference: "A" })]
          : []),
      ],
      outputs: [{ id: "r" + n, label: "Sauce round " + (n + 1) }],
    });
    last = "r" + n;
    return action;
  });
  return {
    title: "Long wide recipe",
    ingredients,
    steps: [
      {
        id: "temp:toast",
        text: "Toast each batch. Reserve 150 ml soaking water [A].",
      },
      { id: "temp:grind", text: "Grind everything together." },
      {
        id: "temp:simmer",
        text: "Simmer, adding [A] at the end. " + sentence.repeat(3),
      },
      ...Array.from({ length: 12 }, (_, n) => ({
        id: "temp:x" + n,
        text: `Note ${n + 1}. ` + sentence,
      })),
      { id: "temp:last", text: "FINAL INSTRUCTION: serve." },
    ],
    engineering: {
      complete: true,
      totals: ingredients.map((l, n) => ({
        ingredient_id: l.id,
        quantity: String(n + 1),
        unit: "g",
      })),
      actions: [
        ...batches,
        act("grind", "Grind everything", "grind", {
          inputs: batches.map((_, b) => made("out" + b)),
          outputs: [{ id: "all", label: "Spice blend" }],
        }),
        ...chain,
      ],
    },
  };
}

async function open(
  page: Page,
  request: APIRequestContext,
  document: object,
  title: string,
  scale2 = true,
) {
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  const created = await request.post(apiUrl + "/api/recipes", {
    headers,
    data: { operation_id: randomUUID(), document },
  });
  expect(created.status()).toBe(201);
  const recipe = await created.json();
  const url = `${apiUrl}/api/recipes/${recipe.id}/cooking-plan`;
  if (scale2) {
    const plan = await (await request.get(url, { headers })).json();
    const saved = await request.put(url, {
      headers,
      data: {
        operation_id: randomUUID(),
        base_revision: plan.revision_id,
        version: plan.version,
        scale: "2",
        selections: plan.selections,
        checked: [],
        component_choices: [],
      },
    });
    expect(saved.status()).toBe(200);
  }
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: title }));
  await recipeLoaded(page);
  await fromMenu(page, "Print", pressEnter);
  await expect(printButton(page)).toBeEnabled();
  return {
    id: recipe.id as string,
    revision: recipe.revision_id as string,
    headers,
  };
}

const printButton = (page: Page) =>
  page.getByRole("button", { name: "Print", exact: true });
const format = (page: Page) => page.getByLabel("Print format");

async function showEngineering(page: Page) {
  await pressEnter(page.getByRole("tab", { name: "Diagram" }));
  await expect(page.getByRole("group", { name: "Layout" })).toBeVisible();
}

test("the page and the paper keep the order of the recipe where only some lines have a section", async ({
  signedInPage: page,
  request,
}) => {
  const text = (words: string, group?: string) => ({ text: words, group });
  await open(
    page,
    request,
    {
      ...{ title: "Onion pie", engineering: null },
      ingredient_groups: [{ id: "temp:f", title: "For the filling" }],
      ingredients: [
        text("200 g flour"),
        text("100 g butter"),
        text("2 onions", "temp:f"),
        text("Thyme, to serve"),
      ],
      // The groups stand in another order than their steps, as after a rename.
      instruction_groups: [
        { id: "temp:s", title: "To serve" },
        { id: "temp:d", title: "Make the dough" },
      ],
      steps: [
        text("Preheat the oven."),
        text("Rub the butter into the flour.", "temp:d"),
        text("Knead and chill.", "temp:d"),
        text("Fry the onions and bake the pie."),
        text("Serve warm.", "temp:s"),
      ],
    },
    "Onion pie",
    false,
  );
  const shown = [
    ...["200 g flour", "100 g butter", "For the filling", "2 onions"],
    ...["Thyme, to serve", "Preheat the oven.", "Make the dough"],
    ...["Rub the butter into the flour.", "Knead and chill."],
    ...["Fry the onions and bake the pie.", "To serve", "Serve warm."],
  ];
  await expect(
    page
      .getByRole("region", { name: /^(Ingredients|Steps)$/ })
      .locator("h3, li"),
  ).toContainText(shown);
  if (shots)
    await page.screenshot({ path: `${shots}/order-page.png`, fullPage: true });
  await fromMenu(page, "Print");
  await page.evaluate(() => dispatchEvent(new Event("beforeprint")));
  await page.emulateMedia({ media: "print" });
  const sheet = page.locator("[data-print-sheet]");
  await expect(sheet.locator("h3, li")).toContainText(shown);
  expect(
    await sheet
      .locator("ol")
      .evaluateAll((lists) =>
        lists.map((list) => (list as HTMLOListElement).start),
      ),
  ).toEqual([1, 2, 4, 5]);
  if (shots)
    await page.screenshot({ path: `${shots}/order-paper.png`, fullPage: true });
});

test("prints the chosen format and cancel leaves the page as it was", async ({
  signedInPage: page,
  request,
}) => {
  const recipe = await open(page, request, carbonara(), "Carbonara");
  await showEngineering(page);
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await page.getByRole("button", { name: /^Trace 200 g spaghetti/ }).click();
  await page.getByRole("button", { name: "Sauce (2)" }).click();
  await expect(format(page)).toHaveValue("engineering");
  await format(page).selectOption("traditional");
  // A number typed and not yet used must survive too.
  const section = await openChoices(page);
  await deeper(section, /More$/).click();
  const scale = section.getByLabel("Exact multiplier");
  await scale.fill("3");
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.method() !== "GET") writes.push(r.method() + " " + r.url());
  });
  // Headless Chromium has no dialog: it fires both print events and returns, as Cancel does.
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    for (const name of ["beforeprint", "afterprint"])
      addEventListener(name, () => seen.push(name));
  });
  // Below the choices nothing else stands, so Print is opened again and still knows the format.
  await fromMenu(page, "Print");
  await printButton(page).click();
  expect(
    await page.evaluate(() => (window as unknown as { seen: string[] }).seen),
  ).toEqual(["beforeprint", "afterprint"]);
  await expect(printButton(page)).toBeFocused();
  await expect(page.locator("[data-print-sheet]")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Diagram" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    page.getByRole("button", { name: "Table", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Sauce (2)" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(page.getByText(/Tracing 200 g spaghetti/)).toBeVisible();
  await expect(page.getByText("Amounts for scale 2.")).toBeVisible();
  await fromMenu(page, "Change what I use");
  await expect(scale).toHaveValue("3");

  // The sheet as the printer sees it.
  await fromMenu(page, "Print");
  await format(page).selectOption("engineering");
  await page.evaluate(() => dispatchEvent(new Event("beforeprint")));
  await page.emulateMedia({ media: "print" });
  const sheet = page.locator("[data-print-sheet]");
  await expect(sheet).toBeVisible();
  await expect(page.locator("#root")).toBeHidden();
  await expect(sheet.locator("button, input, select, a, summary")).toHaveCount(
    0,
  );
  await expect(sheet.locator(".in-trace, [data-traced]")).toHaveCount(0);
  await expect(sheet).toContainText("80 g egg yolks");
  // The pepper has no known amount: it is labelled, with no number and no demand.
  await expect(sheet.locator("th", { hasText: "black pepper" })).toContainText(
    "Amount unresolved · Whisk sauce",
  );
  await expect(
    sheet.locator("th", { hasText: "black pepper" }).locator("li"),
  ).toHaveText("Amount unresolved · Whisk sauce");
  await expect(sheet).toContainText("Pasta water · 300 ml");
  await expect(sheet).toContainText("Pasta water from Boil spaghetti · 300 ml");
  if (shots)
    await page.screenshot({
      path: `${shots}/print-media-carbonara.png`,
      fullPage: true,
    });
  await page.emulateMedia({ media: "screen" });
  await page.evaluate(() => dispatchEvent(new Event("afterprint")));

  const saved = await (
    await request.get(`${apiUrl}/api/recipes/${recipe.id}`, {
      headers: recipe.headers,
    })
  ).json();
  expect(saved.revision_id).toBe(recipe.revision);
  expect(writes).toEqual([]);
});

test("a changed line leaves the results made from it as written, on screen and on paper", async ({
  signedInPage: page,
  request,
}) => {
  await open(page, request, carbonara(), "Carbonara");
  await showEngineering(page);
  const section = await openChoices(page);
  const boil = page.getByRole("article", { name: "Boil spaghetti" });
  const emulsify = page.getByRole("article", { name: "Emulsify sauce" });
  await expect(boil).toContainText("Pasta water · 300 ml");
  await section.getByRole("button", { name: /^spaghetti / }).click();
  await section.getByLabel("Amount of spaghetti").selectOption("custom");
  await section
    .getByRole("textbox", { name: "Multiply spaghetti by" })
    .fill("3");
  await saveChoices(section);
  const said =
    "Plan: Not worked out, because the plan does not simply scale the whole recipe";
  const ends = [
    "Pasta water · 150 ml" + said,
    "Pasta water from Boil spaghetti · 150 ml" + said,
  ];
  for (const [layout, width] of [
    ["Table", 1280],
    ["Vertical", 390],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.getByRole("button", { name: layout, exact: true }).click();
    await expect(boil).toContainText(ends[0]);
    await expect(emulsify).toContainText(ends[1]);
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    ).toBe(true);
    if (shots) await boil.screenshot({ path: `${shots}/changed-${width}.png` });
  }
  await page.evaluate(() => dispatchEvent(new Event("beforeprint")));
  const sheet = page.locator("[data-print-sheet]");
  for (const end of ends) await expect(sheet).toContainText(end);
  await expect(sheet).not.toContainText("300 ml");
});

test("other servings print before anything is saved", async ({
  signedInPage: page,
  request,
}) => {
  await open(page, request, longPlain(), "Long plain recipe", false);
  const section = await openChoices(page);
  await deeper(section, /More$/).click();
  await section.getByLabel("Exact multiplier").fill("2");
  await section.getByRole("button", { name: "Use this multiplier" }).click();
  await expect(
    page.getByRole("region", { name: "Ingredients", exact: true }),
  ).toContainText("2 g ingredient number 1");
  await page.evaluate(() => dispatchEvent(new Event("beforeprint")));
  await expect(page.locator("[data-print-sheet]")).toContainText(
    "For 2 batches",
  );
});

test("prints by keyboard with visible focus", async ({
  signedInPage: page,
  request,
}) => {
  await open(page, request, pancakes(), "Pancakes");
  await page.evaluate(() => {
    window.print = () => Object.assign(window, { printed: true });
  });
  await format(page).focus();
  await page.keyboard.press("Tab");
  await expect(printButton(page)).toBeFocused();
  expect(
    await printButton(page).evaluate(
      (node) => getComputedStyle(node).outlineStyle,
    ),
  ).toBe("solid");
  await pressEnter(printButton(page));
  expect(
    await page.evaluate(
      () => (window as unknown as { printed: boolean }).printed,
    ),
  ).toBe(true);
  await expect(printButton(page)).toBeFocused();
});

test("kitchen view hides the controls, and its theme stays off paper", async ({
  signedInPage: page,
  request,
}) => {
  await open(page, request, pancakes(), "Pancakes");
  await fromMenu(page, "Kitchen view");
  await page.getByText("Kitchen settings").click();
  await page
    .getByRole("group", { name: "Theme" })
    .getByRole("button", { name: "Dark" })
    .click();
  await expect(printButton(page)).toBeHidden();
  await page.evaluate(() => dispatchEvent(new Event("beforeprint")));
  await page.emulateMedia({ media: "print" });
  const sheet = page.locator("[data-print-sheet]");
  await expect(sheet).toBeVisible();
  expect(
    await page.evaluate(() => [
      getComputedStyle(document.body).backgroundColor,
      getComputedStyle(document.querySelector("[data-print-sheet] h1")!).color,
    ]),
  ).toEqual(["rgb(255, 255, 255)", "rgb(0, 0, 0)"]);
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("chooses a format and prints by touch", async ({
    signedInPage: page,
    request,
  }) => {
    await open(page, request, pancakes(), "Pancakes");
    await format(page).selectOption("engineering");
    await printButton(page).tap();
    await expect(printButton(page)).toBeFocused();
    await expect(format(page)).toHaveValue("engineering");
    if (shots)
      await page.screenshot({ path: `${shots}/phone-print-controls.png` });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  });
});

const documents = [
  { name: "pancakes", title: "Pancakes", build: pancakes },
  { name: "carbonara", title: "Carbonara", build: carbonara },
  {
    name: "carbonara-pages",
    title: "Carbonara across pages",
    build: carbonaraAcrossPages,
  },
  { name: "long-plain", title: "Long plain recipe", build: longPlain },
  { name: "long-wide", title: "Long wide recipe", build: longWide },
];

for (const { name, title, build } of documents) {
  test(`${name} makes a complete PDF in each format`, async ({
    signedInPage: page,
    request,
  }) => {
    const document = build();
    await open(page, request, document, title);
    const formats =
      "engineering" in document
        ? ["traditional", "engineering"]
        : ["traditional"];
    for (const choice of formats) {
      await format(page).selectOption(choice);
      for (const paper of ["Letter", "A4"]) {
        const pdf = await page.pdf({ format: paper, preferCSSPageSize: false });
        expect(pdf.length).toBeGreaterThan(1000);
        if (shots) {
          mkdirSync(shots, { recursive: true });
          writeFileSync(
            `${shots}/${name}-${choice}-${paper}.pdf`,
            await page.pdf({ format: paper, preferCSSPageSize: true }),
          );
        }
      }
      await page.evaluate(() => dispatchEvent(new Event("beforeprint")));
      const sheet = page.locator("[data-print-sheet]");
      await expect(sheet).toContainText(
        document.steps[document.steps.length - 1].text,
      );
      await expect(sheet.locator("h1")).toHaveText(title);
      if (name === "pancakes") await expect(sheet).toContainText("250 g");
      await page.evaluate(() => dispatchEvent(new Event("afterprint")));
    }
  });
}
