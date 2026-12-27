import { mkdirSync, writeFileSync } from "node:fs";
import { expect, type Locator, type Page } from "@playwright/test";
import {
  action,
  button,
  butter,
  call,
  chain,
  dish,
  lasagna,
  line,
  openMeal,
  press,
  row,
  seed,
  steakDinner,
  type Seeded,
  refuseWakeLock,
} from "./dinners";
import { onEachDevice, test, settings } from "./fixtures";
import { settingsLoaded } from "./loaded";
import { listed, said } from "./shopping";

const shots = process.env.E06B_SHOTS;
const DINNER = "Steak dinner (3 dishes)";
const DISHES = ["dish 1: Steak", "dish 2: Mash", "dish 3: Sauce"];

const view = (page: Page) => page.getByRole("region", { name: "Meal to read" });
const amounts = (page: Page) =>
  page.getByRole("list", { name: "Planned amounts" });
const written = (page: Page, owner: string) =>
  action(page, "Written recipe: " + owner);
const sheet = (page: Page) => page.locator("[data-print-sheet]");
const printFormat = (page: Page) => page.getByLabel("Print format");
const noOverflow = async (page: Page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
const shot = async (page: Page, name: string) => {
  if (shots)
    await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
};
/** Shows the page as the printer sees it, then puts the screen back. */
async function onPaper(page: Page, look: (paper: Locator) => Promise<void>) {
  await page.evaluate(() => dispatchEvent(new Event("beforeprint")));
  await page.emulateMedia({ media: "print" });
  await expect(sheet(page)).toBeVisible();
  await look(sheet(page));
  await page.emulateMedia({ media: null });
  await page.evaluate(() => dispatchEvent(new Event("afterprint")));
  await expect(sheet(page)).toHaveCount(0);
}
const save = (page: Page, name: string, ...dishes: object[]) =>
  call<{ id: string }>(page, "POST", "/meals", {
    name,
    multiplier: "1",
    dishes,
  });
const pressed = (page: Page, name: string, on = true) =>
  expect(button(page, name)).toHaveAttribute("aria-pressed", String(on));
const closed = (page: Page, name: string) =>
  expect(button(page, name)).toHaveAttribute("aria-expanded", "false");

test("every dish is named in each format at 390, 768 and 1280 px", async ({
  signedInPage: page,
}) => {
  await steakDinner(page);
  await openMeal(page, DINNER);
  await button(page, "Kitchen view").click();
  for (const width of [390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await button(page, "Recipe").click();
    for (const name of DISHES)
      await expect(
        written(page, name).getByRole("heading", { name }),
      ).toBeVisible();
    await noOverflow(page);
    await shot(page, `traditional-${width}`);
    await button(page, "Diagram").click();
    for (const layout of ["Table", "Vertical"]) {
      await button(page, layout).click();
      await expect(
        action(page, "Sear the steak (dish 1: Steak)"),
      ).toBeVisible();
      await expect(
        action(page, "Whisk the sauce (dish 3: Sauce)"),
      ).toBeVisible();
      await expect(written(page, "dish 2: Mash")).toBeVisible();
      for (const [i, factor] of ["4", "6", "1"].entries())
        await expect(amounts(page)).toContainText(`${DISHES[i]} · ${factor}×`);
      await noOverflow(page);
      await shot(page, `${layout.toLowerCase()}-${width}`);
    }
  }
});

test("four steaks and six portions of mash survive each layout and a mash edit", async ({
  signedInPage: page,
}) => {
  const steak = await seed(
    page,
    chain(
      "Steak",
      [line("steak", "200 g steak, 1 per person", "200", ["steak", null])],
      ["Sear the steak"],
    ),
  );
  const mash = await seed(
    page,
    chain(
      "Mash",
      [line("potato", "225 g potatoes per portion", "225", ["potatoes", null])],
      ["Mash the potatoes"],
    ),
  );
  await save(page, "Four", dish(steak, "4"), dish(mash, "6"));
  await openMeal(page, "Four (2 dishes)");
  const check = async (potatoes: string, factor: string) => {
    await button(page, "Recipe").click();
    await expect(written(page, "dish 1: Steak")).toContainText(
      "Plan: 800 g steak",
    );
    await expect(written(page, "dish 2: Mash")).toContainText(
      `Plan: ${potatoes} potatoes`,
    );
    await button(page, "Diagram").click();
    for (const layout of ["Table", "Vertical", "Auto"]) {
      await button(page, layout).click();
      await expect(amounts(page)).toContainText("dish 1: Steak · 4×");
      await expect(amounts(page)).toContainText(`dish 2: Mash · ${factor}×`);
      await expect(view(page)).toContainText("800 g");
      await expect(view(page)).toContainText(potatoes);
    }
  };
  await check("1350 g", "6");
  await page.getByLabel("Factor for dish 2: Mash").fill("8");
  await expect(amounts(page)).toContainText("dish 2: Mash · 8×");
  await check("1800 g", "8");
});

const SHEETS = "Fresh pasta for dish 1: Lasagna";
async function lasagnaDinner(page: Page) {
  const { whole } = await lasagna(page);
  await save(page, "Lasagna night", dish(whole, "2"));
  await openMeal(page, "Lasagna night (1 dish)");
  await button(page, "Diagram").click();
  await expect(action(page, `Knead the dough (${SHEETS})`)).toBeVisible();
}

/** Everything about the reading that a switch must not change. */
async function setReading(page: Page) {
  await button(page, "Vertical").click();
  await button(page, "Ragù (1)").click();
  await page
    .getByRole("button", { name: /^Trace 5 g basil/ })
    .first()
    .click();
  await button(page, "Show availability").click();
}
async function expectReading(page: Page) {
  await pressed(page, "Diagram");
  await pressed(page, "Vertical");
  await closed(page, "Ragù (1)");
  await expect(page.getByText(/^Tracing 5 g basil/)).toBeVisible();
  await pressed(page, "Show availability");
}

test("formats and kitchen view keep the reading state", async ({
  signedInPage: page,
}) => {
  await lasagnaDinner(page);
  await setReading(page);
  await button(page, "Recipe").click();
  await expect(page.getByText(/^Tracing/)).toHaveCount(0);
  await expect(written(page, "Ragù for dish 1: Lasagna")).toBeVisible();
  await button(page, "Diagram").click();
  await expectReading(page);
  await button(page, "Kitchen view").click();
  await expectReading(page);
  for (const name of [
    "Save meal",
    "Start cooking",
    "Add to shopping list",
    "Show totals",
    "Read the meal",
    "All meals",
    "Print",
  ])
    await expect(button(page, name)).toBeHidden();
  await expect(settings(page)).toBeHidden();
  await expect(page.getByLabel("Meal name")).toBeHidden();
  await button(page, "Exit kitchen view").click();
  await expectReading(page);
});

/** What the dinner tells to do. The greens are left out of it. */
const STEAK_STEPS = [
  "Sear the steak.",
  "Baste it.",
  "Boil the potatoes.",
  "Mash in the butter.",
  "Whisk the sauce.",
];

const largeText = async ({ signedInPage: page }: { signedInPage: Page }) => {
  await steakDinner(page);
  await openMeal(page, DINNER);
  const act = (target: Locator) => press(page, target);
  await act(button(page, "Kitchen view"));
  await act(page.locator("summary", { hasText: "Kitchen settings" }));
  await act(button(page, "200%"));
  await expect
    .poll(() => page.evaluate(() => document.documentElement.style.fontSize))
    .toBe("200%");
  await noOverflow(page);
  await shot(page, `200-traditional-${page.viewportSize()!.width}`);
  await act(button(page, "Diagram"));
  for (const layout of ["Table", "Vertical"]) {
    await act(button(page, layout));
    const step = page.locator("summary:visible", { hasText: "Full step" });
    await act(step.first());
    const text = view(page).locator("details[open] p").first();
    await text.scrollIntoViewIfNeeded();
    await expect(text).toBeInViewport();
    // Every instruction of the dinner can be opened and read.
    for (const each of (await step.all()).slice(1)) await act(each);
    await expect(
      view(page).locator("details[open] summary", { hasText: "Full step" }),
    ).toHaveCount(await step.count());
    for (const words of STEAK_STEPS) {
      const each = view(page).getByText(words).filter({ visible: true });
      await each.first().scrollIntoViewIfNeeded();
      await expect(each.first()).toBeInViewport();
    }
    await act(page.getByRole("button", { name: /^Trace 10 g butter/ }).first());
    await expect(page.getByText(/^Tracing 10 g butter/)).toBeVisible();
    await expect(view(page).getByText("40 g butter").first()).toBeVisible();
    await noOverflow(page);
    await shot(
      page,
      `200-${layout.toLowerCase()}-${page.viewportSize()!.width}`,
    );
    await page.keyboard.press("Escape");
  }
};

test("monochrome kitchen view and paper carry meaning in words", async ({
  signedInPage: page,
}) => {
  const { whole } = await lasagna(page);
  const steak = await seed(page, {
    title: "Steak",
    ingredients: [
      butter("10"),
      {
        id: "temp:parsley",
        text: "5 g parsley",
        interpretation: {
          requirements: [
            {
              optional: true,
              choices: [{ food: "parsley", amount: { value: "5", unit: "g" } }],
            },
          ],
        },
      },
    ],
    steps: [{ text: "Melt the butter." }, { text: "Scatter the parsley." }],
  });
  const [, parsley] = steak.document.ingredients as Array<{
    interpretation: {
      requirements: Array<{ id: string; choices: Array<{ id: string }> }>;
    };
  }>;
  const [need] = parsley.interpretation.requirements;
  await save(page, "Mixed", dish(whole, "2"), {
    ...dish(steak, "4"),
    selections: {
      [need.id]: {
        choice_id: need.choices[0].id,
        included: false,
        inclusion_explicit: true,
        explicit: true,
      },
    },
  });
  await openMeal(page, "Mixed (2 dishes)");
  await page.getByLabel("Factor for dish 2: Steak").fill("5");
  await expect(amounts(page)).toContainText("dish 2: Steak · 5×");
  await button(page, "Kitchen view").click();
  await page.getByText("Kitchen settings").click();
  await button(page, "Monochrome").click();
  const unsaved = "Not saved to the household · unsaved changes.";
  await expect(page.getByText(unsaved)).toBeVisible();
  const cheese = written(page, "Grated cheese for dish 1: Lasagna");
  await expect(cheese).toContainText("60 g to Béchamel for dish 1: Lasagna");
  await expect(written(page, "Béchamel for dish 1: Lasagna")).toContainText(
    "60 g from Grated cheese for dish 1: Lasagna",
  );
  const left = [
    "Plan: “10 g butter”, in total for this recipe: 50 g butter",
    "Plan: Omitted",
    "Plan: Omit parsley, “5 g parsley”",
    "Steps are as the author wrote them.",
  ];
  for (const words of left)
    await expect(written(page, "dish 2: Steak")).toContainText(words);
  await shot(page, "mono-traditional");
  await button(page, "Diagram").click();
  await expect(
    page.getByRole("button", { name: /^\[Grated cheese\] to Whisk/ }).first(),
  ).toBeVisible();
  await shot(page, "mono-engineering");
  await onPaper(page, async (paper) => {
    await expect(paper).toContainText(unsaved);
    await expect(paper).toContainText("[Grated cheese] to Whisk in the cheese");
    for (const words of left) await expect(paper).toContainText(words);
    await shot(page, "mono-paper");
  });
});

test("a refused wake lock leaves the whole dinner readable", async ({
  signedInPage: page,
}) => {
  await steakDinner(page);
  await refuseWakeLock(page);
  await openMeal(page, DINNER);
  await button(page, "Kitchen view").click();
  await button(page, "Keep screen awake").click();
  await expect(page.getByText(/could not be kept awake/)).toBeVisible();
  for (const text of [
    "Sear the steak.",
    "Baste it.",
    "Boil the potatoes.",
    "Mash in the butter.",
    "Whisk the sauce.",
  ])
    await expect(view(page).getByText(text)).toBeVisible();
  await button(page, "Diagram").click();
  for (const name of [
    "Sear the steak (dish 1: Steak)",
    "Baste it (dish 1: Steak)",
    "Whisk the sauce (dish 3: Sauce)",
    "Written recipe: dish 2: Mash",
  ])
    await expect(action(page, name)).toBeVisible();
});

test("the 30 g butter shortage matches the shopping list", async ({
  signedInPage: page,
}) => {
  await steakDinner(page);
  await openMeal(page, DINNER);
  const asked: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (/\/(stock|groceries|preview)/.test(path)) asked.push(path);
  });
  await button(page, "Kitchen view").click();
  await button(page, "Show availability").click();
  const availability = page.getByRole("region", {
    name: "Availability",
    exact: true,
  });
  await expect(availability).toContainText("Butter · Short 30 g");
  await button(page, "Diagram").click();
  await expect(row(page, "30 g butter", "dish 3: Sauce")).toContainText(
    "Short · 30 g not covered",
  );
  await button(page, "Exit kitchen view").click();
  expect(asked).toEqual([]);

  await button(page, "Add to shopping list").click();
  await expect(
    said(page, /^Added 2 things .*Not sure about 225 g potatoes/),
  ).toBeVisible();
  expect(
    (await listed(page)).items.map(({ amount, unit }) => amount + " " + unit),
  ).toEqual(["1350 g", "30 g"]);
});

test("reading, kitchen view and print write nothing", async ({
  signedInPage: page,
}) => {
  const { steak, mash, sauce, meal } = await steakDinner(page);
  const state = async () => ({
    stock: await call(page, "GET", "/stock"),
    meal: await call(page, "GET", "/meals/" + meal.id),
    recipes: await call(page, "GET", "/recipes"),
    revisions: await Promise.all(
      [steak, mash, sauce].map((r) => call(page, "GET", "/recipes/" + r.id)),
    ),
    cooked: await call(page, "GET", `/recipes/${steak.id}/cook-records`),
    // The reply also tells the time, which moves on.
    sessions: (
      await call<{ cook_sessions: object[] }>(page, "GET", "/cook-sessions")
    ).cook_sessions,
    list: await listed(page),
    format: await call(page, "GET", "/preferences/recipe-view"),
    learned: await call(page, "GET", "/learning"),
  });
  const before = await state();
  const writes: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      request.method() !== "GET" &&
      !/^\/api\/meals\/(review|preview)$/.test(path)
    )
      writes.push(request.method() + " " + path);
  });
  await openMeal(page, DINNER);
  await page.getByLabel("Meal multiplier").fill("2");
  await expect(amounts(page)).toContainText("dish 1: Steak · 8×");
  await button(page, "Print").click();
  await button(page, "Kitchen view").click();
  await button(page, "Diagram").click();
  await button(page, "Vertical").click();
  await button(page, "Show availability").click();
  await page
    .locator("summary:visible", { hasText: "Full step" })
    .first()
    .click();
  await page
    .getByRole("button", { name: /^Trace/ })
    .first()
    .click();
  await button(page, "Recipe").click();
  await button(page, "Exit kitchen view").click();
  await printFormat(page).selectOption("engineering");
  await button(page, "Print").click();
  expect(writes).toEqual([]);
  expect(await state()).toEqual(before);
});

/** Saves the PDF of each paper size when the shots folder is set, for a person to look at. */
async function pdfs(page: Page, name: string) {
  for (const paper of ["Letter", "A4"]) {
    const pdf = await page.pdf({ format: paper, preferCSSPageSize: false });
    expect(pdf.length).toBeGreaterThan(1000);
    if (!shots) continue;
    mkdirSync(shots, { recursive: true });
    writeFileSync(
      `${shots}/${name}-${paper}.pdf`,
      await page.pdf({ format: paper, preferCSSPageSize: true }),
    );
  }
}

test("lasagna makes a complete PDF in each format", async ({
  signedInPage: page,
}) => {
  await lasagnaDinner(page);
  await button(page, "Fresh pasta (1)").click();
  await closed(page, "Fresh pasta (1)");
  for (const kind of ["traditional", "engineering"]) {
    await printFormat(page).selectOption(kind);
    await pdfs(page, "lasagna-" + kind);
    await onPaper(page, async (paper) => {
      await expect(paper).toContainText("200 g flour");
      for (const step of [
        "Knead the dough.",
        "Roll the sheets.",
        "Bake the lasagna.",
      ])
        await expect(paper.getByText(step, { exact: true })).toHaveCount(1);
      await expect(paper.getByText("Grate the cheese.")).toHaveCount(1);
      await expect(
        paper.getByRole("heading", {
          name: "Grated cheese for dish 1: Lasagna",
        }),
      ).toHaveCount(1);
    });
  }
  // Collapsed on screen still.
  await closed(page, "Fresh pasta (1)");
});

const sentence =
  "Stir gently over a low heat, scraping the base of the pan, until the mixture thickens and smells sweet. ";
/** A dish of 30 rows and nine steps, which a linked stock feeds, then a long one in prose. */
async function longDinner(page: Page) {
  const spices = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      line("i" + i, `${i + 1} g spice ${i + 1}`, String(i + 1), [
        "spice " + (i + 1),
        null,
      ]),
    );
  const long = (recipe: ReturnType<typeof chain>) => ({
    ...recipe,
    steps: recipe.steps.map((step) => ({
      ...step,
      text: step.text + " " + sentence.repeat(4),
    })),
  });
  const stock = await seed(
    page,
    long(chain("Stock", spices(12), ["Toast", "Simmer"], { makes: "500" })),
  );
  const labels = Array.from({ length: 9 }, (_, i) => "Stage " + (i + 1));
  const stew = await seed(
    page,
    long(
      chain("Stew", spices(30), labels, {
        uses: [
          { recipe: stock, label: "Stock", amount: "500", step: "Stage 9" },
        ],
      }),
    ),
  );
  const bread: Seeded = await seed(page, {
    title: "Bread",
    ingredients: spices(30),
    steps: [
      ...Array.from({ length: 25 }, (_, i) => ({
        text: `Step ${i + 1}. ` + sentence.repeat(3),
      })),
      { text: "FINAL INSTRUCTION: serve." },
    ],
  });
  await save(page, "Long dinner", dish(stew, "2"), dish(bread, "3"));
  await openMeal(page, "Long dinner (2 dishes)");
  await expect(amounts(page)).toContainText("dish 2: Bread · 3×");
}

test("a long dinner makes a complete PDF in each format", async ({
  signedInPage: page,
}) => {
  await longDinner(page);
  for (const kind of ["traditional", "engineering"]) {
    await printFormat(page).selectOption(kind);
    await pdfs(page, "long-" + kind);
    await onPaper(page, async (paper) => {
      await expect(paper).toContainText("FINAL INSTRUCTION: serve.");
      // Every heading and table title sits in a header, which repeats on each page it spans.
      for (const heading of await paper.locator("h2").all())
        await expect(heading.locator("xpath=ancestor::thead")).toHaveCount(1);
      expect(
        await paper
          .locator("thead")
          .evaluateAll((heads) =>
            heads.map((head) => getComputedStyle(head).display),
          ),
      ).not.toContain("none");
      if (kind === "engineering")
        for (const table of await paper.locator(".engineering-table").all())
          await expect(table.locator("thead")).toContainText("dish 1: Stew");
      else {
        await expect(paper).toContainText(
          "1000 g to dish 1: Stew, as its Stock · for Stage 9",
        );
        await expect(paper).toContainText(
          "Stock: 1000 g from Stock for dish 1: Stew · for Stage 9",
        );
      }
    });
  }
});

test("cancelling print leaves the screen as it was", async ({
  signedInPage: page,
}) => {
  await lasagnaDinner(page);
  await page.getByLabel("Factor for dish 1: Lasagna").fill("3");
  await expect(amounts(page)).toContainText("Lasagna · 3×");
  await setReading(page);
  await printFormat(page).selectOption("traditional");
  await page.evaluate(() => scrollTo(0, 300));
  const before = await view(page).innerHTML();
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    for (const name of ["beforeprint", "afterprint"])
      addEventListener(name, () => seen.push(name));
  });
  // Headless Chromium has no dialog: it fires both print events and returns, as Cancel does.
  await button(page, "Print").click();
  expect(
    await page.evaluate(() => (window as unknown as { seen: string[] }).seen),
  ).toEqual(["beforeprint", "afterprint"]);
  await expect(button(page, "Print")).toBeFocused();
  await expect(sheet(page)).toHaveCount(0);
  await expectReading(page);
  expect(await view(page).innerHTML()).toBe(before);
  await expect(page.getByLabel("Factor for dish 1: Lasagna")).toHaveValue("3");
});

test("controls, trace and the kitchen theme stay off paper", async ({
  signedInPage: page,
}) => {
  await lasagnaDinner(page);
  await setReading(page);
  await button(page, "Kitchen view").click();
  await page.getByText("Kitchen settings").click();
  await button(page, "Dark").click();
  await shot(page, "dark-vertical");
  await onPaper(page, async (paper) => {
    await expect(page.locator("#root")).toBeHidden();
    await expect(
      paper.locator("button, input, select, a, summary"),
    ).toHaveCount(0);
    await expect(paper.locator(".in-trace, [data-traced]")).toHaveCount(0);
    expect(
      await page.evaluate(() => [
        getComputedStyle(document.body).backgroundColor,
        ...["h1", "h2", ".engineering-table"].map(
          (part) =>
            getComputedStyle(
              document.querySelector("[data-print-sheet] " + part)!,
            ).color,
        ),
      ]),
    ).toEqual([
      "rgb(255, 255, 255)",
      "rgb(0, 0, 0)",
      "rgb(0, 0, 0)",
      "rgb(0, 0, 0)",
    ]);
  });
});

/** The whole journey through one way of pressing a control. */
async function journey(page: Page, act: (target: Locator) => Promise<void>) {
  await page.evaluate(() => {
    window.print = () => Object.assign(window, { printed: true });
  });
  await act(button(page, "Diagram"));
  await expect(action(page, "Sear the steak (dish 1: Steak)")).toBeVisible();
  await act(button(page, "Vertical"));
  await act(button(page, "Kitchen view"));
  await expect(button(page, "Exit kitchen view")).toBeFocused();
  await settingsLoaded(page);
  await act(button(page, "Recipe"));
  await expect(written(page, DISHES[0])).toBeVisible();
  await act(button(page, "Exit kitchen view"));
  await expect(button(page, "Kitchen view")).toBeFocused();
  await act(button(page, "Print"));
  expect(
    await page.evaluate(
      () => (window as unknown as { printed: boolean }).printed,
    ),
  ).toBe(true);
  await noOverflow(page);
}

const byKeyboard = async ({ signedInPage: page }: { signedInPage: Page }) => {
  await steakDinner(page);
  const act = (target: Locator) => press(page, target);
  await openMeal(page, DINNER, act);
  await journey(page, act);
};

onEachDevice(() => {
  test("formats, kitchen view and print by keyboard", byKeyboard);
  test("amounts are reached by keyboard at 200% text", largeText);

  test("formats, kitchen view and print by touch", async ({
    signedInPage: page,
  }) => {
    await steakDinner(page);
    const tap = (target: Locator) => target.tap();
    await openMeal(page, DINNER, tap);
    await journey(page, tap);
    await shot(page, `page-${page.viewportSize()!.width}`);
  });
});

test("reload opens the saved meal in the default format", async ({
  signedInPage: page,
}) => {
  await steakDinner(page);
  const { version } = await call<{ version: number }>(
    page,
    "GET",
    "/preferences/recipe-view",
  );
  await call(page, "PATCH", "/preferences/recipe-view", {
    version,
    format: "engineering",
  });
  await openMeal(page, DINNER);
  await pressed(page, "Diagram");
  await button(page, "Vertical").click();
  await button(page, "Kitchen view").click();
  await openMeal(page, DINNER);
  await expect(button(page, "Exit kitchen view")).toHaveCount(0);
  await pressed(page, "Diagram");
  await pressed(page, "Auto");
  await expect(page.getByLabel("Meal multiplier")).toBeVisible();
});
