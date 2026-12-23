import { randomUUID } from "node:crypto";
import {
  expect,
  type Browser,
  type BrowserContextOptions,
  type Locator,
  type Page,
} from "@playwright/test";
import { pressEnter } from "./keyboard";

// What the cook session journeys share.

export type Seeded = {
  id: string;
  revision_id: string;
  document: { outputs?: Array<{ id: string }> };
};

export const token = (page: Page) =>
  page.evaluate(() => sessionStorage.getItem("platform-token"));

/** Calls the API as the signed-in user, for the parts of a journey that are not under test. */
export async function call<T = Seeded>(
  page: Page,
  method: string,
  path: string,
  body?: object,
) {
  const response = await page.request.fetch("/api" + path, {
    method,
    data: body && { operation_id: randomUUID(), ...body },
    headers: { Authorization: "Bearer " + (await token(page)) },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as T;
}

/** 50 g of butter, melted in a small pan for five minutes. */
export const mash = {
  title: "Mash",
  ingredients: [
    {
      id: "temp:butter",
      text: "50 g butter",
      interpretation: {
        requirements: [
          {
            choices: [
              {
                food: "butter",
                food_id: "food:butter",
                amount: { value: "50", unit: "g" },
              },
            ],
          },
        ],
      },
    },
  ],
  steps: [
    { id: "temp:melt", text: "Melt the butter." },
    { id: "temp:rest", text: "Let it rest." },
  ],
  engineering: {
    complete: true,
    totals: [],
    actions: [
      {
        id: "melt",
        step_id: "temp:melt",
        label: "Melt",
        equipment: "Small pan",
        active_minutes: "5",
        inputs: [{ source: "ingredient", source_id: "temp:butter" }],
        outputs: [{ id: "melted", label: "Melted butter" }],
      },
      {
        id: "rest",
        step_id: "temp:rest",
        label: "Rest",
        passive_minutes: "10",
        inputs: [{ source: "output", source_id: "melted" }],
      },
    ],
  },
};
export const make = (page: Page, document: object) =>
  call(page, "POST", "/recipes", { document });
export const dish = (made: Seeded, factor = "1") => ({
  recipe_id: made.id,
  revision_id: made.revision_id,
  factor,
  included: true,
});
/** Two dishes of one recipe and a pasta over its own sauce. */
export async function dinner(page: Page) {
  const sauce = await make(page, {
    title: "Sauce",
    ingredients: [{ text: "Tomatoes" }],
    steps: [{ text: "Stir until smooth." }],
    outputs: [{ label: "Red sauce", yield: { amount: "400", unit: "g" } }],
  });
  const pasta = await make(page, {
    title: "Pasta",
    steps: [{ text: "Boil the pasta." }],
    components: [
      {
        label: "Sauce",
        recipe_id: sauce.id,
        revision_id: sauce.revision_id,
        output_id: sauce.document.outputs![0].id,
        amount: "200",
        unit: "g",
      },
    ],
  });
  const potatoes = await make(page, mash);
  await call(page, "POST", "/meals", {
    name: "Dinner",
    multiplier: "1",
    dishes: [dish(potatoes, "2"), dish(potatoes), dish(pasta)],
  });
  return potatoes;
}

/** Two devices of one cook, each signed in on its own. */
export async function twoDevices(
  browser: Browser,
  page: Page,
  second?: BrowserContextOptions,
) {
  const username = "cook_" + randomUUID().replaceAll("-", "").slice(0, 20);
  const enter = async (device: Page, register: boolean) => {
    await device.goto("/platform.html");
    await device.getByLabel("Username").fill(username);
    await device.getByLabel("Password").fill("password123");
    if (register)
      await device.getByLabel("Registration code").fill("p01-fixture");
    await pressEnter(
      device.getByRole("button", { name: register ? "Register" : "Sign in" }),
    );
    await device.getByRole("button", { name: "New recipe" }).waitFor();
  };
  await enter(page, true);
  const other = await (await browser.newContext(second)).newPage();
  await enter(other, false);
  return other;
}

export const focusShows = (page: Page) =>
  page.evaluate(
    () => getComputedStyle(document.activeElement!).outlineStyle !== "none",
  );
/** Reaches a control with Tab alone, checks that its focus shows and presses Enter. */
export async function press(page: Page, control: Locator) {
  await expect(control).toBeEnabled();
  for (let i = 0; i < 300; i++) {
    if (await control.evaluate((node) => node === document.activeElement)) {
      expect(await focusShows(page)).toBe(true);
      await page.keyboard.press("Enter");
      return;
    }
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached " + control.toString());
}
