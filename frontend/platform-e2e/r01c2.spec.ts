import { expect, type Locator, type Page } from "@playwright/test";
import * as cooking from "./cooking";
import {
  action,
  button,
  call,
  chain,
  count,
  dish,
  line,
  press,
  seed,
  type Seeded,
  refuseWakeLock,
  tabTo,
} from "./dinners";
import {
  devMode,
  onEachDevice,
  register,
  test,
  openLibrary,
  tap,
  openCooks,
  openMeals,
} from "./fixtures";
import { pick } from "./keyboard";
import { saveImport } from "./imports";
import { expectRevision, fromMenu, openChoices, recipeLoaded } from "./loaded";
import { housemate } from "./shopping";

// Release journeys that cross features: a nested meal, one dinner's times, a guided cook
// and recovery on one recipe. Each feature's own journeys are in its own file.

// The server runs on the real clock, so a target is in 2099 and no worked time depends on now.
test.use({ timezoneId: "America/New_York" });

const { fits, plan } = cooking;

async function openRecipe(page: Page, title: string) {
  await page.reload();
  await openLibrary(page, tap);
  await button(page, title).tap();
  await recipeLoaded(page);
}

/** What a linked recipe's plan says in one dish of a meal. */
const linked = (page: Page, name: string) =>
  page.getByRole("region", { name: "Linked recipes in " + name });
const written = (page: Page, owner: string) =>
  action(page, "Written recipe: " + owner);

/** Pasta and pizza take their sauce from 150 g of stock. The greens take butter or oil. */
async function sunday(page: Page) {
  const red = await call(page, "POST", "/catalog/foods", {
    name: "Red sauce",
    form: "",
  });
  await count(page, red.id, "150");
  const sauce = await seed(page, {
    title: "Sauce",
    ingredients: [
      line("tomatoes", "200 g tomatoes", "200", ["tomatoes", null]),
      line("salt", "10 g salt", "10", ["salt", null]),
    ],
    steps: [{ text: "Stir until smooth." }],
    outputs: [
      {
        label: "Red sauce",
        food_id: red.id,
        yield: { amount: "400", unit: "g" },
      },
    ],
  });
  const using = (title: string, amount: string) =>
    seed(page, {
      title,
      steps: [{ text: "Bake it." }],
      components: [
        {
          label: "Sauce",
          recipe_id: sauce.id,
          revision_id: sauce.revision_id,
          output_id: sauce.document.outputs![0].id,
          amount,
          unit: "g",
        },
      ],
    });
  const greens = await seed(page, {
    title: "Greens",
    ingredients: [
      line(
        "fat",
        "50 g butter or olive oil",
        "50",
        ["butter", "food:butter"],
        ["olive oil", "food:olive-oil"],
      ),
    ],
    steps: [{ text: "Melt the butter." }, { text: "Toss the greens." }],
  });
  await call(page, "POST", "/meals", {
    name: "Sunday",
    multiplier: "1",
    dishes: [
      dish(await using("Pasta", "200")),
      dish(await using("Pizza", "150")),
      dish(greens, "2"),
    ],
  });
}

const nestedMeal = async (
  page: Page,
  other: Page,
  act = tap,
  /** Takes an option of a list. */
  choose = async (list: Locator, label: string) => {
    await list.selectOption({ label });
  },
  /** Brings the reader to a field before it is changed. */
  reach: (field: Locator) => Promise<void> = async () => {},
) => {
  const write = async (field: Locator, text: string) => {
    await reach(field);
    await field.press("ControlOrMeta+a");
    await field.pressSequentially(text);
    await expect(field).toHaveValue(text);
  };
  await sunday(page);
  const open = async (device: Page) => {
    await device.reload();
    await openMeals(device, act);
    await act(button(device, "Sunday (3 dishes)"));
    await expect(device.getByText("Ready to use.")).toBeVisible();
    await act(button(device, "Show totals"));
    await expect(linked(device, "dish 1: Pasta")).toBeVisible();
  };
  const factors = async (device: Page, ...values: string[]) => {
    for (const [i, name] of ["Pasta", "Pizza", "Greens"].entries())
      await expect(
        device.getByLabel(`Factor for dish ${i + 1}: ${name}`),
      ).toHaveValue(values[i]);
  };
  const salt = (device: Page) =>
    linked(device, "dish 1: Pasta")
      .getByRole("listitem")
      .filter({ has: device.getByLabel(/^Scaling for salt/) })
      .last();
  const oil = (device: Page) =>
    device
      .getByLabel("Choice for 50 g butter or olive oil in dish 3: Greens")
      .locator("option:checked");

  await open(page);
  await choose(salt(page).getByLabel(/^Scaling for salt/), "Custom multiplier");
  await write(salt(page).getByLabel(/^Custom multiplier for salt/), "5");
  await choose(
    page.getByLabel("Choice for 50 g butter or olive oil in dish 3: Greens"),
    "olive oil",
  );
  await act(button(page, "Update totals"));
  await expect(salt(page)).toContainText("50 g salt");
  await act(button(page, "Save meal"));
  await expect(page.getByText("Meal saved.")).toBeVisible();

  // One dish doubles. The others keep their portions, scale and food.
  await write(page.getByLabel("Factor for dish 2: Pizza"), "2");
  await act(button(page, "Show totals"));
  await expect(linked(page, "dish 2: Pizza")).toContainText(
    "Stored 0 g · Buy 0 g · Make 300 g",
  );
  await expect(linked(page, "dish 1: Pasta")).toContainText(
    "Stored 150 g · Buy 0 g · Make 50 g",
  );
  await expect(
    page.getByRole("region", { name: "Prepared stock" }),
  ).toContainText("150 g recorded · 150 g planned here · 0 g left");
  await expect(salt(page)).toContainText("50 g salt");
  await factors(page, "1", "2", "2");

  await act(button(page, "Read the meal"));
  const greens = written(page, "dish 3: Greens");
  // The step still says butter, and the note under it says what this plan melts.
  await expect(
    greens.getByRole("listitem").filter({ hasText: "Melt the butter." }),
  ).toContainText("in total for this recipe: 100 g olive oil");
  await fits(page);

  // What is only tried here never reaches the saved meal.
  await act(page.getByLabel("Include dish 3: Greens"));
  await expect(page.getByText("Omitted from this meal.")).toBeVisible();
  await expect(greens).toHaveCount(0);
  await open(other);
  await factors(other, "1", "1", "2");
  await expect(other.getByLabel("Include dish 3: Greens")).toBeChecked();
  await expect(oil(other)).toHaveText("olive oil");
  await expect(salt(other)).toContainText("50 g salt");
  await expect(linked(other, "dish 2: Pizza")).toContainText("Make 150 g");
  await page.reload();
  await openMeals(page, act);
  await act(button(page, "Sunday (3 dishes)"));
  await act(button(page, "Discard changes"));
  await expect(page.getByLabel("Include dish 3: Greens")).toBeChecked();
  await factors(page, "1", "1", "2");
};

const { action: timed, recipe } = cooking;
const four = [
  recipe(
    "Potatoes",
    timed("boil", "5", "30"),
    timed("mash", "5", "0", ["boil"]),
  ),
  recipe("Asparagus", timed("roast", "5", "15")),
  recipe("Sauce", timed("simmer", "5", "10")),
  recipe("Steak", timed("sear", "10", "5")),
];
const BOIL = "Boil, Potatoes";

const dinnerTimes = async (page: Page) => {
  await register(page);
  await cooking.cook(page, four);
  await cooking.open(page, "Potatoes");
  await page.getByLabel("Be ready by a time").tap();
  const readyBy = page.getByLabel(/^Ready by/);
  await readyBy.fill("2099-01-02T18:30");
  await page.getByLabel(/Plating time/).fill("5");
  await press(page, button(page, "Save plan"));
  const start = /Start at 5:45\sPM to be ready at 6:30\sPM/;
  await expect(plan(page)).toContainText(start);

  const change = plan(page).getByText("Change the plan");
  await change.tap();
  await readyBy.fill("2099-01-02T19:15");
  await press(page, button(page, "Save a new plan"));
  await expect(plan(page)).toContainText(
    /Start at 6:30\sPM to be ready at 7:15\sPM/,
  );
  await change.tap();
  await readyBy.fill("2099-01-02T18:30");
  await press(page, button(page, "Save a new plan"));
  await expect(plan(page)).toContainText(start);

  await cooking.guidedCooking(page).tap();
  await press(page, button(page, `Delay ${BOIL}`));
  await page.getByLabel("Start later by (min)").fill("10");
  await press(page, button(page, `Save delay ${BOIL}`));
  await expect(plan(page)).toContainText(/ready by 6:30\sPM/);
  await expect(plan(page)).toContainText(/to be ready at 6:40\sPM/);
  await fits(page);
};

/** Mash with every minute recorded, so the schedule can date each task. */
const mash = {
  ...cooking.mash,
  engineering: {
    ...cooking.mash.engineering,
    actions: cooking.mash.engineering.actions.map((each) => ({
      active_minutes: "0",
      passive_minutes: "0",
      ...each,
    })),
  },
};

type Progress = {
  timers: object[];
  checks: object[];
  task_progress: object[];
  schedule: object;
  [field: string]: unknown;
};

const guidedCook = async (page: Page, other: Page) => {
  await refuseWakeLock(page);
  await page.reload();
  const now = await cooking.cook(page, [mash], "2");
  const progress = async () => {
    const { timers, checks, task_progress, schedule } =
      (await now()) as unknown as Progress;
    return { timers, checks, task_progress, schedule };
  };
  const melt = "Step 1 of Mash: Melt the butter.";
  await openCooks(page, tap);
  await cooking.button(page, /^Resume Mash/).tap();
  await expect(page.getByText(/could not be kept awake/)).toBeVisible();
  await button(page, "Save plan").tap();
  await expect(page.getByText("The plan is saved.")).toBeVisible();
  await cooking.guidedCooking(page).tap();
  await button(page, "Start Melt, Mash").tap();
  const running = plan(page).getByRole("listitem").filter({ hasText: "Melt" });
  await expect(running).toContainText("Running");
  const timers = page.getByRole("region", { name: "Timers" });
  await timers.getByText("Start a timer").tap();
  await page.getByLabel("Timer name").fill("Simmer");
  await page.getByLabel("Minutes").fill("10");
  await button(page, "Start timer").tap();
  await expect(button(page, "Pause Simmer")).toBeVisible();
  const checked = page.getByRole("checkbox", { name: melt });
  await checked.tap();
  await expect.poll(async () => (await progress()).checks).toHaveLength(1);

  await page.getByRole("tab", { name: "Diagram" }).tap();
  await page
    .getByRole("button", { name: /^Trace 50 g butter/ })
    .first()
    .tap();
  const trace = page.getByText("Tracing 50 g butter · Melt, Rest");
  const amount = page.getByText("Plan: 100 g butter").last();
  await expect(trace).toBeVisible();
  await expect(amount).toBeVisible();
  // The diagram has the amount too, at the step that takes it.
  const drawn = action(page, "Melt")
    .getByText(/100 g butter/)
    .first();
  await expect(drawn).toBeVisible();
  const before = await progress();
  const task = await running.innerText();
  expect(before.timers).toHaveLength(1);
  const same = async () => {
    await expect(amount).toBeVisible();
    await expect(checked).toBeChecked();
    await expect(button(page, "Pause Simmer")).toBeVisible();
    await expect.poll(() => running.innerText()).toBe(task);
    expect(await progress()).toEqual(before);
    await fits(page);
  };
  await page.getByRole("tab", { name: "Recipe" }).tap();
  await expect(trace).toHaveCount(0);
  await same();
  await page.getByRole("tab", { name: "Diagram" }).tap();
  await expect(trace).toBeVisible();
  await expect(drawn).toBeVisible();
  await same();

  // The recipe changes while cooking is paused. The other device cooks what was started.
  await button(page, "Pause cooking").tap();
  await expect(page.getByText("Cooking is paused")).toBeVisible();
  const { recipes } = await call<{ recipes: Seeded[] }>(
    page,
    "GET",
    "/recipes",
  );
  const source = await call(page, "GET", "/recipes/" + recipes[0].id);
  const [first, ...rest] = source.document.steps as object[];
  await call(page, "PUT", "/recipes/" + source.id, {
    base_revision: source.revision_id,
    document: {
      ...source.document,
      steps: [{ ...first, text: "Burn the butter." }, ...rest],
    },
  });
  await openCooks(other, tap);
  await cooking.button(other, /^Resume Mash/).tap();
  await expect(other.getByText("Cooking is paused")).toBeVisible();
  await expect(other.getByRole("checkbox", { name: melt })).toBeChecked();
  await other.getByRole("tab", { name: "Diagram" }).tap();
  await expect(action(other, "Melt")).toContainText("Melt the butter.");
  await expect(other.getByText("Burn the butter.")).toHaveCount(0);

  // The dinner is recorded, then the recipe goes back to what was cooked.
  await button(page, "Resume cooking").tap();
  await page.getByRole("link", { name: "Finish", exact: true }).tap();
  await button(page, "Done").tap();
  await expect(page).toHaveURL("/meals");
  const { cook_records } = await call<{ cook_records: Array<{ id: string }> }>(
    page,
    "GET",
    "/cook-records/meals",
  );
  expect(cook_records).toHaveLength(1);
  const recorded = () =>
    call<{ pins: object[] }>(
      page,
      "GET",
      "/cook-records/meals/" + cook_records[0].id,
    );
  const kept = await recorded();
  expect(kept.pins).toEqual([
    { recipe_id: source.id, revision_id: source.revision_id },
  ]);
  await openRecipe(page, "Mash");
  await expectRevision(page, 2);
  await fromMenu(page, "History", tap);
  await button(page, "Bring back version 1").tap();
  await button(page, "Bring back").tap();
  await expectRevision(page, 3);
  const restored = await call(page, "GET", "/recipes/" + source.id);
  expect(restored.document).toEqual(source.document);
  expect(await recorded()).toEqual(kept);
};

/** Lasagna over its own sauce, with a rest that is timed wrong. */
async function lasagna(page: Page, whose = "") {
  const sauce = await seed(page, {
    title: whose + "Tomato sauce",
    ingredients: [
      line("tomatoes", "200 g tomatoes", "200", ["tomatoes", null]),
    ],
    steps: [{ text: "Simmer the tomatoes." }],
    outputs: [{ label: "Red sauce", yield: { amount: "400", unit: "g" } }],
  });
  const made = await seed(page, {
    ...chain(whose + "Lasagna", [], ["Layer the pasta", "Rest the lasagna"], {
      uses: [
        {
          recipe: sauce,
          label: "Sauce",
          amount: "400",
          step: "Layer the pasta",
        },
      ],
    }),
    ingredients: [line("pasta", "250 g pasta", "250", ["pasta", null])],
  });
  await call(page, "POST", "/meals", {
    name: "Lasagna night",
    multiplier: "1",
    dishes: [dish(made)],
  });
  return made;
}

const links = (page: Page) =>
  page.getByRole("region", { name: "Outputs and linked recipes" });
const convert = (page: Page) => fromMenu(page, "Convert to engineering", tap);

/** Gives the exported recipe back with a longer rest, as an outside tool would. */
async function answer(
  page: Page,
  id: string,
  use: (component: object) => object,
) {
  const { content } = await call<{ content: string }>(
    page,
    "GET",
    `/recipes/${id}/export?format=json`,
  );
  const document = JSON.parse(content) as {
    components: object[];
    engineering: { actions: Array<{ passive_minutes?: string }> };
  };
  document.components = document.components.map(use);
  document.engineering.actions[1].passive_minutes = "20";
  await page.getByLabel("Format").selectOption("json");
  await page.getByLabel("Pasted response").fill(JSON.stringify(document));
  await button(page, "Check response").tap();
}

/** The file with a new label for the sauce. */
function relabel(exported: string) {
  const relabelled = exported.replace(
    /(components:[\s\S]*?label: )Sauce/,
    "$1Filling",
  );
  expect(relabelled).not.toBe(exported);
  return relabelled;
}

const editedElsewhere = async (page: Page, other: Page) => {
  const made = await lasagna(page);
  const now = () => call(page, "GET", "/recipes/" + made.id);

  // Device A corrects the rest. Device B adds a step before A approves.
  await openRecipe(page, "Lasagna");
  await convert(page);
  await button(page, "Start conversion draft").tap();
  const rest = page.getByLabel(/passive/i).nth(1);
  await rest.fill("15");
  await button(page, "Save draft").tap();
  await expect(page.getByText("Draft saved.")).toBeVisible();
  await openRecipe(other, "Lasagna");
  await fromMenu(other, "Edit recipe", tap);
  await button(other, "Add step").tap();
  await other
    .getByRole("textbox", { name: "Step 3", exact: true })
    .fill("Serve with basil.");
  await button(other, "Save recipe").tap();
  await expectRevision(other, 2);

  await button(page, "Approve and save recipe").tap();
  await expect(page.getByText(/so it cannot be approved/)).toBeVisible();
  await button(page, "Compare with latest revision").tap();
  const transfer = page.getByRole("region", {
    name: "Carry corrections to the latest revision",
  });
  await expect(
    transfer.getByRole("region", { name: "Latest revision" }),
  ).toContainText("Serve with basil.");
  await expect(transfer).toContainText("No conflicts.");
  await fits(page);
  await button(page, "Transfer to a new draft").tap();
  await expect(page.getByText("Draft · saved version 1")).toBeVisible();
  await expect(page.getByRole("region", { name: "Source" })).toContainText(
    "Serve with basil.",
  );
  await expect(rest).toHaveValue("15");
  await page.getByLabel("Complete graph").tap();
  await button(page, "Save draft").tap();
  await expect(page.getByText("Draft saved.")).toBeVisible();
  await button(page, "Approve and save recipe").tap();
  await expectRevision(page, 3);
  expect((await now()).document).toMatchObject({
    steps: [{}, {}, { text: "Serve with basil." }],
    engineering: { actions: [{}, { passive_minutes: "15" }] },
  });
};

/** A new label in the file keeps the link, and the meal still gets the same sauce. */
const relabelledFile = async (page: Page) => {
  await lasagna(page);
  await openRecipe(page, "Lasagna");
  await fromMenu(page, "Export YAML", tap);
  const relabelled = relabel(
    await page.getByLabel("Exported YAML").inputValue(),
  );
  await button(page, "Close").tap();
  await fromMenu(page, "Edit YAML / JSON", tap);
  await page.getByLabel("Recipe YAML document").fill(relabelled);
  await button(page, "Validate preview").tap();
  await button(page, "Approve save").tap();
  await expect(links(page)).toContainText("400 g of Filling");
  await openRecipe(page, "Lasagna");
  await expect(links(page)).toContainText("400 g of Filling");
  await expect(links(page)).not.toContainText("Needs relinking");
  await page.reload();
  await openMeals(page, tap);
  await button(page, "Lasagna night (1 dish)").tap();
  await button(page, "Review changes to dish 1: Lasagna").tap();
  await button(page, "Use current revision for dish 1: Lasagna").tap();
  await expect(page.getByText("Ready to use.")).toBeVisible();
  await button(page, "Show totals").tap();
  await expect(linked(page, "dish 1: Lasagna")).toContainText(
    "Red sauce made here, not something to get · 400 g",
  );
  await expect(
    linked(page, "dish 1: Lasagna").getByRole("group", {
      name: "Tomato sauce batch for Tomato sauce in dish 1: Lasagna",
    }),
  ).toContainText("200 g tomatoes");
};

const badAnswer = async (page: Page, stranger: Page) => {
  const made = await lasagna(page);
  const { content } = await call<{ content: string }>(
    page,
    "GET",
    `/recipes/${made.id}/export?format=yaml`,
  );
  // The relabelled file as a new recipe has no link, so its plan makes no sauce.
  await openLibrary(page, tap);
  await page.getByText("⋯ Advanced import").tap();
  await button(page, "Import YAML / JSON").tap();
  await page
    .getByLabel("Recipe YAML document")
    .fill(relabel(content).replace("title: Lasagna", "title: Lasagna copy"));
  await button(page, "Validate preview").tap();
  await expect(
    page.getByText("Linked recipes to relink after saving: 1"),
  ).toBeVisible();
  await button(page, "Approve import").tap();
  await expect(links(page)).toContainText("Needs relinking");
  await openRecipe(page, "Lasagna copy");
  await openChoices(page, tap);
  const uses = page.getByRole("region", { name: "Recipes in this one" });
  await expect(uses).toContainText("Needs relinking");
  // No batch, so there is nothing of the sauce to choose.
  await expect(uses.getByRole("heading", { level: 4 })).toHaveCount(0);
  await expect(uses).not.toContainText("tomatoes");

  // An answer cannot point that use at someone else's recipe. Kept as it is, it is named.
  const theirs = (await lasagna(stranger, "Secret ")).document
    .components as Array<Record<string, string>>;
  const { recipes } = await call<{
    recipes: Array<{ id: string; title: string }>;
  }>(page, "GET", "/recipes");
  const { id } = recipes.find(({ title }) => title === "Lasagna copy")!;
  await openRecipe(page, "Lasagna copy");
  await convert(page);
  await button(page, "Preview prompt").tap();
  await page
    .getByLabel("I read the free text and it holds nothing private")
    .tap();
  await button(page, "Export prompt").tap();
  await expect(page.getByText("Prompt exported.")).toBeVisible();
  const panel = page.getByRole("region", { name: "Prompt exchange" });
  await answer(page, id, (own) => ({ ...own, id: theirs[0].id }));
  await expect(panel.getByRole("alert")).toContainText(
    "Duplicate or foreign component identity",
  );
  await expect(button(page, "Open draft")).toBeDisabled();
  const { recipe_id, revision_id, output_id } = theirs[0];
  await answer(page, id, (own) => ({
    ...own,
    recipe_id,
    revision_id,
    output_id,
  }));
  await expect(panel.getByRole("alert")).toContainText("components: Keep");
  await expect(button(page, "Open draft")).toBeDisabled();
  // Nothing of the other household's recipe is told.
  await expect(page.locator("body")).not.toContainText("Secret");
  await answer(page, id, (own) => own);
  const repair = page.getByRole("region", { name: "Links to repair" });
  await expect(repair).toContainText("Filling needs relinking.");
  await button(page, "Open draft").tap();
  await expect(page.getByRole("region", { name: "Source" })).toBeVisible();
  await expect(repair).toContainText("Filling needs relinking.");
  await button(page, "Approve and save recipe").tap();
  await expectRevision(page, 2);
  const saved = await call(page, "GET", "/recipes/" + id);
  const [use] = saved.document.components as object[];
  expect(use).toMatchObject({ label: "Filling" });
  expect(use).not.toHaveProperty("recipe_id");
  await openRecipe(page, "Lasagna copy");
  await expect(links(page)).toContainText("Needs relinking");
};

const SOUP = "https://recipes.example/soup";
const urlConversion = async (page: Page) => {
  await register(page);
  await button(page, "Import recipe").tap();
  await page.getByLabel("Public recipe URL").fill(SOUP);
  await button(page, "Fetch URL for review").tap();
  await saveImport(page, tap);
  await openRecipe(page, "Soup");
  const document = async () => {
    const { recipes } = await call<{ recipes: Seeded[] }>(
      page,
      "GET",
      "/recipes",
    );
    return call(page, "GET", "/recipes/" + recipes[0].id);
  };
  const imported = await document();
  const source = page.getByRole("region", { name: "Source" });
  const draft = async (label: string) => {
    await button(page, "Start conversion draft").tap();
    await expect(source).toContainText("Imported by url from " + SOUP);
    await button(page, "Add action").tap();
    await page.getByLabel("label", { exact: true }).first().fill(label);
    await page.getByLabel("Complete graph").tap();
    await button(page, "Save draft").tap();
    await expect(page.getByText("Draft saved.")).toBeVisible();
  };
  await convert(page);
  await draft("Wrong");
  await button(page, "Reject draft").tap();
  await expect(
    page.getByText("Draft rejected. The recipe is unchanged."),
  ).toBeVisible();
  expect(await document()).toEqual(imported);

  await draft("Simmer");
  await fits(page);
  await button(page, "Approve and save recipe").tap();
  await expectRevision(page, 2);
  await openRecipe(page, "Soup");
  await convert(page);
  await page.getByRole("button", { name: /Revision 1 · approved/ }).tap();
  await expect(page.getByText("Draft approved · read only")).toBeVisible();
  await expect(source).toContainText("Imported by url from " + SOUP);
};

/** One reader makes the diagram their default. The other still opens the recipe in words. */
const formats = async (page: Page, other: Page) => {
  const shown = (device: Page, name: string) =>
    expect(device.getByRole("tab", { name })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  for (const device of [page, other]) {
    await devMode(device);
    await openRecipe(device, "Mash");
    await shown(device, "Recipe");
  }
  await fromMenu(page, "How this recipe opens", tap);
  await page.getByRole("tab", { name: "Diagram" }).tap();
  await button(page, "Make this my default").tap();
  await expect(page.getByText("Your default: Diagram.")).toBeVisible();
  await openRecipe(other, "Mash");
  await shown(other, "Recipe");
  await fromMenu(other, "How this recipe opens", tap);
  await button(other, "Save for this recipe").tap();
  await expect(other.getByText("Saved for this recipe: Recipe.")).toBeVisible();
  await openRecipe(page, "Mash");
  await shown(page, "Diagram");
  await openRecipe(other, "Mash");
  await shown(other, "Recipe");
};

onEachDevice(() => {
  test("a nested meal keeps each dish’s choices, and tried changes stay unsaved", async ({
    browser,
    page,
    contextOptions,
  }) => {
    const other = await cooking.twoDevices(browser, page, contextOptions);
    await nestedMeal(page, other);
    await other.context().close();
  });

  test("a nested meal is changed and saved by keyboard", async ({
    browser,
    page,
    contextOptions,
  }) => {
    const other = await cooking.twoDevices(browser, page, contextOptions);
    const reach = (control: Locator) => tabTo(control.page(), control);
    // Space checks a box, and Enter presses the rest.
    const act = async (control: Locator) => {
      await reach(control);
      const box = (await control.getAttribute("type")) === "checkbox";
      await control.page().keyboard.press(box ? "Space" : "Enter");
    };
    const choose = async (list: Locator, label: string) => {
      await reach(list);
      await pick(list, label);
    };
    await nestedMeal(page, other, act, choose, reach);
    await other.context().close();
  });

  test("two readers of one household keep their own format", async ({
    browser,
    page,
    contextOptions,
  }) => {
    await register(page);
    const other = await housemate(browser, page, contextOptions);
    await cooking.make(page, cooking.mash);
    await formats(page, other);
    await other.context().close();
  });

  test("a dinner starts at 17:45, moves to a later target and ends late after a delay", ({
    page,
  }) => dinnerTimes(page));

  test("switching format while guided keeps progress, and an edited recipe leaves the paused cook alone", async ({
    browser,
    page,
    contextOptions,
  }) => {
    const other = await cooking.twoDevices(browser, page, contextOptions);
    await guidedCook(page, other);
    await other.context().close();
  });

  test("a recipe recovers from another device’s edit", async ({
    browser,
    page,
    contextOptions,
  }) => {
    const other = await cooking.twoDevices(browser, page, contextOptions);
    await editedElsewhere(page, other);
    await other.context().close();
  });

  test("a relabelled file keeps the link of a recipe and its meal", async ({
    page,
  }) => {
    await register(page);
    await relabelledFile(page);
  });

  test("a copied recipe has no link, and a bad answer gives it none", async ({
    browser,
    page,
  }) => {
    await register(page);
    const stranger = await browser.newPage();
    await register(stranger);
    await badAnswer(page, stranger);
    await stranger.close();
  });

  test("a recipe from a URL keeps its origin through a rejected and an approved conversion", ({
    page,
  }) => urlConversion(page));
});
