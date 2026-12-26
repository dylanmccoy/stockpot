import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { apiUrl } from "./api-url";
import { pressEnter } from "./keyboard";
import {
  deeper,
  fromMenu,
  openChoices,
  recipeLoaded,
  saveChoices,
} from "./loaded";
import { openLibrary, devMode } from "./fixtures";

const shots = process.env.E02A1_SHOTS;

function line(
  id: string,
  text: string,
  food: string,
  value: string,
  unit: string,
  optional = false,
) {
  return {
    id: "temp:" + id,
    text,
    interpretation: {
      requirements: [
        { optional, choices: [{ food, amount: { value, unit } }] },
      ],
    },
  };
}

function pancakes() {
  const link = (source: string, source_id: string) => ({
    source,
    source_id,
    remainder: source === "ingredient",
  });
  const act = (id: string, label: string, extra: object) => ({
    id,
    step_id: "temp:s-" + id,
    label,
    prerequisites: [],
    inputs: [],
    outputs: [{ id: id + "-out", label: id }],
    ...extra,
  });
  return {
    title: "Pancakes",
    ingredients: [
      line("milk", "200 ml milk", "milk", "200", "ml"),
      line("flour", "125 g flour", "flour", "125", "g"),
      line("butter", "50 g butter", "butter", "50", "g"),
      line("parsley", "10 g parsley (optional)", "parsley", "10", "g", true),
    ],
    steps: [
      { id: "temp:s-preheat", text: "Preheat the griddle." },
      { id: "temp:s-wet", text: "Whisk the milk." },
      { id: "temp:s-dry", text: "Sift the flour." },
      { id: "temp:s-mix", text: "Combine both." },
      { id: "temp:s-dough", text: "Let the batter rest." },
      { id: "temp:s-fry", text: "Add the rest of the butter and fry." },
      { id: "temp:s-garnish", text: "Scatter the parsley." },
      { id: "temp:s-loose", text: "Serve with more flour if you like." },
    ],
    engineering: {
      complete: true,
      totals: [
        { ingredient_id: "temp:milk", quantity: "200", unit: "ml" },
        { ingredient_id: "temp:flour", quantity: "125", unit: "g" },
        { ingredient_id: "temp:butter", quantity: "50", unit: "g" },
        { ingredient_id: "temp:parsley", quantity: "10", unit: "g" },
      ],
      actions: [
        act("preheat", "Preheat griddle", {
          temperature: "180 C",
          outputs: [],
        }),
        act("wet", "Whisk milk", {
          inputs: [link("ingredient", "temp:milk")],
        }),
        act("dry", "Sift flour", {
          inputs: [link("ingredient", "temp:flour")],
        }),
        act("mix", "Combine", {
          inputs: [link("output", "wet-out"), link("output", "dry-out")],
        }),
        act("dough", "Batter", {
          passive_minutes: "5",
          inputs: [link("output", "mix-out")],
        }),
        act(
          "fry",
          "Fry thin pancakes in the remaining butter, turning each one once when bubbles appear",
          {
            prerequisites: ["preheat"],
            temperature: "180 C",
            equipment: "20 cm pan",
            inputs: [
              link("output", "dough-out"),
              link("ingredient", "temp:butter"),
            ],
          },
        ),
        act("garnish", "Garnish", {
          inputs: [
            link("output", "fry-out"),
            link("ingredient", "temp:parsley"),
          ],
          outputs: [],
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
  await expect(page.getByRole("button", { name: "New recipe" })).toBeEnabled();
  await devMode(page);
  return page.evaluate(() => sessionStorage.getItem("platform-token"));
}

async function open(page: Page, title: string) {
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: title }));
  await recipeLoaded(page);
  await fromMenu(page, "How this recipe opens", pressEnter);
  await expect(
    page.getByRole("button", { name: "Save for this recipe" }),
  ).toBeVisible();
}

const rowNames = (table: Locator) =>
  table.locator("tbody th strong").allTextContents();

/** No row overlaps the next, and no action spills out of its cell. */
async function expectAligned(table: Locator) {
  const problems = await table.evaluate((node) => {
    const rows = [...node.querySelectorAll("tbody th")].map((row) =>
      row.getBoundingClientRect(),
    );
    const overlapping = rows.filter(
      (row, i) => i > 0 && row.top < rows[i - 1].bottom - 1,
    ).length;
    const spilling = [...node.querySelectorAll("article")].filter((a) => {
      const inner = a.getBoundingClientRect();
      const outer = a.closest("td")!.getBoundingClientRect();
      return inner.bottom > outer.bottom + 1 || inner.right > outer.right + 1;
    }).length;
    return { overlapping, spilling };
  });
  expect(problems).toEqual({ overlapping: 0, spilling: 0 });
}

for (const screen of [
  { name: "desktop", width: 1280, height: 900, touch: false },
  { name: "tablet", width: 768, height: 1024, touch: true },
  { name: "phone", width: 390, height: 844, touch: true },
]) {
  test.describe(screen.name, () => {
    test.use({
      viewport: { width: screen.width, height: screen.height },
      hasTouch: screen.touch,
    });

    test("reads, scales and saves the engineering view", async ({
      page,
      request,
    }) => {
      const token = await signUp(page, `e02a1_${screen.name}_${randomUUID()}`);
      const headers = { Authorization: "Bearer " + token };
      const created = await request.post(apiUrl + "/api/recipes", {
        headers,
        data: { operation_id: "e02a1-" + screen.name, document: pancakes() },
      });
      expect(created.status()).toBe(201);
      const recipe = await created.json();
      const press = (locator: Locator) =>
        screen.touch ? locator.tap() : pressEnter(locator);
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      const tab = (name: string) => page.getByRole("tab", { name });
      const ingredients = page.getByRole("region", {
        name: "Ingredients",
        exact: true,
      });
      const table = page.getByRole("table");
      const region = page.getByRole("region", {
        name: "Table of the diagram",
      });

      await open(page, "Pancakes");
      await expect(tab("Recipe")).toHaveAttribute("aria-selected", "true");
      await press(tab("Diagram"));
      if (screen.touch) await press(button("Table"));
      await expect(region).toBeVisible();
      // The print panel shows a status of its own while the plan loads.
      await expect(
        page.getByRole("status").filter({ hasText: /this reading only/ }),
      ).toBeVisible();
      expect(await rowNames(table)).toEqual([
        "200 ml milk",
        "125 g flour",
        "50 g butter",
        "10 g parsley (optional)",
        "No ingredients",
      ]);
      await expect(table).toContainText("Let the batter rest.");
      await expect(table).toContainText("5 min waiting");
      await expect(table).toContainText("After Preheat griddle");
      await expect(table).toContainText("from Batter");
      await expect(
        page.getByRole("region", { name: "Other steps" }),
      ).toContainText("Serve with more flour if you like.");

      const section = await openChoices(page, press);
      /** An exact number for the servings, under “More”. */
      const multiply = async (scale: string) => {
        await section.getByLabel("Exact multiplier").fill(scale);
        await press(
          section.getByRole("button", { name: "Use this multiplier" }),
        );
      };
      await press(deeper(section, /More$/));
      await multiply("2");
      await press(section.getByRole("button", { name: /^milk / }));
      await section.getByRole("radio", { name: "Something else" }).check();
      await section.getByLabel("What you use instead of milk").fill("oat milk");
      await press(section.getByRole("button", { name: /^parsley / }));
      await section.getByLabel("Leave out parsley").check();
      await press(deeper(section, "Checklist"));
      await section.getByLabel("Whisk the milk.").check();
      await saveChoices(section, press);

      await expect(table).toContainText("Plan: 400 ml oat milk (substitute)");
      await expect(table).toContainText("250 g flour");
      await expect(table).toContainText("Plan: Omitted");
      await expect(table).toContainText("5 min waiting");
      await expect(table).toContainText("180 C");

      await press(tab("Recipe"));
      await expect(table).toHaveCount(0);
      // The text shows the plan's size. A note says only what else the plan changes.
      for (const line of [
        "Plan: 400 ml oat milk (substitute)",
        "250 g flour",
        "Plan: Omitted",
      ])
        await expect(ingredients).toContainText(line);
      await press(tab("Diagram"));
      // The actions below the diagram say the same as the ingredients.
      const actions = page.getByRole("region", { name: "Engineering actions" });
      for (const note of [
        "Plan: 400 ml oat milk (substitute)",
        "Plan: Omitted",
      ])
        await expect(actions.getByText(note)).toBeVisible();
      if (screen.touch) await press(button("Table"));
      await expect(table).toContainText("250 g flour");
      await expect(table).toContainText("Plan: 400 ml oat milk (substitute)");
      await expect(table).toContainText("Plan: Omitted");
      await expect(section.getByLabel("Whisk the milk.")).toBeChecked();
      await expect(section.getByLabel("Exact multiplier")).toHaveValue("2");

      // Stages scroll sideways; the ingredient column stays put.
      await region.scrollIntoViewIfNeeded();
      await expectAligned(table);
      if (shots)
        await page.screenshot({ path: `${shots}/${screen.name}-left.png` });
      if (shots) {
        await table
          .locator("article", { hasText: "Fry thin" })
          .first()
          .scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${shots}/${screen.name}-long.png` });
        await region.evaluate((node) => node.scrollTo(0, 0));
      }
      const first = table.locator("tbody th").first();
      const before = (await first.boundingBox())!.x;
      const scrolled = await region.evaluate((node) => {
        node.scrollLeft = node.scrollWidth;
        return node.scrollLeft;
      });
      // On a desktop all of it fits.
      if (screen.touch) expect(scrolled).toBeGreaterThan(0);
      expect(Math.abs((await first.boundingBox())!.x - before)).toBeLessThan(2);
      if (shots)
        await page.screenshot({ path: `${shots}/${screen.name}-right.png` });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);

      // A temporary switch is forgotten; a saved view is not.
      await open(page, "Pancakes");
      await expect(tab("Recipe")).toHaveAttribute("aria-selected", "true");
      await press(tab("Diagram"));
      if (screen.touch) await press(button("Table"));
      await press(button("Save for this recipe"));
      await expect(
        page.getByText("Saved for this recipe: Diagram."),
      ).toBeVisible();
      await press(tab("Recipe"));
      await open(page, "Pancakes");
      await expect(tab("Diagram")).toHaveAttribute("aria-selected", "true");
      await press(button("Clear saved view for this recipe"));
      await expect(tab("Recipe")).toHaveAttribute("aria-selected", "true");
      await press(tab("Diagram"));
      if (screen.touch) await press(button("Table"));
      await press(button("Make this my default"));
      await expect(page.getByText("Your default: Diagram.")).toBeVisible();
      await open(page, "Pancakes");
      if (screen.touch) await press(button("Table"));
      await expect(table).toBeVisible();

      const unchanged = await request.get(
        apiUrl + "/api/recipes/" + recipe.id,
        { headers },
      );
      expect((await unchanged.json()).revision_id).toBe(recipe.revision_id);

      // Unsaved servings end when the reader leaves the recipe view.
      await openChoices(page, press);
      await press(deeper(section, /More$/));
      await multiply("3");
      await expect(table).toContainText("375 g flour");
      await fromMenu(page, "History", press);
      await press(page.getByRole("link", { name: "Pancakes" }));
      await recipeLoaded(page);
      if (screen.touch) await press(button("Table"));
      await expect(table).toContainText("250 g flour");

      // Reordering in the editor moves the rows; actions keep their ingredient.
      await fromMenu(page, "Edit recipe", press);
      await pressEnter(button(/^Details of /).nth(1));
      await pressEnter(button(/^Move up/));
      await pressEnter(page.getByRole("button", { name: "Save recipe" }));
      await recipeLoaded(page);
      if (screen.touch) await press(button("Table"));
      await expect(table).toBeVisible();
      expect((await rowNames(table)).slice(0, 2)).toEqual([
        "125 g flour",
        "200 ml milk",
      ]);
      await expect(table.locator("tbody tr").first()).toContainText(
        "Sift flour",
      );
      // The new revision starts a new plan. At 2×, both branches still end in one mix.
      await openChoices(page, press);
      await press(deeper(section, /More$/));
      await press(button("Go back to the recipe"));
      await press(button("Remove my choices"));
      await expect(
        page.getByText(/recipe changed after you saved/),
      ).toHaveCount(0);
      await multiply("2");
      await expect(table).toContainText("250 g flour");
      await expect(table).toContainText("400 ml milk");
      const mix = table.getByRole("article", { name: "Combine", exact: true });
      await expect(mix).toHaveCount(1);
      await expect(mix).toContainText("Whisk milk");
      await expect(mix).toContainText("Sift flour");
      await expect(table).toContainText("5 min waiting");
    });
  });
}

test("a plain recipe stays prose and a draft offers a repair", async ({
  page,
  request,
}) => {
  const token = await signUp(page, "e02a1_plain_" + randomUUID());
  const headers = { Authorization: "Bearer " + token };
  for (const [operation_id, document] of [
    [
      "plain",
      {
        title: "Plain soup",
        ingredients: [{ text: "1 onion" }],
        steps: [{ text: "Chop the onion." }],
      },
    ],
    [
      "draft",
      {
        title: "Draft stew",
        ingredients: [{ text: "1 carrot" }],
        steps: [{ text: "Stew the carrot." }],
        engineering: { complete: false, totals: [], actions: [] },
      },
    ],
  ] as const)
    expect(
      (
        await request.post(apiUrl + "/api/recipes", {
          headers,
          data: { operation_id, document },
        })
      ).status(),
    ).toBe(201);
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Plain soup" }));
  await expect(page.getByText("Chop the onion.")).toBeVisible();
  await pressEnter(page.getByRole("tab", { name: "Diagram" }));
  await expect(page.getByText("This recipe has no diagram yet.")).toBeVisible();
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Draft stew" }));
  await expect(page.getByText("Stew the carrot.").first()).toBeVisible();
  await pressEnter(page.getByRole("tab", { name: "Diagram" }));
  await pressEnter(
    page.getByRole("link", { name: "Repair the links in the editor" }),
  );
  await expect(page.getByLabel("Complete graph")).toBeVisible();
});
