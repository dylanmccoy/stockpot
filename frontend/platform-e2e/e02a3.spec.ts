import { randomUUID } from "node:crypto";
import {
  expect,
  type APIRequestContext,
  type Page,
  type PlaywrightTestArgs,
} from "@playwright/test";
import {
  onEachDevice,
  openLibrary,
  place,
  devMode,
  settings,
  tap,
  test,
} from "./fixtures";
import { pressEnter } from "./keyboard";
import {
  deeper,
  fromMenu,
  openChoices,
  recipeLoaded,
  saveChoices,
  settingsLoaded,
} from "./loaded";

const shots = process.env.E02A3_SHOTS;
const STIR =
  "Stir the oats and water together over a low heat until thick, then serve [A].";
const phone = { viewport: { width: 390, height: 844 }, hasTouch: true };

/** Headless Chromium refuses every wake lock, so the tests answer requests themselves. */
async function controlledWakeLock(page: Page) {
  await page.addInitScript(() => {
    const wake = { requests: 0, held: 0 };
    Object.assign(window, { wake });
    Object.defineProperty(navigator, "wakeLock", {
      configurable: true,
      value: {
        async request() {
          wake.requests++;
          wake.held++;
          const lock = Object.assign(new EventTarget(), {
            released: false,
            async release() {
              if (lock.released) return;
              lock.released = true;
              wake.held--;
              lock.dispatchEvent(new Event("release"));
            },
          });
          return lock;
        },
      },
    });
  });
}
const wake = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { wake: { requests: number; held: number } }).wake,
  );
const visibility = (page: Page, state: "visible" | "hidden") =>
  page.evaluate((next) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => next,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);

/** Every text on screen with less than 4.5:1 contrast, by the element that holds it. */
const faint = (page: Page) =>
  page.evaluate(async () => {
    // A color that still fades to its new value would be measured halfway.
    await Promise.all(
      document.getAnimations().map((each) => each.finished.catch(() => {})),
    );
    const context = document.createElement("canvas").getContext("2d")!;
    /** Red, green, blue and alpha, whatever notation the style uses. */
    const rgba = (color: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data];
    };
    const light = (color: number[]) => {
      const [r, g, b] = color.map((part) => {
        const share = part / 255;
        return share <= 0.04045
          ? share / 12.92
          : ((share + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const behind = (node: Element | null): number[] => {
      for (; node; node = node.parentElement) {
        const color = rgba(getComputedStyle(node).backgroundColor);
        if (color[3] === 255) return color;
      }
      return [255, 255, 255, 255];
    };
    return [...document.body.querySelectorAll<HTMLElement>("*")]
      .filter(
        (node) =>
          node.checkVisibility() &&
          !node.matches(":disabled, option") &&
          (node.matches("input, select") ||
            [...node.childNodes].some(
              (child) =>
                child.nodeType === Node.TEXT_NODE && child.textContent!.trim(),
            )),
      )
      .flatMap((node) => {
        const [a, b] = [
          light(rgba(getComputedStyle(node).color)),
          light(behind(node)),
        ].sort((x, y) => y - x);
        const contrast = (a + 0.05) / (b + 0.05);
        return contrast < 4.5
          ? [
              `${node.tagName} ${node.innerText.slice(0, 40)} ${contrast.toFixed(2)}`,
            ]
          : [];
      });
  });

const plain = {
  title: "Plain porridge",
  ingredients: [{ text: "80 g oats" }],
  steps: [{ text: STIR }],
};
const graphed = {
  title: "Graph porridge",
  ingredients: [
    {
      id: "temp:oats",
      text: "80 g oats",
      interpretation: {
        requirements: [
          { choices: [{ food: "oats", amount: { value: "80", unit: "g" } }] },
        ],
      },
    },
  ],
  steps: [
    { id: "temp:soak", text: "Soak the oats. Keep the soaking water [A]." },
    { id: "temp:stir", text: STIR },
  ],
  engineering: {
    complete: true,
    totals: [{ ingredient_id: "temp:oats", quantity: "80", unit: "g" }],
    actions: [
      {
        id: "soak",
        step_id: "temp:soak",
        label: "Soak",
        prerequisites: [],
        inputs: [
          { source: "ingredient", source_id: "temp:oats", quantity: "80" },
        ],
        outputs: [{ id: "soaked", label: "Soaked oats", reference: "A" }],
      },
      {
        id: "stir",
        step_id: "temp:stir",
        label: "Stir",
        prerequisites: ["soak"],
        inputs: [{ source: "output", source_id: "soaked", reference: "A" }],
        outputs: [],
      },
    ],
  },
};

async function setUp(page: Page, request: APIRequestContext, document: object) {
  const name = "e02a3_" + randomUUID();
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill(name);
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page.getByRole("button", { name: "New recipe" })).toBeVisible();
  await devMode(page);
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  const recipe = await create(request, headers, document);
  return { headers, recipe, title: (document as { title: string }).title };
}
async function create(
  request: APIRequestContext,
  headers: Record<string, string>,
  document: object,
) {
  const created = await request.post("/api/recipes", {
    headers,
    data: { operation_id: crypto.randomUUID(), document },
  });
  expect(created.status(), await created.text()).toBe(201);
  return created.json();
}
async function openRecipe(page: Page, title: string) {
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: title }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await recipeLoaded(page);
}
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
/** What stands around the recipe, also of a tool that is open below it. */
const hiddenControls = ["More actions", "Add to Shopping", "Print", "Close"];
const diagram = (page: Page) => page.getByRole("tab", { name: "Diagram" });
const noOverflow = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );
const fontSize = (page: Page) =>
  page.evaluate(() => document.documentElement.style.fontSize);
/** Engineering layouts keep each step's full text under its own action. */
async function fullStep(page: Page, text: string) {
  const step = page.locator("details:visible", { hasText: text }).first();
  if (!(await step.evaluate((el) => (el as HTMLDetailsElement).open)))
    await step.locator("summary").click();
  return step.locator("p");
}
const shot = async (page: Page, name: string) => {
  if (shots)
    await page.screenshot({
      path: shots + "/" + name + ".png",
      fullPage: true,
    });
};

const SOAK = "Soak the oats. Keep the soaking water [A].";
/** A complete graph, a plain recipe and a graph still being linked. */
const kinds = [
  ["plain", plain],
  ["graph", graphed],
  [
    "draft",
    {
      ...graphed,
      title: "Draft porridge",
      engineering: { ...graphed.engineering, complete: false },
    },
  ],
] as const;

for (const [name, document] of kinds) {
  test(`kitchen view hides page controls in every recipe format: ${name}`, async ({
    page,
    request,
  }) => {
    const { title } = await setUp(page, request, document);
    await openRecipe(page, title);
    await fromMenu(page, "Print");
    for (const control of hiddenControls)
      await expect(page.getByRole("button", { name: control })).toBeVisible();
    await fromMenu(page, "Kitchen view");
    await expect(button(page, "Exit kitchen view")).toBeFocused();
    const hidden = async (repairs = 0) => {
      for (const control of hiddenControls)
        await expect(page.getByRole("button", { name: control })).toBeHidden();
      await expect(page.getByRole("link", { name: "Stockpot" })).toBeHidden();
      await expect(place(page, "Recipes")).toBeHidden();
      await expect(settings(page)).toBeHidden();
      const repair = page.getByRole("link", {
        name: /^Repair the links/,
        includeHidden: true,
      });
      await expect(repair).toHaveCount(repairs);
      await expect(repair).toBeHidden();
      // Tabbing through the whole page never lands on a hidden control.
      for (let i = 0; i < 25; i++) {
        await page.keyboard.press("Tab");
        const label = await page.evaluate(
          () => window.document.activeElement?.textContent ?? "",
        );
        expect(
          hiddenControls.concat("Repair the links in the editor"),
        ).not.toContain(label.trim());
      }
    };
    await hidden();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByText("80 g oats").first()).toBeVisible();
    if (name === "plain") await expect(page.getByText(STIR)).toBeVisible();
    else
      for (const text of [SOAK, STIR])
        await expect(page.getByText(text).first()).toBeVisible();
    if (name === "graph") {
      await diagram(page).click();
      await hidden();
      for (const layout of ["Table", "Vertical"]) {
        await button(page, layout).click();
        await expect(page.getByText("80 g oats").first()).toBeVisible();
        for (const text of [SOAK, STIR])
          await expect(await fullStep(page, text)).toBeVisible();
      }
    }
    if (name === "draft") {
      await diagram(page).click();
      await hidden(1);
    }
    await button(page, "Exit kitchen view").click();
    await expect(button(page, "More actions")).toBeFocused();
    await expect(settings(page)).toBeVisible();
  });
}

for (const [size, viewport] of [
  ["phone", phone.viewport],
  ["desktop", { width: 1280, height: 800 }],
] as const) {
  test(`a plain recipe shows its planned amounts in kitchen view: ${size}`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize(viewport);
    const document = {
      ...plain,
      ingredients: [
        graphed.ingredients[0],
        { text: "A little honey to serve", unresolved: true },
      ],
    };
    const { headers, title } = await setUp(page, request, document);
    const { recipes } = await (
      await request.get("/api/recipes", { headers })
    ).json();
    const url = "/api/recipes/" + recipes[0].id;
    const recipe = await (await request.get(url, { headers })).json();
    const saved = await request.put(url + "/cooking-plan", {
      headers,
      data: {
        operation_id: "double",
        base_revision: recipe.revision_id,
        version: 0,
        scale: "2",
        selections: {},
        checked: [],
        component_choices: [],
      },
    });
    expect(saved.ok(), await saved.text()).toBe(true);
    await openRecipe(page, title);
    await fromMenu(page, "Kitchen view");
    const listed = page.getByRole("region", { name: "Ingredients" });
    await expect(listed).toContainText("160 g oats");
    // It writes no amount, so nothing in it could have been scaled.
    await expect(
      listed.getByText("A little honey to serve", { exact: true }),
    ).toBeVisible();
    expect(await noOverflow(page)).toBe(true);
    await shot(page, "plain-plan-" + size);

    const edited = await request.put(url, {
      headers,
      data: {
        operation_id: "edit",
        base_revision: recipe.revision_id,
        document: { ...recipe.document, steps: [{ text: SOAK }] },
      },
    });
    expect(edited.ok(), await edited.text()).toBe(true);
    await openRecipe(page, title);
    await fromMenu(page, "Kitchen view");
    await expect(
      page.getByText(/recipe changed after you saved your cooking plan/),
    ).toBeVisible();
    await expect(page.getByText(/^Plan:/)).toHaveCount(0);
    await shot(page, "plain-earlier-plan-" + size);
  });
}

for (const [size, viewport] of [
  ["phone", phone.viewport],
  ["desktop", { width: 1280, height: 800 }],
] as const) {
  test(`links, yields and actions show their planned amounts in kitchen view: ${size}`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize(viewport);
    const { headers, recipe: sauce } = await setUp(page, request, {
      title: "Berry sauce",
      ingredients: [{ text: "300 g berries" }],
      steps: [{ text: "Simmer until thick." }],
      outputs: [{ label: "Sauce", yield: { amount: "400", unit: "g" } }],
    });
    const link = {
      label: "sauce",
      recipe_id: sauce.id,
      revision_id: sauce.revision_id,
      output_id: sauce.document.outputs[0].id,
      amount: "100",
      unit: "g",
    };
    const links = page.getByRole("region", {
      name: "Outputs and linked recipes",
    });
    const actions = page.getByRole("region", { name: "Engineering actions" });
    const outputs = [{ label: "Bowl", yield: { amount: "500", unit: "g" } }];
    for (const [kind, document] of [
      [
        "plain",
        {
          ...plain,
          ingredients: [{ text: "80 g mystery oats" }],
          outputs,
          components: [link],
        },
      ],
      [
        "graph",
        { ...graphed, outputs, components: [{ ...link, action_id: "stir" }] },
      ],
    ] as const) {
      await create(request, headers, document);
      await openRecipe(page, document.title);
      await expect(links.getByText("100 g of sauce")).toBeVisible();
      await expect(links.getByText(/^Plan:/)).toHaveCount(0);

      // Other servings show at once, before anything is saved.
      const section = await openChoices(page);
      await deeper(section, /More$/).click();
      await section.getByLabel("Exact multiplier").fill("3");
      await button(page, "Use this multiplier").click();
      await expect(links.getByText("300 g of sauce")).toBeVisible();
      // Nobody knows the plain recipe's oats, so they do not scale and nor does its yield.
      const makes = (amount: string) =>
        "Makes Bowl — " + (kind === "graph" ? amount : "500 g (not scaled)");
      await expect(links.getByText(makes("1500 g"))).toBeVisible();
      await section.getByLabel("Exact multiplier").fill("2");
      await button(page, "Use this multiplier").click();
      await saveChoices(section);
      await expect(links.getByText("200 g of sauce")).toBeVisible();

      await openRecipe(page, document.title);
      await fromMenu(page, "Kitchen view");
      await expect(links.getByText("200 g of sauce")).toBeVisible();
      await expect(links.getByText(makes("1000 g"))).toBeVisible();
      if (kind === "graph") {
        await diagram(page).click();
        await expect(actions).toContainText("80 g oats 80Plan: 160 g");
        await expect(actions).toContainText(STIR);
      }
      expect(await noOverflow(page)).toBe(true);
      await shot(page, `linked-plan-${kind}-${size}`);
      await button(page, "Exit kitchen view").click();
    }
  });
}

test("errors stay visible in kitchen view", async ({ page, request }) => {
  const { title } = await setUp(page, request, graphed);
  await openRecipe(page, title);
  await fromMenu(page, "Kitchen view");
  await page.route("**/measurements", (route) =>
    route.fulfill({
      status: 409,
      json: {
        detail: { code: "recipe_changed", message: "This recipe changed." },
      },
    }),
  );
  await diagram(page).click();
  await page.getByRole("button", { name: /Convert quantity for/ }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.route(/\/api\/recipes\/[^/]+$/, (route) => route.abort("failed"));
  await button(page, "Refresh recipe").click();
  await expect(page.getByRole("alert")).toHaveCount(2);
  for (const alert of await page.getByRole("alert").all())
    await expect(alert).toBeVisible();
  await expect(page.getByText(/Connection interrupted/)).toBeVisible();
});

test("fullscreen returns to the same recipe and is forgotten on reload", async ({
  page,
  request,
}) => {
  const { title } = await setUp(page, request, graphed);
  await openRecipe(page, title);
  await fromMenu(page, "Kitchen view");
  await button(page, "Fullscreen").click();
  await expect(button(page, "Exit fullscreen")).toBeInViewport();
  expect(await page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(button(page, "Fullscreen")).toBeVisible();
  expect(await page.evaluate(() => !!document.fullscreenElement)).toBe(false);
  await expect(button(page, "Exit kitchen view")).toBeVisible();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await button(page, "Fullscreen").click();
  await button(page, "Exit kitchen view").click();
  await expect
    .poll(() => page.evaluate(() => !!document.fullscreenElement))
    .toBe(false);
  await fromMenu(page, "Kitchen view");
  await button(page, "Fullscreen").click();
  await openRecipe(page, title);
  expect(await page.evaluate(() => !!document.fullscreenElement)).toBe(false);
  await expect(button(page, "More actions")).toBeVisible();
  await expect(settings(page)).toBeVisible();
});

onEachDevice(() => {
  test("settings follow the reader after reload and large text keeps instructions reachable", async ({
    page,
    request,
  }) => {
    await controlledWakeLock(page);
    const { title } = await setUp(page, request, graphed);
    await openRecipe(page, title);
    await fromMenu(page, "Kitchen view", tap);
    await settingsLoaded(page);
    await page.getByText("Kitchen settings").tap();
    await button(page, "Compact").tap();
    await button(page, "200%").tap();
    await expect(page.getByText("Settings saved.")).toBeVisible();
    await openRecipe(page, title);
    expect(await fontSize(page)).toBe("");
    await fromMenu(page, "Kitchen view", tap);
    await expect.poll(() => fontSize(page)).toBe("200%");
    await page.getByText("Kitchen settings").tap();
    await expect(button(page, "Compact")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(button(page, "200%")).toHaveAttribute("aria-pressed", "true");
    await shot(page, `200-traditional-${page.viewportSize()!.width}`);
    for (const text of [SOAK, STIR])
      await expect(page.getByText(text).first()).toBeVisible();
    expect(await noOverflow(page)).toBe(true);
    await button(page, "Keep screen awake").tap();
    await expect(page.getByText("The screen is staying awake.")).toBeVisible();
    await diagram(page).tap();
    for (const layout of ["Vertical", "Table"]) {
      await button(page, layout).tap();
      for (const text of [SOAK, STIR]) {
        const step = await fullStep(page, text);
        await step.scrollIntoViewIfNeeded();
        await expect(step).toBeInViewport();
      }
      expect(await noOverflow(page)).toBe(true);
      await shot(
        page,
        `200-${layout.toLowerCase()}-${page.viewportSize()!.width}`,
      );
    }
    await button(page, "Exit kitchen view").tap();
    expect(await fontSize(page)).toBe("");
  });

  test("themes and monochrome keep focus and references readable", async ({
    page,
    request,
  }) => {
    const { title, headers, recipe } = await setUp(page, request, graphed);
    await openRecipe(page, title);
    const paper = () =>
      page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const own = await paper();
    await diagram(page).tap();
    await button(page, "Vertical").tap();
    await fromMenu(page, "Kitchen view", tap);
    await settingsLoaded(page);
    await page.getByText("Kitchen settings").tap();
    for (const [theme, background] of [
      ["Light", "rgb(255, 255, 255)"],
      ["Dark", "rgb(27, 18, 12)"],
    ]) {
      await button(page, theme).tap();
      await expect(page.locator("body")).toHaveCSS(
        "background-color",
        background,
      );
      await button(page, "Comfortable").focus();
      await page.keyboard.press("Tab");
      const focus = await button(page, "Compact").evaluate(
        (el) => getComputedStyle(el).outlineStyle,
      );
      expect(focus).toBe("solid");
      expect(await faint(page)).toEqual([]);
      await shot(
        page,
        `theme-${theme.toLowerCase()}-${page.viewportSize()!.width}`,
      );
    }
    await button(page, "Monochrome").tap();
    await expect(button(page, "Monochrome")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(
      await page.evaluate(() => getComputedStyle(document.body).filter),
    ).toBe("grayscale(1)");
    await expect(
      page.getByRole("button", { name: /\[A\]/ }).first(),
    ).toBeVisible();
    await page.getByRole("button", { name: /\[A\]/ }).first().tap();
    await shot(page, `monochrome-trace-${page.viewportSize()!.width}`);
    await button(page, "Exit kitchen view").tap();
    expect(
      await page.evaluate(() => getComputedStyle(document.body).filter),
    ).toBe("none");
    expect(await paper()).toBe(own);
    // Looking at it another way is no change of the recipe.
    const after = await request.get("/api/recipes/" + recipe.id, { headers });
    expect((await after.json()).revision_id).toBe(recipe.revision_id);
  });
});

test("the screen stays awake on request, and temporary controls send no write", async ({
  page,
  request,
}) => {
  await controlledWakeLock(page);
  const { title } = await setUp(page, request, graphed);
  await openRecipe(page, title);
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.method() !== "GET") writes.push(r.method() + " " + r.url());
  });
  await fromMenu(page, "Kitchen view");
  await button(page, "Keep screen awake").click();
  await expect(page.getByText("The screen is staying awake.")).toBeVisible();
  expect(await wake(page)).toEqual({ requests: 1, held: 1 });
  await diagram(page).click();
  await button(page, "Vertical").click();
  await button(page, "Fullscreen").click();
  await button(page, "Exit fullscreen").click();
  expect(await wake(page)).toEqual({ requests: 1, held: 1 });
  await visibility(page, "hidden");
  await visibility(page, "visible");
  await expect(page.getByText("The screen is staying awake.")).toBeVisible();
  await button(page, "Exit kitchen view").click();
  expect((await wake(page)).held).toBe(0);
  expect(writes).toEqual([]);
  await openRecipe(page, title);
  await fromMenu(page, "Kitchen view");
  await expect(button(page, "Keep screen awake")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  expect(await wake(page)).toEqual({ requests: 0, held: 0 });
});

test("display changes keep unsaved plan edits and start no cook", async ({
  page,
  request,
}) => {
  const { title, headers } = await setUp(page, request, graphed);
  await openRecipe(page, title);
  const stock = await (
    await request.get("/api/stock/history/food:butter", { headers })
  ).text();
  const section = await openChoices(page);
  await deeper(section, /More$/).click();
  await deeper(section, "Checklist").click();
  const check = section.getByRole("checkbox", { name: STIR });
  await check.check();
  await section.getByRole("textbox", { name: "Exact multiplier" }).fill("2");
  await button(page, "Use this multiplier").click();
  await fromMenu(page, "Kitchen view");
  await expect(check).toBeHidden();
  await diagram(page).click();
  await button(page, "Vertical").click();
  await page.getByText("Kitchen settings").click();
  await button(page, "150%").click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
  await button(page, "Exit kitchen view").click();
  await expect(check).toBeChecked();
  await expect(
    section.getByRole("textbox", { name: "Exact multiplier" }),
  ).toHaveValue("2");
  await expect(button(page, "Vertical")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const { recipes } = await (
    await request.get("/api/recipes", { headers })
  ).json();
  expect(recipes).toHaveLength(1);
  expect(recipes[0].number).toBe(1);
  expect(
    await (
      await request.get(`/api/recipes/${recipes[0].id}/cook-records`, {
        headers,
      })
    ).json(),
  ).toEqual({ cook_records: [] });
  expect(
    await (
      await request.get("/api/stock/history/food:butter", { headers })
    ).text(),
  ).toBe(stock);
});

test("an expired session leaves kitchen view and releases the lock", async ({
  page,
  request,
}) => {
  await controlledWakeLock(page);
  const { title, headers } = await setUp(page, request, plain);
  await openRecipe(page, title);
  await fromMenu(page, "Kitchen view");
  await button(page, "Keep screen awake").click();
  await expect(page.getByText("The screen is staying awake.")).toBeVisible();
  await page.getByText("Kitchen settings").click();
  // Settings still loading would meet the expired session first, and Dark would never enable.
  await expect(button(page, "Dark")).toBeEnabled();
  // The session ends as the press is sent. Before it, a poll could bring the sign-in page first.
  let expired = false;
  await page.route("**/api/preferences/kitchen-view", async (route) => {
    expired = (await request.post("/api/logout", { headers })).ok();
    await route.continue();
  });
  await button(page, "Dark").click();
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(expired).toBe(true);
  expect((await wake(page)).held).toBe(0);
  expect(
    await page.evaluate(() => ({ ...document.documentElement.dataset })),
    // The sign-in page follows the device. Nothing of the kitchen is left.
  ).toEqual({ theme: "device" });
});

const grouped = {
  ...graphed,
  title: "Grouped porridge",
  ingredient_groups: [{ id: "temp:dry", title: "Dry" }],
  ingredients: [{ ...graphed.ingredients[0], group: "temp:dry" }],
};

const byKeyboard = async ({ page, request }: PlaywrightTestArgs) => {
  await controlledWakeLock(page);
  const { title, headers } = await setUp(page, request, grouped);
  await openRecipe(page, title);
  const press = async (name: string) => {
    // A disabled control takes no focus, so wait until it can be used.
    await expect(button(page, name)).toBeEnabled();
    await button(page, name).focus();
    await page.keyboard.press("Enter");
  };
  await diagram(page).focus();
  await page.keyboard.press("Enter");
  await press("Vertical");
  await button(page, "Dry (1)").click();
  await page.getByRole("button", { name: /\[A\]/ }).first().click();
  const tracing = page.getByText(/^Tracing \[A\]/);
  const collapsed = page.getByRole("button", { name: "Dry (1)" });
  await fromMenu(page, "Kitchen view", pressEnter);
  await expect(tracing).toBeVisible();
  await expect(collapsed).toHaveAttribute("aria-expanded", "false");
  await press("Keep screen awake");
  await expect(page.getByText("The screen is staying awake.")).toBeVisible();
  await page.locator("summary", { hasText: "Kitchen settings" }).focus();
  await page.keyboard.press("Enter");
  for (const name of ["Compact", "125%", "Dark", "Monochrome"]) {
    await press(name);
    await expect(button(page, name)).toHaveAttribute("aria-pressed", "true");
    expect(
      await button(page, name).evaluate(
        (el) => getComputedStyle(el).outlineStyle,
      ),
    ).toBe("solid");
  }
  // An iPhone has no fullscreen for a page, and then there is no button.
  if (await page.evaluate(() => !!document.documentElement.requestFullscreen)) {
    await press("Fullscreen");
    await expect(button(page, "Exit fullscreen")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(button(page, "Fullscreen")).toBeVisible();
  } else await expect(button(page, "Fullscreen")).toHaveCount(0);
  await expect(tracing).toBeVisible();

  // Open quantity details close first, then the trace, and the view stays.
  await press("Dry (1)");
  const convert = page.getByRole("button", { name: /Convert quantity for/ });
  await convert.click();
  await expect(page.getByLabel("Quick display units")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("Quick display units")).toHaveCount(0);
  await expect(tracing).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tracing).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(button(page, "Exit kitchen view")).toBeVisible();

  const { recipes } = await (
    await request.get("/api/recipes", { headers })
  ).json();
  const id = recipes[0].id;
  const head = await (
    await request.get("/api/recipes/" + id, { headers })
  ).json();
  const changed = await request.put("/api/recipes/" + id, {
    headers,
    data: {
      operation_id: "newer",
      base_revision: head.revision_id,
      document: { ...head.document, title: "Newer porridge" },
    },
  });
  expect(changed.ok(), await changed.text()).toBeTruthy();
  await convert.click();
  await page.getByLabel("Quick display units").selectOption("metric");
  await press("Refresh recipe");
  await expect(
    page.getByRole("heading", { name: "Newer porridge" }),
  ).toBeVisible();
  await expect(button(page, "Exit kitchen view")).toBeVisible();
  await expect(page.getByText("The screen is staying awake.")).toBeVisible();
  expect(await wake(page)).toEqual({ requests: 1, held: 1 });
  await press("Exit kitchen view");
  expect((await wake(page)).held).toBe(0);
};
onEachDevice(() =>
  test(
    "reading state, Escape order and the lock survive kitchen view and a new revision, by keyboard",
    byKeyboard,
  ),
);

test("leaving kitchen view keeps format, layout, trace and collapsed groups", async ({
  page,
  request,
}) => {
  const { title } = await setUp(page, request, grouped);
  await openRecipe(page, title);
  await diagram(page).click();
  await button(page, "Vertical").click();
  await button(page, "Dry (1)").click();
  await page.getByRole("button", { name: /\[A\]/ }).first().click();
  for (const toggle of ["Kitchen view", "Exit kitchen view"]) {
    if (toggle === "Kitchen view") await fromMenu(page, toggle);
    else await button(page, toggle).click();
    await expect(diagram(page)).toHaveAttribute("aria-selected", "true");
    await expect(button(page, "Vertical")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByRole("button", { name: "Dry (1)" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await expect(page.getByText(/^Tracing \[A\]/)).toBeVisible();
  }
});
