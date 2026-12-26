import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { expectFocusShown } from "./keyboard";
import { tabToken, openMeals } from "./fixtures";

export type Seeded = {
  id: string;
  revision_id: string;
  document: { outputs?: Array<{ id: string }>; [field: string]: unknown };
};

/**
 * Calls the API as the signed-in user, for the parts of a journey that are not under test. While the
 * database is busy it sends the same again, as the app does.
 */
export async function call<T = Seeded>(
  page: Page,
  method: string,
  path: string,
  body?: object,
) {
  const token = await tabToken(page);
  const data =
    body && !path.endsWith("/preview")
      ? { operation_id: randomUUID(), ...body }
      : body;
  const send = () =>
    page.request.fetch("/api" + path, {
      ...{ method, data },
      headers: { Authorization: "Bearer " + token },
    });
  let response = await send();
  for (let again = 0; again < 3 && response.status() === 503; again++) {
    if ((await response.json()).detail?.code !== "busy") break;
    response = await send();
  }
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as T;
}
export const seed = (page: Page, document: object) =>
  call(page, "POST", "/recipes", { document });

/** A line in grams. More than one food makes them the author's alternatives. */
export const line = (
  id: string,
  text: string,
  value: string,
  ...foods: Array<[food: string, food_id: string | null]>
) => ({
  id: "temp:" + id,
  text,
  interpretation: {
    requirements: [
      {
        choices: foods.map(([food, food_id]) => ({
          food,
          food_id,
          amount: { value, unit: "g" },
        })),
      },
    ],
  },
});
export const BUTTER: [string, string] = ["butter", "food:butter"];
export const butter = (value: string) =>
  line("butter", `${value} g butter`, value, BUTTER);

type Use = {
  recipe: Seeded;
  label: string;
  amount: string;
  /** The step that takes it. Leave it out for a use that names none. */
  step?: string;
};
/**
 * A recipe whose steps form a chain. The first takes every ingredient line, and each one
 * passes its result to the next.
 */
export function chain(
  title: string,
  lines: Array<ReturnType<typeof line>>,
  steps: string[],
  { makes, uses = [] }: { makes?: string; uses?: Use[] } = {},
) {
  const amounts = lines.map((l) => ({
    id: l.id,
    value: l.interpretation.requirements[0].choices[0].amount.value,
  }));
  return {
    title,
    ingredients: lines,
    steps: steps.map((text, i) => ({ id: "temp:step" + i, text: text + "." })),
    engineering: {
      complete: true,
      totals: amounts.map(({ id, value }) => ({
        ingredient_id: id,
        quantity: value,
        unit: "g",
      })),
      actions: steps.map((label, i) => ({
        id: "act" + i,
        step_id: "temp:step" + i,
        label,
        inputs: i
          ? [{ source: "output", source_id: "out" + (i - 1) }]
          : amounts.map(({ id, value }) => ({
              source: "ingredient",
              source_id: id,
              quantity: value,
            })),
        outputs: [{ id: "out" + i, label: label + " result" }],
      })),
    },
    ...(makes && {
      outputs: [{ label: title, yield: { amount: makes, unit: "g" } }],
    }),
    components: uses.map(({ recipe, label, amount, step }) => ({
      label,
      recipe_id: recipe.id,
      revision_id: recipe.revision_id,
      output_id: recipe.document.outputs![0].id,
      amount,
      unit: "g",
      ...(step && { action_id: "act" + steps.indexOf(step) }),
    })),
  };
}

export async function count(
  page: Page,
  food: string,
  amount: string,
  unit = "g",
) {
  const mode = { scope: "food", target: food, mode: "quantity" };
  const { preview_digest } = await call<{ preview_digest: string }>(
    page,
    "POST",
    "/stock/settings/preview",
    mode,
  );
  await call(page, "POST", "/stock/settings", { ...mode, preview_digest });
  await call(page, "POST", "/stock/change", {
    food_id: food,
    action: "recalibrate",
    version: 0,
    amount,
    unit,
    reason: "Count",
  });
}

/** Cheese is divided between the béchamel and the topping. */
export async function lasagna(page: Page) {
  const cheese = await seed(
    page,
    chain(
      "Grated cheese",
      [line("cheese", "50 g parmesan", "50", ["parmesan", null])],
      ["Grate the cheese"],
      { makes: "50" },
    ),
  );
  const ragu = await seed(
    page,
    chain(
      "Ragù",
      [line("mince", "300 g beef mince", "300", ["beef mince", null])],
      ["Brown the mince", "Simmer the ragù"],
      { makes: "300" },
    ),
  );
  const bechamel = await seed(
    page,
    chain(
      "Béchamel",
      [line("milk", "170 g milk", "170", ["milk", null])],
      ["Warm the milk", "Whisk in the cheese"],
      {
        makes: "200",
        uses: [
          {
            recipe: cheese,
            label: "Cheese",
            amount: "30",
            step: "Whisk in the cheese",
          },
        ],
      },
    ),
  );
  const pasta = await seed(
    page,
    chain(
      "Fresh pasta",
      [line("flour", "100 g flour", "100", ["flour", null])],
      ["Knead the dough", "Roll the sheets"],
      { makes: "100" },
    ),
  );
  const assembly = "Layer the lasagna";
  const whole = await seed(
    page,
    chain(
      "Lasagna",
      [line("basil", "5 g basil", "5", ["basil", null])],
      ["Pick the basil", assembly, "Bake the lasagna"],
      {
        uses: [
          { recipe: ragu, label: "Ragù", amount: "300", step: assembly },
          {
            recipe: bechamel,
            label: "Béchamel",
            amount: "200",
            step: assembly,
          },
          { recipe: pasta, label: "Sheets", amount: "100", step: assembly },
          {
            recipe: cheese,
            label: "Topping",
            amount: "20",
            step: "Bake the lasagna",
          },
        ],
      },
    ),
  );
  return { whole, ragu, bechamel, pasta, cheese };
}

export const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
/** One action in the diagram, by its label and recipe. */
export const action = (page: Page, name: string) =>
  page.getByRole("article", { name, exact: true });
/** One ingredient line of a dish or linked recipe. */
export const row = (page: Page, text: string, owner: string) =>
  page
    .getByRole("rowheader")
    .filter({ hasText: text })
    .filter({ hasText: owner });
/** Moves focus with Tab alone and checks that the focused control shows it. */
export async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeEnabled();
  for (let i = 0; i < 300; i++) {
    if (
      await target.evaluate((node) => node === node.ownerDocument.activeElement)
    ) {
      await expectFocusShown(target);
      return;
    }
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached " + target.toString());
}
export async function press(page: Page, target: Locator) {
  await tabTo(page, target);
  await page.keyboard.press("Enter");
}

export async function openMeal(
  page: Page,
  title: string,
  act: (target: Locator) => Promise<void> = (target) => target.click(),
) {
  await page.reload();
  await openMeals(page, act);
  await act(page.getByRole("button", { name: title }));
  await expect(page.getByText("Ready to use.")).toBeVisible();
  await act(button(page, "Read the meal"));
}
export const dish = (recipe: Seeded, factor = "1") => ({
  recipe_id: recipe.id,
  revision_id: recipe.revision_id,
  factor,
});
/** 100 g butter for a dinner that needs 130 g. The mash has no diagram. */
export async function steakDinner(page: Page) {
  await count(page, "food:butter", "100");
  const steak = await seed(
    page,
    chain("Steak", [butter("10")], ["Sear the steak", "Baste it"]),
  );
  const mash = await seed(page, {
    title: "Mash",
    ingredients: [
      line("potatoes", "225 g potatoes", "225", ["potatoes", null]),
      butter("10"),
    ],
    steps: [{ text: "Boil the potatoes." }, { text: "Mash in the butter." }],
  });
  const sauce = await seed(
    page,
    chain("Sauce", [butter("30")], ["Whisk the sauce"]),
  );
  const greens = await seed(
    page,
    chain("Greens", [butter("20")], ["Steam the greens"]),
  );
  const meal = await call<{ id: string }>(page, "POST", "/meals", {
    name: "Steak dinner",
    multiplier: "1",
    dishes: [dish(steak, "4"), dish(mash, "6"), dish(sauce)],
  });
  return { steak, mash, sauce, greens, meal };
}
/** The browser refuses to keep the screen awake, from the next load on. */
export const refuseWakeLock = (page: Page) =>
  page.addInitScript(() =>
    Object.defineProperty(navigator, "wakeLock", {
      configurable: true,
      value: {
        request: () =>
          Promise.reject(new DOMException("No.", "NotAllowedError")),
      },
    }),
  );
