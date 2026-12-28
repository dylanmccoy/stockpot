import { mkdirSync } from "node:fs";
import { expect, type Locator, type Page } from "@playwright/test";
import { curry, shaped } from "../src/platform/lanes.fixture";
import { focusShows } from "./cooking";
import {
  butter,
  call,
  chain,
  dish,
  line,
  openMeal,
  press,
  seed,
  tabTo,
  type Seeded,
} from "./dinners";
import { devMode, place, register, SCREENS, tap, test } from "./fixtures";
import { recipeLoaded, settingsLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
const options = (page: Page) => button(page, "Diagram options");
const diagram = (page: Page) => page.getByRole("tabpanel", { name: "Diagram" });
const lanes = (page: Page) =>
  page.getByRole("region", { name: "Steps from top to bottom" });
const step = (page: Page, name: string) =>
  page.getByRole("article", { name, exact: true });
async function open(
  page: Page,
  { id }: { id: string },
  act: (control: Locator) => Promise<void> = (control) => control.click(),
) {
  await page.goto("/recipes/" + id);
  await recipeLoaded(page);
  const tab = page.getByRole("tab", { name: "Diagram" });
  if ((await tab.getAttribute("aria-selected")) !== "true") await act(tab);
  await expect(diagram(page).getByRole("article").first()).toBeVisible();
}
const large = (page: Page) =>
  page.addStyleTag({ content: "html { font-size: 200%; }" });
const box = async (control: Locator) => (await control.boundingBox())!;

/** Two steps stand beside each other, the first on the left. */
const beside = (page: Page, left: string, right: string) =>
  // A page that just got another size finds its places a moment later.
  expect(async () => {
    const [a, b] = [await box(step(page, left)), await box(step(page, right))];
    expect(a.x + a.width).toBeLessThanOrEqual(b.x);
    expect(a.y).toBeLessThan(b.y + b.height);
    expect(b.y).toBeLessThan(a.y + a.height);
  }).toPass({ timeout: 5000 });
/** Steps stand one below the other, in this order and as wide as each other. */
const stacked = (page: Page, names: string[]) =>
  expect(async () => {
    const all = await Promise.all(names.map((name) => box(step(page, name))));
    all.slice(1).forEach((each, i) => {
      expect(each.y).toBeGreaterThanOrEqual(all[i].y + all[i].height);
      expect(each.x).toBeCloseTo(all[i].x, 0);
      expect(each.width).toBeCloseTo(all[i].width, 0);
    });
  }).toPass({ timeout: 5000 });

/**
 * Where a line of the diagram ends in nothing. Each end of an upright line has to touch a step,
 * words or another line. A line across has to start and end exactly at the outer edge of an
 * upright one, unless it runs to the edge of the diagram.
 */
const looseEnds = (page: Page) =>
  lanes(page)
    .locator("ol")
    .evaluate((grid) => {
      const near = (a: number, b: number) => Math.abs(a - b) <= 0.6;
      const wires = [...grid.querySelectorAll(".bg-wire, .border-wire")]
        .map((each) => each.getBoundingClientRect())
        .filter(({ width, height }) => width && height);
      const parts = [
        ...wires,
        ...[...grid.querySelectorAll("article, p")].map((each) =>
          each.getBoundingClientRect(),
        ),
      ];
      const edge = grid.getBoundingClientRect();
      const meets = (a: DOMRect, x: number, y: number) =>
        a.left - 0.6 <= x &&
        x <= a.right + 0.6 &&
        a.top - 0.6 <= y &&
        y <= a.bottom + 0.6;
      const loose: string[] = [];
      for (const wire of wires) {
        const others = parts.filter((each) => each !== wire);
        const said = [wire.left, wire.top, wire.width, wire.height].map(
          Math.round,
        );
        if (wire.height >= wire.width) {
          const middle = (wire.left + wire.right) / 2;
          for (const y of [wire.top, wire.bottom])
            if (!others.some((each) => meets(each, middle, y)))
              loose.push(`upright ${said} at ${y}`);
        } else {
          for (const side of ["left", "right"] as const) {
            const upright = wires.some(
              (each) =>
                each !== wire &&
                near(each[side], wire[side]) &&
                each.top <= wire.bottom + 0.6 &&
                each.bottom >= wire.top - 0.6,
            );
            const onward = wires.some(
              (each) =>
                each !== wire &&
                each.width > each.height &&
                near(each.top, wire.top) &&
                near(each[side === "left" ? "right" : "left"], wire[side]),
            );
            if (!upright && !onward && !near(edge[side], wire[side]))
              loose.push(`across ${said} ${side}`);
          }
        }
      }
      return { drawn: wires.length, loose };
    });
async function linesMeet(page: Page) {
  const { drawn, loose } = await looseEnds(page);
  expect(drawn).toBeGreaterThan(0);
  expect(loose).toEqual([]);
}

const one = () =>
  shaped("One branch", [
    { label: "Boil", lines: ["200 g pasta"], minutes: "10" },
    { label: "Toss", takes: [1] },
  ]);
const two = () =>
  shaped("Two branches", [
    { label: "Boil", lines: ["200 g pasta"] },
    { label: "Whisk", lines: ["2 eggs", "50 g cheese", "1 pinch pepper"] },
    { label: "Toss", takes: [1, 2] },
  ]);
const three = () =>
  shaped("Braised beef", [
    { label: "Sear", lines: ["800 g beef"], makes: "Seared beef" },
    { label: "Reduce", lines: ["300 ml wine", "1 tbsp thyme"] },
    { label: "Braise", takes: [1, 2], minutes: "10", waiting: "120" },
    { label: "Mix", lines: ["100 g butter", "1 bunch herbs"] },
    { label: "Serve", takes: [3, 4] },
  ]);
const many = (count: number) =>
  shaped(`${count} branches`, [
    ...Array.from({ length: count }, (_, i) => ({
      label: "Make " + (i + 1),
      lines: [`${i + 1} cups filling`],
      makes: "Part " + (i + 1),
    })),
    { label: "Join", takes: Array.from({ length: count }, (_, i) => i + 1) },
  ]);
/** The whole page in one picture, with the bar at the bottom of the screen below the diagram. */
const shots = async (page: Page, name: string) => {
  mkdirSync("shots/u09a/after", { recursive: true });
  const { width, height } = page.viewportSize()!;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({
    width,
    height: await page.evaluate(() => document.documentElement.scrollHeight),
  });
  await page.screenshot({ path: `shots/u09a/after/${name}.png` });
  await page.setViewportSize({ width, height });
};

test.describe("at 390 px", () => {
  test.use({ viewport: SCREENS.phone });

  test("one and two branches at 390 px", async ({ page }) => {
    await register(page, { chef: true });
    await open(page, await seed(page, one()));
    await stacked(page, ["Boil", "Toss"]);
    await linesMeet(page);
    await open(page, await seed(page, two()));
    await beside(page, "Boil", "Whisk");
    // They meet over the whole width.
    const toss = await box(step(page, "Toss"));
    expect(toss.x).toBeCloseTo((await box(step(page, "Boil"))).x, 0);
    expect(toss.width).toBeGreaterThan(
      2 * (await box(step(page, "Whisk"))).width,
    );
    await linesMeet(page);
    await expectNoSideways(page);
  });

  test("three, five and eight branches", async ({ page }) => {
    await register(page, { chef: true });
    const shapes: Array<[object, Array<[string, string]>, string[]]> = [
      [
        three(),
        [
          ["Sear", "Reduce"],
          ["Braise", "Mix"],
        ],
        ["Sear", "Reduce", "Braise", "Mix", "Serve"],
      ],
      ...[5, 8].map(
        (count) =>
          [
            many(count),
            Array.from({ length: Math.floor(count / 2) }, (_, i) => [
              `Make ${2 * i + 1}`,
              `Make ${2 * i + 2}`,
            ]),
            [
              ...Array.from({ length: count }, (_, i) => "Make " + (i + 1)),
              "Join",
            ],
          ] as [object, Array<[string, string]>, string[]],
      ),
    ];
    for (const [document, pairs, all] of shapes) {
      const { title } = document as { title: string };
      await open(page, await seed(page, document));
      for (const [left, right] of pairs) await beside(page, left, right);
      await linesMeet(page);
      await expectNoSideways(page);
      await shots(page, title.replaceAll(" ", "-"));
      // Lanes of another width.
      await page.setViewportSize({ width: 437, height: 844 });
      await beside(page, ...pairs[0]);
      await linesMeet(page);
      await page.setViewportSize(SCREENS.phone);
      await large(page);
      await stacked(page, all);
      await linesMeet(page);
      await expectNoSideways(page);
      // Large text gets two lanes again where there is room, up to the width of the table.
      await page.setViewportSize({ width: 760, height: 844 });
      await beside(page, ...pairs[0]);
      await linesMeet(page);
      await page.setViewportSize(SCREENS.phone);
    }
  });

  test("a meal of eight", async ({ page }) => {
    await register(page);
    const dishes: Seeded[] = [];
    for (let i = 1; i <= 8; i++)
      dishes.push(
        await seed(
          page,
          chain(
            "Plate " + i,
            [line("a", `${i}0 g rice`, i + "0", ["rice " + i, null])],
            ["Cook " + i],
          ),
        ),
      );
    await call(page, "POST", "/meals", {
      ...{ name: "Eight plates", multiplier: "1" },
      dishes: dishes.map((each) => dish(each)),
    });
    await openMeal(page, "Eight plates");
    await button(page, "Diagram").click();
    const cook = (i: number) => `Cook ${i} (dish ${i}: Plate ${i})`;
    await expect(step(page, cook(8))).toBeVisible();
    for (const i of [1, 3, 5, 7]) await beside(page, cook(i), cook(i + 1));
    const end = step(page, "Serving point");
    await expect(end).toContainText("Serving point");
    await expect(end).not.toContainText(/step \d|\bmin\b/);
    // Its branches end here, so none of them waits.
    await expect(lanes(page)).not.toContainText("Set aside");
    await linesMeet(page);
    await expectNoSideways(page);
    await shots(page, "a-meal-of-eight");
    await large(page);
    await stacked(page, [1, 2, 3, 4, 5, 6, 7, 8].map(cook));
    await linesMeet(page);
    await expectNoSideways(page);
  });

  test("large text stacks the lanes", async ({ page }) => {
    await register(page, { chef: true });
    await open(page, await seed(page, curry()));
    const order = [
      ...["Season", "Brown", "Cook until soft", "Stir", "Simmer"],
      ...["Combine and simmer", "Garnish"],
    ];
    await beside(page, "Season", "Cook until soft");
    await button(page, "More actions").click();
    await page.getByRole("menuitem", { name: "Kitchen view" }).click();
    await settingsLoaded(page);
    await page.getByText("Kitchen settings").click();
    await button(page, "200%").click();
    await stacked(page, order);
    await linesMeet(page);
    await expectNoSideways(page);
    // In one column the chicken is no longer above the step that takes it.
    await expect(
      step(page, "Combine and simmer").getByText(
        "Browned chicken from Brown (step 3)",
      ),
    ).toBeVisible();
    await shots(page, "curry-200");
  });

  test("names of 60 characters", async ({ page }) => {
    const long = "Slow-roasted cherry tomatoes and smoked paprika butter sauce";
    const word = "Donaudampfschiffahrtselektrizitatenhauptbetriebswerkbauunter";
    expect([long.length, word.length]).toEqual([60, 60]);
    await register(page, { chef: true });
    await open(
      page,
      await seed(
        page,
        shaped("Long names", [
          { label: long, lines: [word, long], group: long, makes: long },
          { label: word, lines: ["1 egg"], group: word, makes: word },
          { label: "Join", takes: [1, 2] },
        ]),
      ),
    );
    await beside(page, long, word);
    const cut = () =>
      lanes(page).evaluate((region) =>
        [...region.querySelectorAll("p, h4, li, span, article")]
          .filter(
            (each) =>
              !each.closest(".sr-only") &&
              each.clientWidth > 1 &&
              each.scrollWidth > each.clientWidth + 1,
          )
          .map((each) => each.textContent),
      );
    expect(await cut()).toEqual([]);
    await expectNoSideways(page);
    await large(page);
    expect(await cut()).toEqual([]);
    await expectNoSideways(page);
  });

  test("an arrangement moves a lane", async ({ page }) => {
    await register(page, { chef: true });
    const made = await seed(page, two());
    await open(page, made);
    await options(page).click();
    await button(page, "Adjust layout").click();
    await button(page, "Move branch Whisk up").click();
    await options(page).click();
    await expect(page.getByText("Layout changes are not saved")).toBeVisible();
    await beside(page, "Whisk", "Boil");
    const names = () =>
      lanes(page)
        .getByRole("article")
        .evaluateAll((all) => all.map((each) => each.ariaLabel));
    expect(await names()).toEqual(["Boil", "Whisk", "Toss"]);
    await expect(step(page, "Boil")).toContainText("1");
    await options(page).click();
    await button(page, "Save layout").click();
    await expect(page.getByText("Layout saved.")).toBeVisible();
    // After a reload it is still there, and the reading starts over.
    await button(page, "Table").click();
    await button(page, "Trace 2 eggs (ingredient 2)").click();
    await expect(page.getByText("Tracing 2 eggs")).toBeVisible();
    await open(page, made);
    await expect(options(page)).toHaveAttribute("aria-expanded", "false");
    await beside(page, "Whisk", "Boil");
    await expect(page.getByText("Tracing 2 eggs")).toHaveCount(0);
    const now = await call<Seeded>(page, "GET", "/recipes/" + made.id);
    expect(now.revision_id).toBe(made.revision_id);
  });

  test("states are told in words", async ({ page }) => {
    await register(page, { chef: true });
    const made = await seed(page, {
      ...chain(
        "Toast",
        [
          butter("100"),
          { ...line("salt", "2 g salt", "2", ["salt", null]), optional: true },
        ],
        ["Melt", "Fry"],
      ),
      servings: 4,
    });
    type Plan = {
      requirements: Array<{ id: string; food: string; selection: object }>;
    };
    const url = `/recipes/${made.id}/cooking-plan`;
    const { requirements } = await call<Plan>(page, "GET", url);
    const salt = requirements.find(({ food }) => food === "salt")!;
    await call(page, "PUT", url, {
      ...{ base_revision: made.revision_id, version: 0, scale: "1" },
      ...{ checked: [], component_choices: [] },
      selections: {
        [salt.id]: {
          ...salt.selection,
          included: false,
          inclusion_explicit: true,
        },
      },
    });
    await open(page, made);
    await expect(step(page, "Melt")).toContainText("Omitted");
    await expect(step(page, "Melt").locator("s")).toHaveText("2 g salt");
    await options(page).click();
    await button(page, "Trace 100 g butter (ingredient 1)").click();
    await expect(page.getByText("Tracing 100 g butter")).toBeVisible();
    await expect(step(page, "Melt")).toContainText("In trace");
    await open(page, await seed(page, curry()));
    await expect(lanes(page).getByText("Set aside")).toBeVisible();
    // Where branches meet is told to who cannot see the line.
    await expect(step(page, "Combine and simmer")).toContainText(
      "Browned chicken from Brown (step 3)",
    );
  });
});

test("two dishes that never meet", async ({ page }) => {
  await page.setViewportSize(SCREENS.phone);
  await register(page, { chef: true });
  await open(
    page,
    await seed(
      page,
      shaped("Two dishes", [
        { label: "Fry", lines: ["1 steak"] },
        { label: "Toss", lines: ["1 lettuce"] },
      ]),
    ),
  );
  await beside(page, "Fry", "Toss");
  expect((await looseEnds(page)).drawn).toBe(0);
  await expect(lanes(page)).not.toContainText("Set aside");
});

test("a screen reader gets the steps in order", async ({ page }) => {
  await page.setViewportSize(SCREENS.phone);
  await register(page, { chef: true });
  await open(page, await seed(page, curry()));
  const list = lanes(page).getByRole("list").first();
  await expect(list).toMatchAriaSnapshot(`
    - list:
      - listitem:
        - paragraph: Chicken
        - article "Season":
          - list:
            - listitem: 1 lb chicken
            - listitem: 1½ tsp salt
            - listitem: 1 tsp garam masala
          - group:
            - text: "1"
            - heading "Season" [level=4]
            - text: Full step
      - listitem:
        - article "Brown":
          - list:
            - listitem: 1 tbsp oil, heated first
            - listitem: Result 1 from Season (step 1)
          - group:
            - text: "3"
            - heading "Brown" [level=4]
            - text: 5 min Full step
        - paragraph: Set aside
      - listitem:
        - paragraph: Sauce
        - article "Cook until soft":
          - group:
            - heading "Cook until soft" [level=4]
      - listitem:
        - article "Stir":
          - group:
            - heading "Stir" [level=4]
      - listitem:
        - article "Simmer":
          - group:
            - heading "Simmer" [level=4]
      - listitem:
        - article "Combine and simmer":
          - list:
            - listitem: ½ cup cream
            - listitem: Browned chicken from Brown (step 3)
            - listitem: Result 6 from Simmer (step 6)
          - group:
            - text: "7"
            - heading "Combine and simmer" [level=4]
            - text: 5 min Full step
      - listitem:
        - article "Garnish":
          - group:
            - heading "Garnish" [level=4]
  `);
});

test("on a desktop the steps are read and reached in order too", async ({
  page,
}) => {
  await page.setViewportSize(SCREENS.desktop);
  await register(page, { chef: true });
  await open(page, await seed(page, curry()));
  await expect(page.getByRole("table")).toBeVisible();
  const order = [
    ...["Season", "Brown", "Cook until soft", "Stir", "Simmer"],
    ...["Combine and simmer", "Garnish"],
  ];
  await expect(
    page.getByRole("table").getByRole("heading", { level: 4 }),
  ).toHaveText(order);
  await tabTo(page, step(page, "Season").locator("summary"));
  for (const name of order.slice(1)) {
    await page.keyboard.press("Tab");
    await expect(step(page, name).locator("summary")).toBeFocused();
  }
  // Counted from the row header, each step stands in the column of its phase.
  await expect
    .poll(() =>
      page
        .getByRole("table")
        .locator("td", { has: page.getByRole("article") })
        .evaluateAll((all) =>
          all.map((each) => (each as HTMLTableCellElement).cellIndex),
        ),
    )
    .toEqual([1, 2, 1, 2, 3, 4, 5]);
  // A tall cell still covers the rows of its ingredients.
  const cell = await box(page.locator("td", { has: step(page, "Season") }));
  const row = (text: string) =>
    box(page.getByRole("rowheader", { name: text, exact: true }).first());
  const [first, last] = [
    await row("1 lb chicken"),
    await row("1 tsp garam masala"),
  ];
  expect(cell.y).toBeCloseTo(first.y, 0);
  expect(cell.y + cell.height).toBeCloseTo(last.y + last.height, 0);
});

test("the cook's own page draws it like the recipe page", async ({ page }) => {
  await register(page, { chef: true });
  const { id } = await seed(page, curry());
  const cook = await call<{ id: string }>(page, "POST", "/cook-sessions", {
    ...{ recipe_id: id, scale: "1" },
  });
  await page.goto("/cooking/" + cook.id);
  await page.getByRole("tab", { name: "Diagram" }).click();
  await expect(page.getByRole("tab", { name: "Diagram" })).toBeFocused();
  for (const viewport of [SCREENS.phone, SCREENS.desktop]) {
    await page.setViewportSize(viewport);
    await expect(page.getByRole("table")).toHaveCount(
      viewport === SCREENS.desktop ? 1 : 0,
    );
    // Lists have no bullets and headings no margin, also inside the checks.
    await expect
      .poll(() =>
        step(page, "Combine and simmer").evaluate((all) => [
          ...new Set(
            [...all.querySelectorAll("ul, h4")].map((each) => {
              const { listStyleType, marginTop } = getComputedStyle(each);
              return each.tagName === "UL" ? listStyleType : marginTop;
            }),
          ),
        ]),
      )
      .toEqual(['""', "0px"]);
    await expectNoSideways(page);
    await expectReadable(page);
    await page.screenshot({
      path: `shots/u09a/after/cook-page-${viewport.width}.png`,
      fullPage: true,
    });
  }
  await expect(
    page.getByRole("checkbox", { name: /1 lb chicken/ }),
  ).toBeVisible();
});

test("servings against the real server", async ({ page }) => {
  await page.setViewportSize(SCREENS.phone);
  await register(page, { chef: true });
  const document = chain(
    "Buttered pasta",
    [butter("100"), line("salt", "8 g salt", "8", ["salt", null])],
    ["Boil", "Toss with 30 g butter", "Emulsify"],
  );
  const [boil, toss, emulsify] = document.engineering.actions as Array<{
    inputs: object[];
    outputs: object[];
  }>;
  const [some, salt] = boil.inputs;
  boil.inputs = [salt];
  boil.outputs.push({
    ...{ id: "water", label: "Pasta water", quantity: "150", unit: "ml" },
  });
  toss.inputs.push({ ...some, quantity: "30" });
  emulsify.inputs.push(
    { source: "output", source_id: "water" },
    { ...some, quantity: undefined, remainder: true },
  );
  await open(page, await seed(page, { ...document, servings: 4 }));
  await expect(step(page, "Toss with 30 g butter")).toContainText(
    "30 g of 100 g butter",
  );
  const more = button(page, "More servings");
  for (let i = 0; i < 4; i++) await more.click();
  await expect(step(page, "Toss with 30 g butter")).toContainText(
    "60 g of 200 g butter",
  );
  await expect(step(page, "Emulsify")).toContainText("140 g of 200 g butter");
  await expect(step(page, "Emulsify")).toContainText(
    "Pasta water from Boil · 300 ml (step 1)",
  );
  await expect(step(page, "Boil")).toContainText("16 g salt");
  await step(page, "Toss with 30 g butter").locator("summary").click();
  await expect(step(page, "Toss with 30 g butter")).toContainText(
    "Toss with 60 g butter.",
  );
});

test("reading writes nothing", async ({ page }) => {
  await register(page, { chef: true });
  const made = await seed(page, { ...curry(), servings: 4 });
  await open(page, made);
  const writes: string[] = [];
  page.on("request", (request) => {
    // Working out amounts is a question, though it is sent as a POST.
    if (request.method() !== "GET" && !/preview|review$/.test(request.url()))
      writes.push(request.method() + " " + request.url());
  });
  await options(page).click();
  await button(page, "Trace 1 lb chicken (ingredient 1)").click();
  await button(page, /^Sauce \(/).click();
  await button(page, "Vertical").click();
  await step(page, "Brown").locator("summary").click();
  await button(page, "Auto").click();
  await options(page).click();
  await button(page, "Clear trace").click();
  const now = await call<Seeded>(page, "GET", "/recipes/" + made.id);
  expect(now.revision_id).toBe(made.revision_id);
  const layout = await call<{ version: number }>(
    ...([page, "GET"] as const),
    "/preferences/diagram-layout?recipe_id=" + made.id,
  );
  expect(layout.version).toBe(0);
  expect(writes).toEqual([]);
});

// What it looks like and how it is reached, closed and with everything open.

/** A line shared by two steps, a rest, a branch set aside, a long name and a loose step. */
async function inState(page: Page, state: "closed" | "options" | "steps") {
  await register(page, { chef: true });
  await open(page, await seed(page, { ...curry(), servings: 4 }));
  if (state === "options") {
    await options(page).click();
    await button(page, "Adjust layout").click();
    await button(page, "Trace 1 lb chicken (ingredient 1)").click();
    await expect(page.getByText("Tracing 1 lb chicken")).toBeVisible();
    await expect(button(page, "Save layout")).toBeVisible();
  }
  if (state === "steps") {
    for (const each of await diagram(page).locator("summary").all())
      await each.click();
    await expect(diagram(page).locator("details:not([open])")).toHaveCount(0);
  }
}

// One page for all of it at each size, because a phone gets another diagram.
for (const [device, viewport] of Object.entries(SCREENS))
  for (const state of ["closed", "options", "steps"] as const)
    test(`each look · ${state} · ${device}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({
        colorScheme: "light",
        reducedMotion: "reduce",
      });
      await inState(page, state);
      if (state === "closed")
        await test.step("the curry on a phone and a desktop", async () => {
          const table = page.getByRole("table");
          if (device === "phone") {
            await beside(page, "Season", "Cook until soft");
            await expect(table).toHaveCount(0);
          } else {
            // Across, a step stands right of the one that it needs.
            await expect(table).toBeVisible();
            const [first, then] = [step(page, "Season"), step(page, "Brown")];
            expect((await box(then)).x).toBeGreaterThan((await box(first)).x);
          }
          for (const scheme of ["light", "dark"] as const) {
            await page.emulateMedia({ colorScheme: scheme });
            await shots(page, `curry-${scheme}-${viewport.width}`);
          }
        });
      if (state === "closed" && device === "desktop")
        await test.step("the page follows the device", async () => {
          const color = () =>
            step(page, "Season")
              .locator("summary")
              .evaluate(
                (each) => getComputedStyle(each.closest("td")!).backgroundColor,
              );
          await page.emulateMedia({ colorScheme: "light" });
          const light = await color();
          await page.emulateMedia({ colorScheme: "dark" });
          await expect.poll(color).not.toBe(light);
        });
      await test.step("contrast, focus, names and target sizes", async () => {
        await expectReadable(page);
        await expectTouchable(page);
        const controls = diagram(page)
          .locator("a, button, input, summary")
          .filter({ visible: true });
        const names = new Set<string>();
        for (const control of await controls.all()) {
          await expect(control).toHaveAccessibleName(/\S/);
          if (await control.evaluate((each) => each.matches("summary"))) {
            const name = await control.evaluate((each) => each.textContent!);
            expect(names).not.toContain(name);
            names.add(name);
          }
          await control.hover({ force: true });
          expect(
            await page.evaluate(() => document.getAnimations().length),
          ).toBe(0);
        }
        await shots(page, `${state}-${viewport.width}`);
      });
      if (state === "closed") return;
      if (device === "phone")
        await test.step("no ID in chef mode", () =>
          expect(diagram(page)).not.toContainText(
            /[0-9a-f]{8}-?[0-9a-f]{4}|temp:|_|\brevision\b|\bversion\b|engineering|\ba\d\b/i,
            { useInnerText: true },
          ));
      await test.step("does not scroll sideways", async () => {
        for (const width of device === "phone" ? [390] : [1280, 768]) {
          await page.setViewportSize({ width, height: 844 });
          await expectNoSideways(page);
        }
        if (device === "phone") {
          await large(page);
          await expectNoSideways(page);
        }
      });
    });

/** “…”, a step, a trace, a group, a layout and an arrangement, with one way of pressing. */
async function journey(page: Page, act: (control: Locator) => Promise<void>) {
  await register(page, { chef: true });
  await open(page, await seed(page, curry()), act);
  await act(step(page, "Season").locator("summary"));
  await expect(page.getByText("Season as written.")).toBeVisible();
  await act(options(page));
  await act(button(page, "Trace 1 lb chicken (ingredient 1)"));
  await expect(page.getByText("Tracing 1 lb chicken")).toBeVisible();
  await act(button(page, "Clear trace"));
  await expect(page.getByText("Tracing 1 lb chicken")).toHaveCount(0);
  await act(button(page, /^Sauce \(/));
  await expect(button(page, /^Sauce \(/)).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await act(button(page, "Table"));
  await expect(page.getByRole("table")).toBeVisible();
  await act(button(page, "Adjust layout"));
  await act(button(page, "Move branch Simmer up"));
  await expect(page.getByText("Layout changes are not saved")).toBeVisible();
  await act(button(page, "Save layout"));
  await expect(page.getByText("Layout saved.")).toBeVisible();
}
test("by keyboard", async ({ page }) => {
  // Tab reaches the row of tabs at the one that is open. The arrows go on from there.
  await journey(page, async (control) => {
    if ((await control.getAttribute("role")) !== "tab")
      return press(page, control);
    await tabTo(page, page.getByRole("tab", { name: "Recipe" }));
    await page.keyboard.press("ArrowRight");
  });
  // The table scrolls by keyboard too.
  const table = page.getByRole("region", { name: "Table of the diagram" });
  await table.focus();
  expect(await focusShows(page)).toBe(true);
});
test.describe("on a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("by touch", async ({ page }) => {
    await journey(page, tap);
    await tap(place(page, "Recipes"));
  });
});

test("linked recipes keep every control in dev mode", async ({ page }) => {
  await register(page);
  await devMode(page);
  const sauce = await seed(
    page,
    chain("Sauce", [butter("30")], ["Whisk"], { makes: "30" }),
  );
  await open(
    page,
    await seed(
      page,
      chain(
        "Pasta",
        [line("p", "200 g pasta", "200", ["pasta", null])],
        ["Boil"],
        {
          uses: [{ recipe: sauce, label: "Sauce", amount: "30", step: "Boil" }],
        },
      ),
    ),
  );
  for (const name of ["Show linked recipes", "Show availability", "Table"])
    await expect(button(page, name)).toBeVisible();
  await options(page).click();
  await expect(button(page, "Show linked recipes")).toHaveCount(0);
  await expect(diagram(page).getByRole("article").first()).toBeVisible();
});
