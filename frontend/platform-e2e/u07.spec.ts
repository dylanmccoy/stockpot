import { expect, type Locator, type Page } from "@playwright/test";
import { focusShows } from "./cooking";
import { BUTTER, call, chain, line, seed, type Seeded } from "./dinners";
import {
  onEachDevice,
  register,
  SCREENS,
  storedText,
  tap,
  test,
} from "./fixtures";
import { recipeLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

// Editing a recipe as a cook in chef mode, from the first press to the recipe that the server has.

type Choice = {
  food: string;
  food_id: string | null;
  amount: { value: string | null; unit: string | null };
  notes: string | null;
  preparation: string[];
  equivalents?: object[];
  [field: string]: unknown;
};
type Line = {
  id: string;
  text: string;
  group: string | null;
  unresolved: boolean;
  interpretation: null | {
    automatic?: true;
    needs_review: boolean;
    source_text: string | null;
    requirements: Array<{ optional: boolean; choices: Choice[] }>;
  };
};
type Saved = Seeded & {
  number: number;
  document: {
    title: string;
    ingredients: Line[];
    steps: Array<{ id: string; text: string }>;
    engineering: { complete: boolean } | null;
  };
};

const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });
const box = (page: Page, name: string) =>
  page.getByRole("textbox", { name, exact: true });
const boxes = (page: Page, kind: "Ingredient" | "Step" = "Ingredient") =>
  page.getByRole("textbox", { name: new RegExp(`^${kind} \\d+$`) });
const details = (page: Page, words: string) =>
  page.getByRole("group", { name: "Details of " + words, exact: true });
const read = (page: Page, { id }: { id: string }) =>
  call<Saved>(page, "GET", "/recipes/" + id);
const make = async (page: Page, document: object) =>
  read(page, await seed(page, document));
const edit = async (page: Page, { id }: { id: string }) => {
  await page.goto(`/recipes/${id}/edit`);
  await expect(button(page, "Save recipe")).toBeVisible();
};
/** Saves, and waits for the recipe page that comes after it. */
const save = async (page: Page, press = (it: Locator) => it.click()) => {
  await press(button(page, "Save recipe"));
  await expect(page).not.toHaveURL(/edit$|new$/);
  await recipeLoaded(page);
};
const shown = async (page: Page, kind?: "Ingredient" | "Step") =>
  Promise.all((await boxes(page, kind).all()).map((each) => each.inputValue()));
/** The words of every line that the page asks to read. */
const readings = (page: Page) => {
  const asked: string[] = [];
  page.on("request", (request) => {
    if (/ingredients\/interpret$/.test(request.url()))
      asked.push((request.postDataJSON() as { text: string }).text);
  });
  return asked;
};

/** A recipe whose lines were read by the app, and then changed as a cook does in the details. */
async function byHand(
  page: Page,
  lines: Array<[text: string, change?: (line: Line) => void]>,
) {
  const made = await make(page, {
    title: "Soup",
    ingredients: lines.map(([text]) => ({ text })),
    steps: [{ text: "Cook." }],
  });
  const { document } = made;
  lines.forEach(([, change], i) => {
    if (!change) return;
    change(document.ingredients[i]);
    delete document.ingredients[i].interpretation!.automatic;
  });
  await call(page, "PUT", "/recipes/" + made.id, {
    document,
    base_revision: made.revision_id,
  });
  return read(page, made);
}
const first = ({ interpretation }: Line) =>
  interpretation!.requirements[0].choices[0];
const food = (name: string, id: string) => (line: Line) =>
  void Object.assign(first(line), { food: name, food_id: id });
const BREAD = food("Bread flour", "food:bread-flour");
const WEIGHS = {
  amount: { value: "120", unit: "g" },
  state: "",
  basis: "consumption",
  source: "cook",
  certainty: "exact",
  source_family: "author",
};
const weighs = (line: Line) =>
  void Object.assign(first(line), { equivalents: [WEIGHS] });

/** 75 g of olive oil in place of 100 g of butter. */
const substituted = (relation: string) => (line: Line) => {
  const choice = first(line);
  const requested = {
    requested_food: "butter",
    requested_amount: choice.amount,
  };
  Object.assign(choice, {
    food: "olive oil",
    food_id: "food:olive-oil",
    amount: { ...choice.amount, value: "75" },
    substitution: {
      relation_id: relation,
      ...requested,
      quantity_factor: "3/4",
    },
  });
};

const soup = () =>
  chain(
    "Soup",
    [
      line("butter", "100 g butter", "100", BUTTER),
      line("milk", "200 g milk", "200", ["milk", "food:milk"]),
      line("flour", "50 g flour", "50", ["wheat flour", "food:flour"]),
    ],
    ["Melt the butter", "Stir in the rest"],
  );

test("one amount changes and nothing else does", async ({ page }) => {
  await register(page, { chef: true });
  const before = await byHand(page, [
    ["1 egg"],
    ["200 g  flour, sifted", BREAD],
    ["1 cup milk or cream"],
    ["a handful of something green"],
  ]);
  const asked = readings(page);
  await page.goto("/recipes/" + before.id);
  await recipeLoaded(page);
  await button(page, "More actions").click();
  await page.keyboard.press("Escape");
  await edit(page, before);
  await box(page, "Ingredient 1").fill("2 eggs");
  await save(page);
  const after = await read(page, before);
  expect(after.number).toBe(before.number + 1);
  expect(after.document.ingredients.slice(1)).toEqual(
    before.document.ingredients.slice(1),
  );
  expect(after.document.steps).toEqual(before.document.steps);
  const [egg] = after.document.ingredients;
  expect(egg).toMatchObject({
    id: before.document.ingredients[0].id,
    text: "2 eggs",
    interpretation: { automatic: true, source_text: "2 eggs" },
  });
  expect(first(egg)).toMatchObject({
    food_id: "food:egg",
    amount: { value: "2" },
  });
  expect(asked).toEqual([]);
  // The new amount is the one that is scaled.
  await button(page, "More batches").click();
  await button(page, "More batches").click();
  await expect(page.getByRole("region", { name: "Ingredients" })).toContainText(
    "4 eggs",
  );
});

test("looking at details and saving adds no revision", async ({ page }) => {
  await register(page, { chef: true });
  const before = await byHand(page, [["200 g flour", BREAD], ["1 onion"]]);
  await edit(page, before);
  for (const words of ["200 g flour", "1 onion"]) {
    await button(page, "Details of " + words).click();
    await expect(
      details(page, words).getByLabel("Food", { exact: true }),
    ).toHaveValue(words === "1 onion" ? /^onion$/i : "Bread flour");
  }
  await button(page, "Details of 1 onion").click();
  await expect(details(page, "1 onion")).toHaveCount(0);
  await save(page);
  expect(await read(page, before)).toEqual(before);
});

test("values set by hand survive other words, or the page names them", async ({
  page,
}) => {
  await register(page, { chef: true });
  const { id } = await call<{ id: string }>(
    page,
    "POST",
    "/catalog/foods/food:olive-oil/relations",
    {
      target_id: "food:butter",
      kind: "substitute",
      note: "Three quarters of it",
      quantity_factor: "3/4",
      requested_unit: "g",
      substitute_unit: "g",
    },
  );
  const before = await byHand(page, [
    ["200 g flour", BREAD],
    ["1 onion", food("Yellow onion", "food:yellow-onion")],
    ["1 cup flour", weighs],
    ["1 cup flour ", weighs],
    [
      "1 cup  flour",
      (line) => {
        BREAD(line);
        weighs(line);
        first(line).notes = "The good one";
      },
    ],
    ["300 g flour", food("flour", null as never)],
    ["100 g butter", substituted(id)],
  ]);
  await edit(page, before);
  const words = [
    "250 g flour",
    "2 onions",
    "1 cup flour, sifted",
    "2 cups flour",
    "1 cup rice",
    "350 g flour",
    "200 g butter",
  ];
  for (const [i, text] of words.entries())
    await box(page, "Ingredient " + (i + 1)).fill(text);
  await save(page);
  // What went is said, by its name.
  await expect(
    page.getByText(/Recipe saved\..*2 cups flour.*120 g/),
  ).toBeVisible();
  await expect(page.getByText(/1 cup rice.*Bread flour/)).toBeVisible();
  const { ingredients } = (await read(page, before)).document;
  expect(ingredients.map(({ text }) => text)).toEqual(words);
  const [bread, onion, sifted, cups, rice, none, oil] = ingredients.map(first);
  expect(bread).toMatchObject({
    food_id: "food:bread-flour",
    amount: { value: "250", unit: "g" },
  });
  expect(onion).toMatchObject({
    food_id: "food:yellow-onion",
    amount: { value: "2" },
  });
  expect(sifted).toMatchObject({
    food_id: "food:flour",
    preparation: ["sifted"],
    equivalents: [{ amount: { value: "120", unit: "g" } }],
  });
  expect(cups).toMatchObject({ amount: { value: "2", unit: "cup" } });
  expect(cups.equivalents ?? []).toEqual([]);
  expect(rice).toMatchObject({ food_id: "food:rice", notes: "The good one" });
  expect(rice.equivalents ?? []).toEqual([]);
  expect(none.food_id ?? null).toBeNull();
  expect(none).toMatchObject({ amount: { value: "350" } });
  expect(oil).toMatchObject({
    food_id: "food:olive-oil",
    amount: { value: "150", unit: "g" },
    substitution: { requested_amount: { value: "200", unit: "g" } },
  });
  for (const { interpretation } of ingredients)
    expect(interpretation).toMatchObject({ needs_review: false });
});

test("every field of a reading can be changed in chef mode", async ({
  page,
}) => {
  await register(page, { chef: true });
  const before = await make(page, {
    title: "Salad",
    ingredients: [{ text: "2 cans beans" }],
    steps: [{ text: "Toss." }],
  });
  await edit(page, before);
  await button(page, "Details of 2 cans beans").click();
  const line = details(page, "2 cans beans");
  const part = (name: string, scope: Locator = line) =>
    scope.getByRole("group", { name, exact: true });
  const set = async (scope: Locator, values: Record<string, string>) => {
    for (const [label, value] of Object.entries(values)) {
      const field = scope.getByLabel(label, { exact: true }).first();
      if (await field.evaluate((node) => node.tagName === "SELECT"))
        await field.selectOption(value);
      else await field.fill(value);
    }
  };
  const tick = (scope: Locator, name: string) =>
    scope.getByRole("checkbox", { name, exact: true }).first().click();

  await set(line, { Food: "White beans" });
  await tick(part("Amount"), "Range");
  await set(part("Amount"), { "At least": "2", "At most": "3", Unit: "can" });
  await tick(part("Amount"), "Approximate");
  await set(line, { "Preparation, comma separated": "drained, rinsed" });
  await line.getByText("Size, form and notes").click();
  await set(line, {
    Size: "large",
    "Form, such as whole or ground": "whole",
    "State, such as cooked": "cooked",
    Purpose: "for the salad",
    Notes: "The good ones",
  });
  await line.getByText("Packages and other measures").click();
  await tick(line, "Has package");
  await set(part("One package holds"), { "How much": "400", Unit: "g" });
  await tick(line, "It holds smaller packages");
  await set(part("Package inside it holds"), { "How much": "200", Unit: "g" });
  await set(line, {
    "What the unit counts": "package",
    "Measured of": "purchase",
  });
  await line.getByRole("button", { name: "Add extra amount" }).click();
  await set(part("Extra amount 1"), { Kind: "measured" });
  await set(part("Extra amount 1"), { "How much": "1", Unit: "tbsp" });
  await set(line, { "What the extra amount is for": "the topping" });
  await line.getByRole("button", { name: "Add another unit" }).click();
  const evidence = {
    "Who says so": "kitchen scale",
    "How sure": "estimated",
    "Kind of source": "own",
    "When it holds": "packed",
    "Cups and spoons": "metric",
  };
  const other = part("Same amount in another unit 1");
  await set(part("It is", other), { "How much": "800", Unit: "g" });
  await set(other, {
    ...evidence,
    "State of the food": "canned",
    "Measured of": "usable",
  });
  await tick(line, "Usable amount, such as drained");
  const usable = part("Usable amount");
  await set(part("It is", usable), { "How much": "500", Unit: "g" });
  await set(usable, { ...evidence, "State, such as drained": "rinsed" });
  await tick(line, "Optional");
  await tick(line, "Divided between steps");

  await line.getByRole("button", { name: "Add alternative" }).click();
  const second = part("Or alternative 2");
  await set(second, { Food: "Peas", Kind: "measured" });
  await set(part("Amount", second), { "How much": "1", Unit: "cup" });
  await tick(second, "Sum of amounts");
  await set(part("Term 2", second), { "How much": "3", Unit: "tbsp" });
  await second.getByRole("button", { name: "Add term" }).click();
  await second.getByRole("button", { name: "Remove term" }).first().click();
  await line.getByRole("button", { name: "Add a food to this line" }).click();
  const salt = part("Food 2 of this line");
  await set(salt, { Food: "Eggs", Kind: "measured" });
  await set(part("Amount", salt), { "How much": "2" });
  await salt.getByText("Packages and other measures").click();
  await tick(salt, "Amount of each item");
  await set(part("Each item is", salt), { "How much": "50", Unit: "g" });
  await set(line, { "Words that were not read, one per line": "or so\nmaybe" });
  await save(page);

  const [{ interpretation }] = (await read(page, before)).document.ingredients;
  const proof = {
    source: "kitchen scale",
    certainty: "estimated",
    source_family: "own",
    context: "packed",
    convention: "metric",
  };
  const g = (value: string) => ({ value, unit: "g" });
  expect(interpretation).toMatchObject({
    unresolved: ["or so", "maybe"],
    requirements: [
      {
        optional: true,
        divided: true,
        choices: [
          {
            food: "White beans",
            amount: { min: "2", max: "3", unit: "can", approximate: true },
            preparation: ["drained", "rinsed"],
            size: "large",
            form_constraint: "whole",
            state: "cooked",
            purpose: "for the salad",
            notes: "The good ones",
            package: { ...g("400"), package: g("200") },
            unit_kind: "package",
            basis: "purchase",
            additional: [{ value: "1", unit: "tbsp", purpose: "the topping" }],
            equivalents: [
              { ...proof, amount: g("800"), state: "canned", basis: "usable" },
            ],
            yield: { ...proof, amount: g("500"), state: "rinsed" },
          },
          {
            food: "Peas",
            amount: {
              sum: [
                { value: "3", unit: "tbsp" },
                { value: "1", unit: "tbsp" },
              ],
            },
          },
        ],
      },
      { choices: [{ food: "Eggs", per_item: g("50") }] },
    ],
  });
  // And taken away again.
  await edit(page, before);
  await button(page, "Details of 2 cans beans").click();
  await line.getByText("Packages and other measures").first().click();
  for (const name of ["Remove extra amount 1", "Remove other unit 1"])
    await line.getByRole("button", { name }).click();
  await line.getByRole("button", { name: "Remove choice 2" }).click();
  await line.getByRole("button", { name: "Remove this food" }).last().click();
  await save(page);
  const [after] = (await read(page, before)).document.ingredients;
  expect(after.interpretation!.requirements).toHaveLength(1);
  expect(after.interpretation!.requirements[0].choices).toHaveLength(1);
  expect(first(after).equivalents ?? []).toEqual([]);
  expect(first(after).notes).toBe("The good ones");
});

test("a line that nobody can be sure about says so", async ({ page }) => {
  await register(page, { chef: true });
  const before = await byHand(page, [["1 egg"], ["200 g flour", BREAD]]);
  await edit(page, before);
  await box(page, "Ingredient 1").fill("200 g flour");
  await save(page);
  await expect(page.getByText(/gets no food by itself/)).toBeVisible();
  await expect(page.getByText("Not sure", { exact: true })).toHaveCount(1);
  const [changed, other] = (await read(page, before)).document.ingredients;
  expect(JSON.stringify(changed)).not.toContain("food:");
  expect(first(other).food_id).toBe("food:bread-flour");
});

test("a reading that fits no longer is corrected in place, and counts once it is called right", async ({
  page,
}) => {
  await register(page, { chef: true });
  const before = await byHand(page, [
    [
      "1 cup milk",
      ({ interpretation }) => {
        const { choices } = interpretation!.requirements[0];
        const whole = { food: "Whole milk", food_id: "food:whole-milk" };
        choices.push({ ...choices[0], ...whole, id: null });
      },
    ],
  ]);
  const amounts = async () => {
    const [line] = (await read(page, before)).document.ingredients;
    return line.interpretation!.requirements[0].choices.map(
      ({ amount }) => amount.value,
    );
  };
  const unsure = page.getByText("Not sure", { exact: true });
  await edit(page, before);
  await box(page, "Ingredient 1").fill("2 cups milk");
  await save(page);
  await expect(page.getByText(/does not count until someone/)).toBeVisible();
  await expect(unsure).toHaveCount(1);
  expect(await amounts()).toEqual(["1", "1"]);

  await edit(page, before);
  await button(page, "Details of 2 cups milk").click();
  const much = details(page, "2 cups milk").getByLabel("How much");
  await much.first().fill("2");
  await save(page);
  await expect(page.getByText(/until someone presses/)).toBeVisible();
  await expect(unsure).toHaveCount(1);
  expect(await amounts()).toEqual(["2", "1"]);

  await edit(page, before);
  await button(page, "Details of 2 cups milk").click();
  await much.last().fill("2");
  await button(page, "This is right").click();
  await save(page);
  await expect(unsure).toHaveCount(0);
  expect(await amounts()).toEqual(["2", "2"]);
});

test("a removed line comes back at its place, with the diagram", async ({
  page,
}) => {
  await register(page, { chef: true });
  const before = await make(page, soup());
  await edit(page, before);
  const remove = async (words: string) => {
    await button(page, "Details of " + words).click();
    await button(page, "Remove: " + words).click();
  };
  const undo = (words: string) =>
    page
      .getByRole("dialog")
      .filter({ hasText: "Removed: " + words })
      .getByRole("button", { name: "Undo" });
  await remove("100 g butter");
  await expect(
    page.getByText(
      "Removed: 100 g butter. The diagram used it and is unfinished now.",
    ),
  ).toBeVisible();
  await remove("200 g milk");
  await expect.poll(() => shown(page)).toEqual(["50 g flour"]);
  await box(page, "Title").fill("Thick soup");
  await undo("100 g butter").click();
  await undo("200 g milk").click();
  await expect(box(page, "Ingredient 2")).toBeFocused();
  await expect
    .poll(() => shown(page))
    .toEqual(["100 g butter", "200 g milk", "50 g flour"]);
  await expect(box(page, "Title")).toHaveValue("Thick soup");
  await box(page, "Title").fill("Soup");
  await save(page);
  expect(await read(page, before)).toEqual(before);

  // Without Undo the rest of the diagram stays, unfinished.
  await edit(page, before);
  await remove("50 g flour");
  await save(page);
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
  const { document } = await read(page, before);
  expect(document.ingredients).toEqual(before.document.ingredients.slice(0, 2));
  expect(document.engineering?.complete).toBe(false);
});

test("rows become lines once, in a line and in the paste box", async ({
  page,
}) => {
  await register(page, { chef: true });
  await button(page, "New recipe").click();
  await box(page, "Title").fill("Bread");
  await button(page, "Add ingredient").click();
  await page.keyboard.insertText("200 g flour\n\n1 egg");
  await expect(page.getByText(/^This is 2 lines\./)).toBeVisible();
  await button(page, "Paste ingredients").click();
  await page.keyboard.insertText("Salt\r\n\r\nPepper\n");
  await button(page, "Paste steps").click();
  await page.keyboard.insertText("Mix.\nBake.");
  await page.reload();
  await expect(page.getByLabel("One item per line")).toHaveCount(2);
  // The recipe is saved, but its reply never comes.
  let lost = 0;
  await page.route("**/api/recipes", async (route) => {
    if (route.request().method() !== "POST" || lost++) return route.continue();
    await route.fetch();
    await route.abort();
  });
  await button(page, "Save recipe").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.reload();
  await recipeLoaded(page);
  await expect(page.getByRole("heading", { name: "Bread" })).toBeVisible();
  const { recipes: all } = await call<{ recipes: Array<{ id: string }> }>(
    page,
    "GET",
    "/recipes",
  );
  expect(all).toHaveLength(1);
  const { document, number } = await read(page, all[0]);
  expect(number).toBe(1);
  expect(document.ingredients.map(({ text }) => text)).toEqual([
    "200 g flour",
    "1 egg",
    "Salt",
    "Pepper",
  ]);
  expect(document.steps.map(({ text }) => text)).toEqual(["Mix.", "Bake."]);
  expect(await storedText(page)).not.toContain("Pepper");
});

for (const keep of [true, false])
  test(`two tabs · ${keep ? "keeps mine" : "uses the saved one"}`, async ({
    page,
    context,
  }) => {
    await register(page, { chef: true });
    const before = await byHand(page, [["200 g flour"], ["1 egg"]]);
    await edit(page, before);
    const other = await context.newPage();
    await edit(other, before);
    await box(other, "Ingredient 1").fill("250 g flour");
    await button(other, "Details of 250 g flour").click();
    const food = details(other, "250 g flour").getByLabel("Food", {
      exact: true,
    });
    await expect(food).toHaveValue("flour");
    await details(other, "250 g flour")
      .getByText("Choose from your foods")
      .click();
    await other.getByLabel("Search foods").fill("bread flour");
    await button(other, "Find foods").click();
    await button(other, "Select Bread flour").click();
    await expect(food).toHaveValue("Bread flour");
    await save(other);
    const theirs = await read(other, before);

    await box(page, "Ingredient 1").fill("300 g flour");
    await button(page, "Save recipe").click();
    const card = page.getByRole("region", { name: "Latest saved revision" });
    await expect(card).toContainText("250 g flour");
    await expect(card).toContainText(
      "all of your ingredients and steps take the place of those shown here",
    );
    await expect(button(page, "Save recipe")).toBeDisabled();
    await expect(page.getByText(/^First choose below/)).toBeVisible();
    await expectReadable(page);
    await page.reload();
    await expect(box(page, "Ingredient 1")).toHaveValue("300 g flour");
    if (keep) {
      if (await card.isHidden()) await button(page, "Save recipe").click();
      await button(page, "Keep my draft against this revision").click();
      await expect(box(page, "Ingredient 1")).toHaveValue("300 g flour");
    } else {
      if (await card.isHidden()) await button(page, "Save recipe").click();
      await button(page, "Use the saved recipe").click();
      await expect(box(page, "Ingredient 1")).toHaveValue("250 g flour");
    }
    await save(page);
    const after = await read(page, before);
    if (!keep) return expect(after).toEqual(theirs);
    expect(after.number).toBe(theirs.number + 1);
    expect(after.document.ingredients[0].text).toBe("300 g flour");
    expect(first(after.document.ingredients[0])).toMatchObject({
      food_id: "food:bread-flour",
      amount: { value: "300", unit: "g" },
    });
  });

test("a finished diagram that no longer fits can be left unfinished", async ({
  page,
}) => {
  await register(page, { chef: true });
  const before = await make(page, soup());
  await edit(page, before);
  await box(page, "Ingredient 1").fill("150 g butter");
  await button(page, "Save recipe").click();
  await expect(
    page.getByText(/^The diagram of this recipe does not fit your changes\./),
  ).toBeVisible();
  await button(page, "Save with an unfinished diagram").click();
  await recipeLoaded(page);
  const { document } = await read(page, before);
  expect(document.engineering).toEqual({
    ...before.document.engineering,
    complete: false,
  });
  expect(document.ingredients[0].text).toBe("150 g butter");
});

test("a line that cannot be read keeps everything here", async ({ page }) => {
  await register(page, { chef: true });
  const before = await byHand(page, [["200 g flour", BREAD]]);
  await edit(page, before);
  await box(page, "Ingredient 1").fill("250 g flour");
  await page.route("**/api/ingredients/interpret", (route) => route.abort());
  await button(page, "Details of 250 g flour").click();
  await expect(page.getByText(/^This line could not be read/)).toBeVisible();
  await expect(
    details(page, "250 g flour").getByLabel("Food", { exact: true }),
  ).toBeDisabled();
  await expectReadable(page);
  await button(page, "Save recipe").click();
  await expect(
    page.getByText(/^Nothing was saved, because “250 g flour” could not/),
  ).toBeVisible();
  expect(await read(page, before)).toEqual(before);
  await expect(box(page, "Ingredient 1")).toHaveValue("250 g flour");
  await page.unroute("**/api/ingredients/interpret");
  await save(page);
  const [line] = (await read(page, before)).document.ingredients;
  expect(first(line)).toMatchObject({
    food_id: "food:bread-flour",
    amount: { value: "250" },
  });
  await page.reload();
  await recipeLoaded(page);
  expect(await storedText(page)).not.toContain("250 g flour");
});

test("everything works by keyboard", async ({ page }) => {
  await register(page, { chef: true });
  const before = await byHand(page, [["1 egg"], ["200 g flour"], ["Salt"]]);
  await edit(page, before);
  const at = async (control: Locator) => {
    await expect(control).toBeFocused();
    expect(await focusShows(page)).toBe(true);
  };
  const next = async (control: Locator) => {
    await page.keyboard.press("Tab");
    await at(control);
  };
  await box(page, "Ingredient 2").focus();
  await next(button(page, "Details of 200 g flour"));
  await page.keyboard.press("Enter");
  await next(button(page, "Move up: 200 g flour"));
  await page.keyboard.press("Enter");
  // At the top there is no way up, so the focus goes to the way down.
  await at(button(page, "Move down: 200 g flour"));
  await next(button(page, "Remove: 200 g flour"));
  await next(box(page, "Section (optional)"));
  await page.keyboard.type("Dough");
  // Enter in a box of the details does not save.
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/edit$/);
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await at(box(page, "Ingredient 1"));
  await expect(box(page, "Ingredient 1")).toHaveValue("1 egg");
  await button(page, "Undo").focus();
  await page.keyboard.press("Enter");
  await at(box(page, "Ingredient 1"));
  await expect(box(page, "Ingredient 1")).toHaveValue("200 g flour");
  await button(page, "Paste ingredients").focus();
  await page.keyboard.press("Enter");
  await at(page.getByLabel("One item per line"));
  await page.keyboard.insertText("Pepper\nBasil");
  await next(button(page, "Insert lines"));
  await page.keyboard.press("Enter");
  await at(box(page, "Ingredient 4"));
  await button(page, "Save recipe").focus();
  await page.keyboard.press("Enter");
  await expect(page).not.toHaveURL(/edit$/);
  await recipeLoaded(page);
  const { document } = await read(page, before);
  expect(document.ingredients.map(({ text }) => text)).toEqual([
    "200 g flour",
    "1 egg",
    "Salt",
    "Pepper",
    "Basil",
  ]);
});

test.describe("by touch", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("a line is changed, removed and brought back on a phone", async ({
    page,
  }) => {
    await register(page, { chef: true });
    const before = await byHand(page, [["1 egg"], ["200 g flour"], ["Salt"]]);
    await edit(page, before);
    await tap(box(page, "Ingredient 1"));
    await box(page, "Ingredient 1").fill("2 eggs");
    await tap(button(page, "Details of 200 g flour"));
    await tap(
      details(page, "200 g flour").getByRole("checkbox", { name: "Optional" }),
    );
    await tap(button(page, "Move down: 200 g flour"));
    await tap(button(page, "Remove: 200 g flour"));
    await expect.poll(() => shown(page)).toEqual(["2 eggs", "Salt"]);
    await tap(button(page, "Undo"));
    await expect(box(page, "Ingredient 3")).toHaveValue("200 g flour");
    await tap(button(page, "Paste ingredients"));
    await page.getByLabel("One item per line").fill("Pepper");
    await save(page, tap);
    const { ingredients } = (await read(page, before)).document;
    expect(ingredients.map(({ text }) => text)).toEqual([
      "2 eggs",
      "Salt",
      "200 g flour",
      "Pepper",
    ]);
    expect(ingredients[2].interpretation!.requirements[0]).toMatchObject({
      optional: true,
      choices: [{ food_id: "food:flour", amount: { value: "200" } }],
    });
  });
});

/** The editor with something of everything open: details, a paste box, a fault and a message. */
async function crowded(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await register(page, { chef: true });
  const made = await make(page, {
    title: "Flatbread with garlic butter and a rather long name",
    ingredient_groups: [{ id: "temp:g", title: "Garlic butter" }],
    ingredients: [
      { text: "500 g flour" },
      { text: "1 cup milk or cream", group: "temp:g" },
      { text: "some of the thing", unresolved: true },
      { text: "Salt" },
    ],
    steps: [
      { text: "Mix the flour and milk to a soft dough. Rest it 20 minutes." },
      { text: "Bake." },
    ],
    outputs: [{ label: "Flatbread", yield: { amount: "8", unit: "unit" } }],
  });
  await edit(page, made);
  await button(page, "Details of 1 cup milk or cream").click();
  const open = details(page, "1 cup milk or cream");
  await expect(open.getByLabel("Food", { exact: true })).toHaveCount(2);
  for (const words of ["Size, form and notes", "Packages and other measures"])
    await open.getByText(words).first().click();
  await button(page, "Details of Bake.").click();
  await button(page, "Paste steps").click();
  await page.getByLabel("One item per line").fill("Rest.\nServe.");
  await page.getByText("More about this recipe").click();
  await button(page, "Details of Salt").click();
  await button(page, "Remove: Salt").click();
  await box(page, "Ingredient 1").fill("");
  await button(page, "Save recipe").click();
  await expect(
    page.getByText("Ingredient 1 is empty. Write it or remove it.").first(),
  ).toBeVisible();
  await expect(box(page, "Ingredient 1")).toBeFocused();
  return made;
}
onEachDevice(() => {
  test("looks right with everything open", async ({ page }) => {
    // Three looks of a long page, each read by axe.
    test.slow();
    await crowded(page);
    await expectNoSideways(page);
    await expectReadable(page);
    await expectTouchable(page);
    const controls = page
      .getByRole("main")
      .locator("button, input, select, textarea, summary");
    for (const control of await controls.all())
      if (await control.isVisible())
        await expect(control).toHaveAccessibleName(/\S/);
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    // Save stays in sight, and nothing internal shows.
    await box(page, "Step 2").scrollIntoViewIfNeeded();
    await expect(button(page, "Save recipe")).toBeInViewport({ ratio: 1 });
    await expect(button(page, "Cancel")).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("main")).not.toContainText(
      /temp:|[0-9a-f]{8}-|parser|automatic|revision_/,
    );
    const lists = await Promise.all(
      ["Ingredients", "Steps"].map((name) =>
        page.getByRole("region", { name }).boundingBox(),
      ),
    );
    const beside = lists[0]!.x + lists[0]!.width <= lists[1]!.x;
    expect(beside).toBe(page.viewportSize()!.width >= 768);
  });
});

test("large text on a phone does not scroll sideways", async ({ page }) => {
  await page.setViewportSize(SCREENS.phone);
  await crowded(page);
  await page.addStyleTag({ content: "html { font-size: 200%; }" });
  await expect(() => expectNoSideways(page)).toPass({ timeout: 3000 });
  // What stays at the top leaves room for the lines.
  await box(page, "Step 1").scrollIntoViewIfNeeded();
  await expect(box(page, "Step 1")).toBeInViewport();
});

test("a long recipe is typed in without delay", async ({ page }) => {
  await register(page, { chef: true });
  const made = await make(page, {
    title: "Long",
    ingredients: Array.from({ length: 150 }, (_, i) => ({
      text: `${i + 1} g flour`,
    })),
    steps: Array.from({ length: 60 }, (_, i) => ({ text: `Step ${i}.` })),
  });
  await edit(page, made);
  const typed = ", sifted twice and then once more";
  await box(page, "Ingredient 150").focus();
  await page.keyboard.press("End");
  await page.keyboard.type(typed);
  await expect(box(page, "Ingredient 150")).toHaveValue("150 g flour" + typed);
  await expect(boxes(page)).toHaveCount(150);
});
