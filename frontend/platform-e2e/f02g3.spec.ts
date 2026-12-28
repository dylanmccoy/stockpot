import { expect, type Page } from "@playwright/test";
import { call } from "./dinners";
import { register, test, openLibrary, openMeals } from "./fixtures";
import { fromMenu, recipeLoaded, settingsLoaded } from "./loaded";
import { OPENING_LIMIT_MS } from "../src/platform/steadyPage";

/**
 * F02-G3. A late reply must not move a control that a cook can already tap.
 *
 * The page holds a reply, and the time limit, until the test lets them go. It notes where each
 * control is in every frame it is on screen. So nothing here depends on how fast a reply is.
 */
type Probe = {
  hold: string;
  fail: boolean;
  held: number;
  /** Requests the server has not answered yet. */
  asking: number;
  let_go: () => void;
  /** Ends every wait for a first reply that is still running. */
  expire: () => void;
  /** Every place a control had on the page, by its name. */
  places: Record<string, number[]>;
  clicked: string[];
  /** What the recipe said as the press began and as its click came. */
  read: { press: string; click: string };
  /** The event that lets the reply go, for one that arrives during a tap. */
  on: string;
};
declare global {
  interface Window {
    probe: Probe;
  }
}

const CONTROLS = "main :is(button, select, summary, a, input)";
const HELD = {
  "saved view": "/preferences/recipe-view",
  "cooking plan": "/cooking-plan$",
  "linked recipes": "/meals/preview",
  "linked comparison": "/components/review",
  "what is missing": "/recipe-summaries/",
  "scaled steps": "/api/recipes/[^/]+\\?scale=",
};
// From 768 px up the page has the same rules for its layout, so one test looks at a wider one too.
const WIDEST = 1280;
const WIDTHS = [390, 768, WIDEST];

function install([controls, limit]: [string, number]) {
  const real = window.fetch;
  let waiting: Array<() => void> = [];
  const limits = new Map<number, () => void>();
  const probe: Probe = {
    hold: "",
    fail: false,
    held: 0,
    asking: 0,
    places: {},
    clicked: [],
    read: { press: "", click: "" },
    on: "",
    expire: () => {
      for (const act of limits.values()) act();
      limits.clear();
    },
    let_go: () => {
      probe.hold = "";
      waiting.forEach((go) => go());
      waiting = [];
    },
  };
  window.probe = probe;
  const later = window.setTimeout.bind(window);
  window.setTimeout = ((act: () => void, ms?: number) => {
    // A timer that never ends by itself, so that its number is not used twice.
    if (ms !== limit) return later(act, ms);
    const id = later(() => undefined, 2 ** 30);
    limits.set(id, act);
    return id;
  }) as typeof window.setTimeout;
  const clear = window.clearTimeout.bind(window);
  window.clearTimeout = ((id?: number) => {
    limits.delete(id!);
    clear(id);
  }) as typeof window.clearTimeout;
  window.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    probe.asking++;
    const reply = await real(input, init).finally(() => probe.asking--);
    if (probe.hold && new RegExp(probe.hold).test(url)) {
      probe.held++;
      await new Promise<void>((go) => waiting.push(go));
      if (probe.fail)
        return new Response('{"detail":"Out of order"}', { status: 500 });
    }
    return reply;
  };
  const name = (node: Element | null) =>
    (node?.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
  for (const type of ["pointerdown", "pointerup", "click"])
    addEventListener(
      type,
      (event) => {
        const control = (event.target as Element).closest(controls);
        const text = document.querySelector("article")?.textContent ?? "";
        if (type === "pointerdown") probe.read.press = text;
        if (type === "click") {
          probe.read.click = text;
          probe.clicked.push(name(control));
        }
        // After what the page does with this press. A reply never comes in the middle of it.
        if (probe.on === type) later(probe.let_go);
      },
      true,
    );
  const look = () => {
    const seen = new Map<string, number>();
    for (const node of Array.from(document.querySelectorAll(controls))) {
      if (!node.checkVisibility({ visibilityProperty: true })) continue;
      const nth = (seen.get(name(node)) ?? 0) + 1;
      seen.set(name(node), nth);
      const places = (probe.places[name(node) + " #" + nth] ??= []);
      const place = Math.round(node.getBoundingClientRect().top + scrollY);
      if (places[places.length - 1] !== place) places.push(place);
    }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}

const line = (id: string, amount: string, unit: string, food: string) => ({
  id,
  text: `${amount} ${unit} ${food}`,
  interpretation: {
    requirements: [{ choices: [{ food, amount: { value: amount, unit } }] }],
  },
});
const graph = (ingredients: string[], step: string) => ({
  complete: true,
  totals: [],
  actions: [
    {
      id: "mix",
      step_id: step,
      label: "Mix",
      inputs: ingredients.map((id) => ({
        source: "ingredient",
        source_id: id,
      })),
      outputs: [{ id: "temp:mix", label: "Mixture" }],
    },
    {
      id: "serve",
      step_id: step,
      label: "Serve",
      inputs: [{ source: "output", source_id: "temp:mix" }],
    },
  ],
});

/** A dinner with a saved plan and a linked sauce that changed, read as Engineering. */
async function dinner(page: Page) {
  const document = {
    title: "Sauce",
    ingredients: [line("temp:tomatoes", "200", "g", "tomatoes")],
    steps: [{ id: "temp:stir", text: "Stir until smooth." }],
    outputs: [
      { id: "temp:red", label: "Red", yield: { amount: "400", unit: "g" } },
    ],
    engineering: graph(["temp:tomatoes"], "temp:stir"),
  };
  const link = async (label: string, change: boolean) => {
    const sauce = await call(page, "POST", "/recipes", {
      document: { ...document, title: label },
    });
    if (change) {
      const newer = structuredClone(sauce.document);
      newer.steps[0].text = "Stir until thick.";
      await call(page, "PUT", "/recipes/" + sauce.id, {
        base_revision: sauce.revision_id,
        document: newer,
      });
    }
    return {
      id: "temp:" + label,
      label,
      recipe_id: sauce.id,
      revision_id: sauce.revision_id,
      output_id: sauce.document.outputs[0].id,
      amount: "200",
      unit: "g",
    };
  };
  const recipe = await call(page, "POST", "/recipes", {
    document: {
      title: "Dinner",
      ingredients: [
        line("temp:flour", "500", "g", "flour"),
        line("temp:eggs", "2", "unit", "eggs"),
      ],
      steps: [{ id: "temp:knead", text: "Knead the dough." }],
      engineering: graph(["temp:flour", "temp:eggs"], "temp:knead"),
      components: [await link("Sauce", true), await link("Pesto", false)],
    },
  });
  const url = `/recipes/${recipe.id}/cooking-plan`;
  const plan = await call(page, "GET", url);
  await call(page, "PUT", url, {
    base_revision: plan.revision_id,
    version: plan.version,
    scale: "2",
    selections: plan.selections,
    checked: [],
    component_choices: plan.component_choices,
  });
  const view = await call(
    page,
    "GET",
    "/preferences/recipe-view?recipe_id=" + recipe.id,
  );
  await call(page, "PATCH", "/preferences/recipe-view", {
    version: view.version,
    format: "engineering",
  });
}

/** Holds the replies of one address back from here on. */
const holdBack = (page: Page, hold: string, fail: boolean) =>
  page.evaluate(
    ([pattern, failing]) => {
      window.probe.places = {};
      window.probe.held = 0;
      window.probe.fail = failing as boolean;
      window.probe.hold = pattern as string;
    },
    [hold, fail],
  );

/** Opens the dinner while one reply is held. */
async function openDinner(
  page: Page,
  hold: string,
  fail = false,
  title = "Dinner",
) {
  await page.reload();
  await openLibrary(page);
  const recipe = page.getByRole("button", { name: title, exact: true });
  await expect(recipe).toBeVisible();
  // The page that was reloaded can still wait for the same reply.
  await expect.poll(() => page.evaluate(() => window.probe.asking)).toBe(0);
  await holdBack(page, hold, fail);
  await recipe.click();
  if (hold)
    await expect
      .poll(() => page.evaluate(() => window.probe.held), { timeout: 15_000 })
      .toBe(1);
  await expect(
    page.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();
  await page.evaluate(() => (window.probe.places = {}));
}

/** Opens a meal of the dinner to read it, while one reply is held. */
async function readMeal(page: Page, hold: string, fail: boolean) {
  const { recipes } = await call<{
    recipes: Array<{ id: string; title: string; revision_id: string }>;
  }>(page, "GET", "/recipes");
  const { id, revision_id } = recipes.find((each) => each.title === "Dinner")!;
  await call(page, "POST", "/meals", {
    name: "Friday",
    multiplier: "1",
    dishes: [
      {
        id: "temp:0",
        recipe_id: id,
        revision_id,
        included: true,
        factor: "1",
        selections: {},
        component_choices: [],
      },
    ],
  });
  await page.reload();
  await openMeals(page);
  await holdBack(page, hold, fail);
  await page.getByRole("button", { name: /Friday/ }).click();
  await page.getByRole("button", { name: "Read the meal" }).click();
  await expect(
    page.getByRole("button", { name: "Recipe", exact: true }),
  ).toBeVisible();
}

const loading = (page: Page) => page.getByText("The buttons appear when");
const menu = (page: Page) => page.getByRole("button", { name: "More actions" });
const lowest = (page: Page) => page.locator("[data-lowest]");
/**
 * Marks the last button of the recipe by now, so all that comes late above it could push it. Gives
 * its name as `clicked` tells it. A late saved view swaps the recipe for its diagram, so then it is
 * the last one above the two.
 */
const markLowest = (page: Page, above = false) =>
  page
    .locator("article")
    .getByRole("button")
    .evaluateAll((nodes, above) => {
      const node = (nodes as HTMLElement[])
        .filter((each) => !above || !each.closest("[role=tabpanel]"))
        .pop()!;
      node.dataset.lowest = "";
      return (node.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
    }, above);
/**
 * A click still lands, and is noted, but opens nothing. So the page stays to be looked at.
 * A button shrinks by a pixel while it is pressed, unless less motion is asked for.
 */
async function stay(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() =>
    document.addEventListener("click", (event) => event.stopPropagation(), {
      capture: true,
    }),
  );
}
const clicked = (page: Page) =>
  expect.poll(() => page.evaluate(() => window.probe.clicked));
const frames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        let left = 10;
        const next = () => (left-- ? requestAnimationFrame(next) : done());
        next();
      }),
  );
/** Until every reply that nothing holds is drawn, so that only the held one can move the page. */
const settled = (page: Page) =>
  expect
    .poll(
      async () => {
        const asking = () => page.evaluate(() => window.probe.asking);
        const left = await asking();
        if (left) return left;
        await frames(page);
        return asking();
      },
      { timeout: 15_000 },
    )
    .toBe(0);
/** Every control that was ever in more than one place. */
const moved = (page: Page) =>
  page.evaluate(() =>
    Object.entries(window.probe.places).filter(([, all]) => all.length > 1),
  );

async function start(page: Page, width: number) {
  await page.setViewportSize({ width, height: 844 });
  await page.addInitScript(install, [CONTROLS, OPENING_LIMIT_MS] as [
    string,
    number,
  ]);
  await register(page);
  await dinner(page);
}

for (const width of WIDTHS)
  test.describe(`at ${width} px`, () => {
    test.use({ hasTouch: true });

    for (const fail of width === WIDEST ? [false] : [false, true])
      test(`no control moves when a ${fail ? "failure" : "reply"} is late`, async ({
        page,
      }) => {
        await start(page, width);
        for (const [reply, pattern] of Object.entries(HELD))
          await test.step(reply, async () => {
            await openDinner(page, pattern, fail);
            // The recipe reads at once, and says why its buttons are not there yet.
            await expect(loading(page)).toBeVisible();
            await expect(page.getByText("500 g flour").first()).toBeVisible();
            await expect(
              page.getByText("Knead the dough.").first(),
            ).toBeVisible();
            await expect(
              page.locator("article").getByRole("button"),
            ).toHaveCount(0);
            await frames(page);
            await page.evaluate(() => window.probe.let_go());
            await expect(menu(page)).toBeVisible();
            await expect(loading(page)).toHaveCount(0);
            await frames(page);
            expect(await moved(page)).toEqual([]);
            expect(
              await page.evaluate(
                () => Object.keys(window.probe.places).length,
              ),
            ).toBeGreaterThan(10);
          });
      });

    if (width === WIDEST) return;

    test("past the time limit a late reply neither misplaces a tap nor moves the button used", async ({
      page,
    }) => {
      test.slow(); // It opens the page twelve times, which takes over 20 s on a busy machine.
      await start(page, width);
      const last = lowest(page);
      const place = async () => Math.round((await last.boundingBox())!.y);
      for (const [reply, pattern] of Object.entries(HELD))
        for (const during of ["pointerdown", "pointerup"])
          await test.step(`${reply}, ${during}`, async () => {
            await openDinner(page, pattern);
            await expect(menu(page)).toBeHidden();
            await page.evaluate(() => window.probe.expire());
            await expect(menu(page)).toBeVisible();
            await settled(page);
            const named = await markLowest(page, reply === "saved view");
            await last.evaluate((node) =>
              node.scrollIntoView({ block: "center", behavior: "instant" }),
            );
            await frames(page);
            await stay(page);
            const before = await place();
            await page.evaluate((type) => {
              window.probe.clicked = [];
              window.probe.on = type;
            }, during);
            if (during === "pointerup") await last.tap();
            else {
              await last.hover();
              await page.mouse.down();
              await frames(page);
              await page.mouse.up();
            }
            await page.evaluate(() => (window.probe.on = ""));
            await clicked(page).toEqual([named]);
            await frames(page);
            // The reply was there, but it was drawn after the click.
            const read = await page.evaluate(() => window.probe.read);
            expect(read.click).toBe(read.press);
            expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(1);
          });
    });

    test("a cook that shows up late moves no control", async ({ page }) => {
      await start(page, width);
      const { recipes } = await call<{
        recipes: Array<{ id: string; title: string }>;
      }>(page, "GET", "/recipes");
      const { id } = recipes.find(({ title }) => title === "Dinner")!;
      await call(page, "POST", "/cook-sessions", {
        operation_id: "cook " + id,
        recipe_id: id,
        scale: "1",
      });
      const panel = page.getByRole("region", { name: "Now cooking" });
      const last = lowest(page);
      const place = async () => Math.round((await last.boundingBox())!.y);
      // Runs after `install`, so the first list of cooks is held too.
      await page.addInitScript(() => (window.probe.hold = "/cook-sessions$"));

      // In time: the controls come together with the panel.
      await page.goto("/recipes/" + id);
      await expect(loading(page)).toBeVisible();
      await expect(page.locator("article").getByRole("button")).toHaveCount(0);
      await page.evaluate(() => {
        window.probe.places = {};
        window.probe.let_go();
      });
      await expect(panel).toBeVisible();
      await expect(menu(page)).toBeVisible();
      await settled(page);
      expect(await moved(page)).toEqual([]);

      // Later: a press that has begun still lands on what it was meant for.
      await page.reload();
      await expect(loading(page)).toBeVisible();
      await settled(page);
      await page.evaluate(() => window.probe.expire());
      await expect(menu(page)).toBeVisible();
      await expect(panel).toHaveCount(0);
      // The saved plan says 2 batches and the cook 1, so the page gets shorter.
      await expect(page.getByText("2 batches", { exact: true })).toBeVisible();
      await settled(page);
      const named = await markLowest(page);
      await last.evaluate((node) =>
        node.scrollIntoView({ block: "center", behavior: "instant" }),
      );
      await frames(page);
      await stay(page);
      const before = await place();
      await last.hover();
      await page.mouse.down();
      await page.evaluate(() => {
        window.probe.clicked = [];
        window.probe.let_go();
      });
      await frames(page);
      expect(await place()).toBe(before);
      await page.mouse.up();
      await clicked(page).toEqual([named]);
      await expect(panel).toHaveCount(1);
      // The bar of the cook makes the page longer, and its amounts, which come after it, shorter.
      await settled(page);
      await frames(page);
      expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(1);
    });

    test("Tab skips the buttons that are not there yet, then follows the page", async ({
      page,
    }) => {
      await start(page, width);
      const focused = () =>
        page.evaluate(() => {
          const all = Array.from(document.querySelectorAll("article *"));
          return all.indexOf(document.activeElement!);
        });
      await openDinner(page, HELD["linked recipes"]);
      for (let i = 0; i < 25; i++) {
        await page.keyboard.press("Tab");
        expect(await focused()).toBe(-1);
      }
      await page.evaluate(() => window.probe.let_go());
      await expect(menu(page)).toBeVisible();
      // The panel of the other tab is hidden at once, and leaves the page a little later.
      await expect(page.locator("[role=tabpanel]")).toHaveCount(1);
      await page.getByRole("tab", { name: "Diagram" }).focus();
      const order = [await focused()];
      while (order[order.length - 1] !== -1 && order.length < 200) {
        await page.keyboard.press("Tab");
        order.push(await focused());
      }
      order.pop();
      expect(order.length).toBeGreaterThan(20);
      expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    test("a button near the top stays put when a line above it goes", async ({
      page,
    }) => {
      await start(page, width);
      await openDinner(page, HELD["cooking plan"]);
      await page.evaluate(() => window.probe.expire());
      const links = page.getByRole("button", { name: "Show linked recipes" });
      await links.focus();
      // As little scrolled as shows the button, so there is no room to scroll back.
      await links.evaluate((node) => {
        scrollTo(0, 0);
        node.scrollIntoView({ block: "nearest", behavior: "instant" });
      });
      await frames(page);
      const before = (await links.boundingBox())!.y;
      await page.evaluate(() => window.probe.let_go());
      await recipeLoaded(page);
      await frames(page);
      expect(
        Math.abs((await links.boundingBox())!.y - before),
      ).toBeLessThanOrEqual(1);
    });

    for (const kind of ["recipe", "meal"])
      for (const end of ["reply", "failure", "time limit"])
        test(`kitchen view on a ${kind} is offered once its settings are in (${end})`, async ({
          page,
        }) => {
          await start(page, width);
          const view = await call<object>(
            page,
            "GET",
            "/preferences/kitchen-view",
          );
          await call(page, "PUT", "/preferences/kitchen-view", {
            ...view,
            text_size: 150,
          });
          const hold = "/preferences/kitchen-view";
          const recipe = kind === "recipe";
          const kitchen = page.getByRole(recipe ? "menuitem" : "button", {
            name: "Kitchen view",
          });
          if (recipe) {
            await openDinner(page, hold, end === "failure");
            await recipeLoaded(page);
            await menu(page).click();
          } else await readMeal(page, hold, end === "failure");
          await expect
            .poll(() => page.evaluate(() => window.probe.held))
            .toBe(1);
          if (recipe) await expect(kitchen).toBeDisabled();
          else {
            await expect(kitchen).toBeHidden();
            await expect(page.getByText("Loading kitchen view…")).toBeVisible();
          }
          await page.evaluate(
            (limit) => (limit ? window.probe.expire() : window.probe.let_go()),
            end === "time limit",
          );
          await kitchen.click();
          await expect(page.getByText("Loading your settings…")).toHaveCount(
            end === "time limit" ? 1 : 0,
          );
          if (end === "failure")
            await expect(
              page.getByRole("button", { name: "Reload settings" }),
            ).toBeVisible();
          // Every word and control is there from the start, and stays where it is.
          // The recipe opens at the plan's size, and the meal at its own.
          await expect(
            page.getByText(/(500|1000) g flour/).first(),
          ).toBeVisible();
          if (end === "time limit") return;
          await page.evaluate(() => (window.probe.places = {}));
          await frames(page);
          await settingsLoaded(page);
          await frames(page);
          expect(await moved(page)).toEqual([]);
          await expect
            .poll(() => page.locator("main").getByRole("button").count())
            .toBeGreaterThan(4);
        });

    test("kitchen view leaves no room behind", async ({ page }) => {
      await start(page, width);
      await openDinner(page, "");
      await recipeLoaded(page);
      const top = () =>
        page
          .getByRole("heading", { name: "Dinner", exact: true })
          .evaluate((node) =>
            Math.round(node.getBoundingClientRect().top + scrollY),
          );
      const before = await top();
      for (let visit = 0; visit < 3; visit++) {
        await fromMenu(page, "Kitchen view");
        await settingsLoaded(page);
        await frames(page);
        await page.getByRole("button", { name: "Exit kitchen view" }).click();
        await frames(page);
        expect(await top()).toBe(before);
      }
    });

    test("the words being read stay put where no button is in view", async ({
      page,
    }) => {
      await start(page, width);
      const recipe = await call(page, "POST", "/recipes", {
        document: {
          title: "Dinner of many steps",
          ingredients: [line("temp:flour", "500", "g", "flour")],
          steps: Array.from({ length: 60 }, (_, n) => ({
            id: "temp:" + n,
            text: `Step number ${n + 1}. Knead the dough and let it rest.`,
          })),
        },
      });
      const plan = await call<{ revision_id: string; version: number }>(
        page,
        "GET",
        `/recipes/${recipe.id}/cooking-plan`,
      );
      await call(page, "PUT", `/recipes/${recipe.id}/cooking-plan`, {
        ...{ base_revision: plan.revision_id, version: plan.version },
        scale: "2",
        selections: {},
        checked: [],
        component_choices: [],
      });
      for (const late of [false, true])
        await test.step(late ? "past the limit" : "in time", async () => {
          await openDinner(
            page,
            HELD["cooking plan"],
            false,
            "Dinner of many steps",
          );
          if (late) await page.evaluate(() => window.probe.expire());
          const step = page.getByText("Step number 30.");
          await step.evaluate((node) =>
            node.scrollIntoView({ block: "center", behavior: "instant" }),
          );
          await frames(page);
          const before = (await step.boundingBox())!.y;
          await page.evaluate(() => window.probe.let_go());
          await recipeLoaded(page);
          await frames(page);
          expect(
            Math.abs((await step.boundingBox())!.y - before),
          ).toBeLessThanOrEqual(1);
        });
    });

    test("a reply that arrives between two keys leaves the focus where it is", async ({
      page,
    }) => {
      await start(page, width);
      await openDinner(page, HELD["linked recipes"]);
      await page.evaluate(() => window.probe.expire());
      await settled(page);
      await markLowest(page);
      const last = lowest(page);
      await last.focus();
      await frames(page);
      const before = (await last.boundingBox())!.y;
      await page.evaluate(() => window.probe.let_go());
      await expect(
        page.getByText("Working out the linked recipes…"),
      ).toHaveCount(0);
      await frames(page);
      await expect(last).toBeFocused();
      expect(
        Math.abs((await last.boundingBox())!.y - before),
      ).toBeLessThanOrEqual(1);
    });
  });

test("nine missing foods come after the page in chef mode", async ({
  page,
}) => {
  const foods = "butter flour salt milk rice honey sugar eggs cream"
    .split(" ")
    .map((food) => ({
      ...line("temp:" + food, "100", "g", food),
    }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(install, [CONTROLS, OPENING_LIMIT_MS] as [
    string,
    number,
  ]);
  await register(page, { chef: true });
  await call(page, "POST", "/recipes", {
    document: { title: "Dinner", servings: 4, ingredients: foods, steps: [] },
  });
  const used = page.getByRole("button", { name: "100 g butter" });
  const strip = page.getByText(/^(Missing|Not sure)/).first();
  for (const during of ["pointerdown", "pointerup"])
    await test.step(during, async () => {
      await openDinner(page, HELD["what is missing"]);
      await page.evaluate(() => window.probe.expire());
      await expect(page.getByText("Looking at what you have…")).toBeVisible();
      await settled(page);
      await used.scrollIntoViewIfNeeded();
      const before = (await used.boundingBox())!.y;
      // A press makes the line smaller, and its middle stays.
      const middle = async () => {
        const { y, height } = (await used.boundingBox())!;
        return y + height / 2;
      };
      const pressed = await middle();
      // The reply comes while the finger is on the line, and the click still finds it.
      await page.evaluate((type) => (window.probe.on = type), during);
      await used.hover();
      await page.mouse.down();
      await frames(page);
      expect(await middle()).toBeCloseTo(pressed, 1);
      await page.mouse.up();
      const sheet = page.getByRole("dialog", { name: "100 g butter" });
      await expect(sheet).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);
      await expect(strip).toBeVisible();
      await frames(page);
      await expect(used).toBeFocused();
      expect(
        Math.abs((await used.boundingBox())!.y - before),
      ).toBeLessThanOrEqual(1);
    });
});

test("the menu stays at the bottom of a page that gets shorter", async ({
  page,
}) => {
  await start(page, 390);
  const title = "Sifted flour";
  await call(page, "POST", "/recipes", {
    document: { title, ingredients: [{ text: "1 cup sifted flour" }] },
  });
  const link = page
    .getByRole("navigation", { name: "Pages" })
    .getByRole("link", { name: "Recipes" });
  const place = async () => Math.round((await link.boundingBox())!.y);
  const tall = () =>
    page
      .locator("main")
      .evaluate((node) => node.getBoundingClientRect().height);
  for (const how of ["a late font", "a late reply"])
    await test.step(how, async () => {
      // Without its cooking plan the page is longer than the screen.
      await openDinner(page, HELD["cooking plan"], false, title);
      await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
      await frames(page);
      const [before, was] = [await place(), await tall()];
      if (how === "a late font")
        // It changes the size of words and no element, as this does.
        await page.addStyleTag({ content: "main h1 { display: none }" });
      else {
        await page.evaluate(() => window.probe.let_go());
        await recipeLoaded(page);
      }
      await frames(page);
      expect(await tall()).toBeLessThan(was - 20);
      expect(await place()).toBe(before);
    });
});
