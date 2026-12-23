import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { register, test } from "./fixtures";
import { recipeLoaded, settingsLoaded } from "./loaded";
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
  let_go: () => void;
  /** Ends the time the page waits for its first replies. */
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
};
const WIDTHS = [390, 768, 1280];

function install([controls, limit]: [string, number]) {
  const real = window.fetch;
  let waiting: Array<() => void> = [];
  const probe: Probe = {
    hold: "",
    fail: false,
    held: 0,
    places: {},
    clicked: [],
    read: { press: "", click: "" },
    on: "",
    expire: () => undefined,
    let_go: () => {
      probe.hold = "";
      waiting.forEach((go) => go());
      waiting = [];
    },
  };
  window.probe = probe;
  const later = window.setTimeout.bind(window);
  window.setTimeout = ((act: () => void, ms?: number) => {
    if (ms !== limit) return later(act, ms);
    probe.expire = act;
    return 0;
  }) as typeof window.setTimeout;
  window.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const reply = await real(input, init);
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
        if (probe.on === type) probe.let_go();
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

async function call(page: Page, method: string, path: string, body?: object) {
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const response = await page.request.fetch("/api" + path, {
    method,
    data: body && { operation_id: randomUUID(), ...body },
    headers: { Authorization: "Bearer " + token },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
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

/** Opens the dinner while one reply is held. */
async function openDinner(page: Page, hold: string, fail = false) {
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).click();
  const recipe = page.getByRole("button", { name: "Dinner", exact: true });
  await expect(recipe).toBeVisible();
  await page.evaluate(
    ([pattern, failing]) => {
      window.probe.places = {};
      window.probe.held = 0;
      window.probe.fail = failing as boolean;
      window.probe.hold = pattern as string;
    },
    [hold, fail],
  );
  await recipe.click();
  if (hold)
    await expect.poll(() => page.evaluate(() => window.probe.held)).toBe(1);
  await expect(page.getByRole("heading", { name: "Dinner" })).toBeVisible();
  await page.evaluate(() => (window.probe.places = {}));
}

/** Opens a meal of the dinner to read it. */
async function readMeal(page: Page) {
  const { recipes } = await call(page, "GET", "/recipes");
  const { id, revision_id } = recipes.find(
    (each: { title: string }) => each.title === "Dinner",
  );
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
  await page.getByRole("button", { name: "Meals", exact: true }).click();
  await page.getByRole("button", { name: /Friday/ }).click();
  await page.getByRole("button", { name: "Read the meal" }).click();
  await expect(
    page.getByRole("button", { name: "Traditional", exact: true }),
  ).toBeVisible();
}

const loading = (page: Page) => page.getByText("The buttons appear when");
const history = (page: Page) =>
  page.getByRole("button", { name: "History and lifecycle" });
const frames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        let left = 10;
        const next = () => (left-- ? requestAnimationFrame(next) : done());
        next();
      }),
  );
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

    for (const fail of [false, true])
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
            await expect(history(page)).toBeVisible();
            await expect(loading(page)).toHaveCount(0);
            await frames(page);
            expect(await moved(page)).toEqual([]);
            expect(
              await page.evaluate(
                () => Object.keys(window.probe.places).length,
              ),
            ).toBeGreaterThan(20);
          });
      });

    test("past the time limit a late reply neither misplaces a tap nor moves the button used", async ({
      page,
    }) => {
      await start(page, width);
      const plan = page.getByRole("button", {
        name: /^(Open|Close) cooking plan$/,
      });
      const place = async () => Math.round((await plan.boundingBox())!.y);
      for (const [reply, pattern] of Object.entries(HELD))
        for (const during of ["pointerdown", "pointerup"])
          await test.step(`${reply}, ${during}`, async () => {
            await openDinner(page, pattern);
            await expect(history(page)).toBeHidden();
            await page.evaluate(() => window.probe.expire());
            await expect(history(page)).toBeVisible();
            await plan.evaluate((node) =>
              node.scrollIntoView({ block: "center", behavior: "instant" }),
            );
            await frames(page);
            const before = await place();
            await page.evaluate((type) => {
              window.probe.clicked = [];
              window.probe.on = type;
            }, during);
            if (during === "pointerup") await plan.tap();
            else {
              await plan.hover();
              await page.mouse.down();
              await frames(page);
              await page.mouse.up();
            }
            await page.evaluate(() => (window.probe.on = ""));
            await expect(plan).toHaveText("Close cooking plan");
            await frames(page);
            expect(await page.evaluate(() => window.probe.clicked)).toEqual([
              "Open cooking plan",
            ]);
            // The reply was there, but it was drawn after the click.
            const read = await page.evaluate(() => window.probe.read);
            expect(read.click).toBe(read.press);
            expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(1);
          });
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
      await expect(history(page)).toBeVisible();
      await page
        .getByRole("button", { name: "Traditional", exact: true })
        .focus();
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
      for (const fail of [false, true])
        test(`no control moves when the kitchen settings ${fail ? "fail" : "arrive"} late on a ${kind}`, async ({
          page,
        }) => {
          await start(page, width);
          const view = await call(page, "GET", "/preferences/kitchen-view");
          await call(page, "PUT", "/preferences/kitchen-view", {
            ...view,
            text_size: 150,
          });
          if (kind === "recipe") await openDinner(page, "");
          else await readMeal(page);
          if (kind === "recipe") await recipeLoaded(page);
          await page.evaluate((failing) => {
            window.probe.hold = "/preferences/kitchen-view";
            window.probe.fail = failing;
            window.probe.held = 0;
          }, fail);
          await page.getByRole("button", { name: "Kitchen view" }).click();
          await expect
            .poll(() => page.evaluate(() => window.probe.held))
            .toBe(1);
          await expect(page.getByText("Loading your settings…")).toBeVisible();
          const shown = page.locator("main").getByRole("button");
          await expect(shown).toHaveText(["Exit kitchen view"]);
          const exit = (await shown.boundingBox())!;
          await page.evaluate(() => (window.probe.places = {}));
          await frames(page);
          await page.evaluate(() => window.probe.let_go());
          await settingsLoaded(page);
          await expect(
            page.getByRole("button", { name: "Traditional", exact: true }),
          ).toBeVisible();
          await frames(page);
          // Larger text makes the way out grow, but it stays under the finger.
          expect(
            (await moved(page)).filter(([name]) => !name.startsWith("Exit")),
          ).toEqual([]);
          const now = (await page
            .getByRole("button", { name: "Exit kitchen view" })
            .boundingBox())!;
          const middle = exit.y + exit.height / 2;
          expect(now.y).toBeLessThan(middle);
          expect(now.y + now.height).toBeGreaterThan(middle);
          expect(await shown.count()).toBeGreaterThan(4);
        });

    test("a reply that arrives between two keys leaves the focus where it is", async ({
      page,
    }) => {
      await start(page, width);
      await openDinner(page, HELD["linked recipes"]);
      await page.evaluate(() => window.probe.expire());
      await history(page).focus();
      await frames(page);
      const before = (await history(page).boundingBox())!.y;
      await page.evaluate(() => window.probe.let_go());
      await expect(
        page.getByText("Working out the linked recipes…"),
      ).toHaveCount(0);
      await frames(page);
      await expect(history(page)).toBeFocused();
      expect(
        Math.abs((await history(page).boundingBox())!.y - before),
      ).toBeLessThanOrEqual(1);
    });
  });
