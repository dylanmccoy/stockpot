import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import {
  action,
  button,
  call,
  press,
  seed,
  tabTo,
  type Seeded,
} from "./dinners";
import { register, SCREENS, storedText, tap, test } from "./fixtures";
import { pressEnter } from "./keyboard";
import { fromMenu, recipeLoaded } from "./loaded";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

type Act = (control: Locator) => Promise<void>;
type Saved = Seeded & {
  number: number;
  document: {
    ingredients: Array<{ id: string; text: string }>;
    engineering: {
      complete: boolean;
      totals: unknown[];
      actions: Array<{ id: string; label: string; inputs: object[] }>;
    };
  };
};
const region = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true });
const read = (page: Page, recipe: { id: string }) =>
  call<Saved>(page, "GET", "/recipes/" + recipe.id);
const large = (page: Page) =>
  page.addStyleTag({ content: "html { font-size: 200%; }" });

/** Butter that is divided, and salt that both steps take without an amount. */
const soup = (more: object = {}) => ({
  title: "Soup",
  ingredients: [
    { id: "temp:butter", text: "100 g butter" },
    { id: "temp:salt", text: "salt" },
  ],
  instruction_groups: [{ id: "temp:base", title: "Make the base" }],
  steps: [
    {
      id: "temp:melt",
      text: "Melt 60 g butter with salt.",
      group: "temp:base",
    },
    { id: "temp:season", text: "Stir in the rest and season with salt." },
  ],
  engineering: {
    complete: true,
    totals: [{ ingredient_id: "temp:butter", quantity: "100", unit: "g" }],
    actions: [
      {
        id: "melt",
        step_id: "temp:melt",
        label: "Melt",
        active_minutes: "5",
        inputs: [
          { source: "ingredient", source_id: "temp:butter", quantity: "60" },
          { source: "ingredient", source_id: "temp:salt" },
        ],
        outputs: [{ id: "base", label: "Base" }],
      },
      {
        id: "season",
        step_id: "temp:season",
        label: "Season",
        active_minutes: "2",
        inputs: [
          { source: "output", source_id: "base" },
          { source: "ingredient", source_id: "temp:butter", remainder: true },
          { source: "ingredient", source_id: "temp:salt" },
        ],
        outputs: [],
      },
    ],
  },
  ...more,
});

/** A draft for the recipe, as a tool would have made it. */
async function draft(page: Page, recipe: Seeded, document: object) {
  return call<{ id: string }>(
    page,
    "POST",
    `/recipes/${recipe.id}/engineering-conversions`,
    { base_revision: recipe.revision_id, document },
  );
}

test("salt gets an amount later", async ({ page }) => {
  await register(page, { chef: true });
  const recipe = await seed(page, soup());
  const edit = async (text: string) => {
    await page.goto(`/recipes/${recipe.id}/edit`);
    await page.getByLabel("Ingredient 2", { exact: true }).fill(text);
    await button(page, "Save recipe").click();
  };
  await edit("sea salt");
  await recipeLoaded(page);
  const sea = await read(page, recipe);
  expect(sea.document.engineering.complete).toBe(true);

  await edit("1 tsp salt");
  const anyway = button(page, "Save with an unfinished diagram");
  await expect(anyway).toBeVisible();
  expect(await read(page, recipe)).toEqual(sea);
  await anyway.click();
  await recipeLoaded(page);
  const { document } = await read(page, recipe);
  expect(document.engineering).toEqual({
    ...sea.document.engineering,
    complete: false,
  });
  expect(document.ingredients[1].text).toBe("1 tsp salt");
});

test("salt in two steps on the page, on a phone and on paper", async ({
  page,
}) => {
  await register(page, { chef: true });
  const recipe = await seed(page, soup());
  await page.goto("/recipes/" + recipe.id);
  await recipeLoaded(page);
  const lines = region(page, "Ingredients");
  await expect(lines.getByText("salt", { exact: true })).toHaveCount(1);

  await page.getByRole("tab", { name: "Diagram" }).click();
  const unknownOn = async (viewport: { width: number; height: number }) => {
    await page.setViewportSize(viewport);
    for (const name of ["Melt", "Season"])
      await expect(action(page, name)).toContainText("salt · amount unknown");
  };
  await unknownOn(SCREENS.phone);
  await unknownOn(SCREENS.desktop);
  // Twice as much changes the butter only.
  await button(page, "More batches").click();
  await button(page, "More batches").click();
  await expect(action(page, "Melt")).toContainText("120 g");
  await unknownOn(SCREENS.desktop);
  await unknownOn(SCREENS.phone);
  await page.evaluate(() => dispatchEvent(new Event("beforeprint")));
  await page.emulateMedia({ media: "print" });
  await expect(page.locator("[data-print-sheet]")).toContainText("salt");
  await expect(
    page
      .locator("[data-print-sheet] th", { hasText: "salt" })
      .getByText(/^Amount unresolved · /),
  ).toHaveText(["Amount unresolved · Melt", "Amount unresolved · Season"]);
});

test("a suggestion with salt in two steps is accepted", async ({ page }) => {
  await register(page, { chef: true });
  const recipe = await seed(page, soup({ engineering: undefined }));
  const made = await draft(page, recipe, {
    ...recipe.document,
    engineering: graphOf(recipe, (each) => each),
  });
  await page.goto(`/recipes/${recipe.id}/diagram/${made.id}`);
  // Each use is a doubt, and neither holds the diagram back.
  await expect(
    region(page, "3 things to look at").getByRole("button", {
      name: /Nothing says how much salt goes in here\.$/,
    }),
  ).toHaveCount(2);
  await button(page, "Accept").click();
  await expect(page.getByText("The diagram is saved")).toBeVisible();
  const { document } = await read(page, recipe);
  expect(document.engineering.complete).toBe(true);
  expect(
    document.engineering.actions.map(({ inputs }) =>
      inputs.filter(
        (input) =>
          (input as { source_id: string }).source_id ===
          document.ingredients[1].id,
      ),
    ),
  ).toEqual([[expect.anything()], [expect.anything()]]);
});

type Graph = ReturnType<typeof soup>["engineering"];
/** The diagram of `soup` for a recipe that was saved without one, with the IDs of its lines. */
function graphOf(recipe: Seeded, change: (graph: Graph) => Graph) {
  const { ingredients, steps } = recipe.document as {
    ingredients: Array<{ id: string }>;
    steps: Array<{ id: string }>;
  };
  return JSON.parse(
    JSON.stringify(change(soup().engineering))
      .replaceAll("temp:butter", ingredients[0].id)
      .replaceAll("temp:salt", ingredients[1].id)
      .replaceAll("temp:melt", steps[0].id)
      .replaceAll("temp:season", steps[1].id)
      .replaceAll("temp:serve", steps[2]?.id ?? ""),
  ) as Graph;
}

test("what was left out comes back", async ({ page }) => {
  await register(page, { chef: true });
  const steps = [...soup().steps, { id: "temp:serve", text: "Serve it." }];
  const recipe = await seed(page, soup({ engineering: undefined, steps }));
  const serve = {
    ...{ id: "serve", step_id: "temp:serve", label: "Serve", inputs: [] },
    ...{ outputs: [], prerequisites: ["season"] },
  };
  const made = await draft(page, recipe, {
    ...recipe.document,
    engineering: graphOf(recipe, (each) => ({
      ...each,
      actions: [...each.actions, serve as unknown as (typeof each.actions)[0]],
    })),
  });
  // A new version of the recipe leaves out what its changed step held.
  const now = await read(page, recipe);
  const written = now.document.steps as Array<{ text: string }>;
  written[1].text = "Whisk in the rest and season with salt.";
  await call(page, "PUT", "/recipes/" + recipe.id, {
    base_revision: now.revision_id,
    document: now.document,
  });
  await page.goto(`/recipes/${recipe.id}/diagram/${made.id}`);
  await button(page, "Use the latest recipe").click();
  const accept = button(page, "Accept");
  await button(page, "Leave it out: Season").click();
  await accept.click();
  await expect(region(page, "Before you can accept this")).toBeVisible();
  const back = button(page, "Put it back: Season");
  await expect(back).toBeVisible();
  await back.click();
  await expect(back).toHaveCount(0);
  await accept.click();
  await expect(page.getByText("The diagram is saved")).toBeVisible();
  const { document } = await read(page, recipe);
  expect(document.engineering.actions.map(({ label }) => label)).toEqual([
    "Melt",
    "Serve",
    "Season",
  ]);
  expect(document.engineering.actions[2].inputs).toContainEqual(
    expect.objectContaining({ remainder: true }),
  );
  // What waited for it waits for it again.
  expect(document.engineering.actions[1]).toMatchObject({
    prerequisites: ["season"],
  });
});

test("where the tools are", async ({ page }) => {
  await register(page);
  const recipe = await seed(page, soup());
  const own = "/recipes/" + recipe.id;
  const tools = [
    "Convert to engineering",
    "Prompt exchange",
    "Edit YAML / JSON",
    "Export YAML",
    "Export JSON",
  ];
  const back = async () => {
    await page.goto(own);
    await recipeLoaded(page);
  };
  for (const [name, title, address] of [
    [tools[0], "Convert a recipe", "/convert"],
    [tools[2], "Edit as text", "/edit-text?format=yaml"],
    [tools[3], "Export a recipe", "/export?format=yaml"],
    [tools[4], "Export a recipe", "/export?format=json"],
  ]) {
    await back();
    await fromMenu(page, name);
    await expect(page).toHaveURL(own + address);
    await expect(heading(page, title)).toBeVisible();
    await expect(page.locator("[data-old]")).toHaveCount(0);
  }
  await back();
  await fromMenu(page, "Prompt exchange");
  await expect(page).toHaveURL(own + "/convert");
  await expect(heading(page, "Use an outside tool by hand")).toBeFocused();
  // An open draft hides it, and the page says so.
  await button(page, "Start conversion draft").click();
  const later = page.getByText(
    "The prompt exchange for outside tools comes back once this draft is approved, rejected or cancelled.",
  );
  await expect(later).toBeVisible();
  await back();
  await fromMenu(page, "Prompt exchange");
  await expect(later).toBeVisible();
  await expect(heading(page, "Convert a recipe")).toBeFocused();
  await button(page, "Cancel draft").click();
  await expect(heading(page, "Use an outside tool by hand")).toBeVisible();

  // An archived recipe can only be exported.
  await back();
  await fromMenu(page, "Archive");
  await page
    .getByRole("dialog", { name: "Archive this recipe?" })
    .getByRole("button", { name: "Archive" })
    .click();
  await back();
  await button(page, "More actions").click();
  for (const name of tools) {
    const item = page.getByRole("menuitem", { name, exact: true });
    if (name.startsWith("Export")) await expect(item).toBeEnabled();
    else await expect(item).toBeDisabled();
  }
});

test("questions by keyboard", async ({ page }) => {
  await register(page);
  const recipe = await seed(page, soup());
  await page.goto(`/recipes/${recipe.id}/edit`);
  const editor = page.getByRole("group", { name: "Engineering actions" });
  await expect(editor).toBeVisible();
  const melt = editor.getByRole("group", { name: "Melt", exact: true }).first();
  const removal = melt.getByRole("button", { name: "Remove action" });
  await tabTo(page, removal);
  const asked = page.getByRole("dialog", { name: "Remove the action Melt?" });
  for (const no of ["Escape", "Keep it"]) {
    await page.keyboard.press("Enter");
    await expect(asked).toContainText("Season");
    if (no === "Escape") await page.keyboard.press(no);
    else await press(page, asked.getByRole("button", { name: no }));
    await expect(asked).toHaveCount(0);
    await expect(removal).toBeFocused();
    await expect(melt).toBeVisible();
  }
  await page.keyboard.press("Enter");
  await press(page, asked.getByRole("button", { name: "Remove action" }));
  await expect(asked).toHaveCount(0);
  await expect(melt).toHaveCount(0);
  await expect(
    editor.getByRole("button", { name: "Add action" }),
  ).toBeFocused();

  // Nothing breaks when the last one goes, so nothing is asked.
  const season = editor
    .getByRole("group", { name: "Season", exact: true })
    .first();
  await press(page, season.getByRole("button", { name: "Remove action" }));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(season).toHaveCount(0);
  expect((await read(page, recipe)).number).toBe(1);
});

test("lost replies, conflicts and a reload", async ({ page }) => {
  await register(page);
  const recipe = await seed(page, soup());
  await page.goto(`/recipes/${recipe.id}/convert`);
  await button(page, "Start conversion draft").click();
  const label = page.getByLabel("label", { exact: true }).first();
  await label.fill("Brown");
  await expect.poll(() => storedText(page)).toContain("Brown");
  await page.reload();
  await expect(label).toHaveValue("Brown");

  const sent: Array<{ operation_id: string }> = [];
  let lose = true;
  await page.route("**/api/engineering-conversions/*", async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    sent.push(route.request().postDataJSON() as { operation_id: string });
    if (!lose) return route.fallback();
    lose = false;
    await route.fetch();
    await route.abort();
  });
  const save = button(page, "Save draft");
  await save.click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  await expect(label).toHaveValue("Brown");
  await save.click();
  await expect(page.getByText("Draft saved.")).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[1].operation_id).toBe(sent[0].operation_id);

  // Another device saves first. What was typed here stays until the cook chooses.
  const list = `/recipes/${recipe.id}/engineering-conversions`;
  const { engineering_conversions: all } = await call<{
    engineering_conversions: Array<{ id: string }>;
  }>(page, "GET", list);
  const path = "/engineering-conversions/" + all[0].id;
  const theirs = await call<{ version: number; document: Saved["document"] }>(
    page,
    "GET",
    path,
  );
  theirs.document.engineering.actions[0].label = "Toast";
  await call(page, "PATCH", path, {
    version: theirs.version,
    document: theirs.document,
  });
  await label.fill("Foam");
  await save.click();
  await expect(
    page.getByRole("group", { name: "Draft changed elsewhere" }),
  ).toContainText("Your edits are still here.");
  await expect(label).toHaveValue("Foam");
  await button(page, "Use the saved draft").click();
  await expect(label).toHaveValue("Toast");
  expect((await read(page, recipe)).number).toBe(1);
});

/** Every page of the tools with something on it. */
async function eachTool(page: Page, look: (name: string) => Promise<void>) {
  const long = "sifted-twice-" + "so-that-no-lump-is-left-".repeat(4);
  const recipe = await seed(page, soup({ title: "Soup " + long }));
  const own = "/recipes/" + recipe.id;
  await page.goto("/recipes/import-text");
  await page
    .getByLabel("Recipe YAML document")
    .fill(`version: 1\ntitle: 5\nnote: ${long}\n`);
  await button(page, "Validate preview").click();
  await expect(page.getByText(/Validation issues/)).toBeVisible();
  await look("import");
  await page.goto(own + "/export");
  await expect(button(page, "Copy")).toBeVisible();
  await look("export");
  await page.goto(own + "/convert");
  await button(page, "Preview prompt").click();
  await expect(page.getByLabel("Exact prompt")).toBeVisible();
  await look("prompt");
  await button(page, "Start conversion draft").click();
  await expect(button(page, "Mark passage")).toBeVisible();
  await look("draft");
  await page.goto(own + "/edit");
  await page.getByLabel("Connection source").selectOption({ index: 1 });
  await button(page, "Promote a group").click();
  await expect(page.getByLabel("New recipe title")).toBeVisible();
  await look("editor");
}

test("at every width, in both themes", async ({ page }) => {
  await register(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await eachTool(page, async () => {
    for (const viewport of [
      { width: 768, height: 1024 },
      SCREENS.desktop,
      SCREENS.phone,
    ]) {
      await page.setViewportSize(viewport);
      await expectNoSideways(page);
    }
    await expectReadable(page);
    await expectTouchable(page);
    expect(
      await page.evaluate(
        () =>
          document.getAnimations().filter((a) => a.playState === "running")
            .length,
      ),
    ).toBe(0);
    await large(page);
    await expectNoSideways(page);
    await page.setViewportSize(SCREENS.desktop);
  });
});

/** Exports a prompt, converts, edits an action, connects and imports, with one way to press. */
async function journey(page: Page, act: Act, tick: Act, menu = act) {
  const recipe = await seed(page, soup());
  await page.goto("/recipes/" + recipe.id);
  await recipeLoaded(page);
  await fromMenu(page, "Prompt exchange", menu);
  await act(button(page, "Preview prompt"));
  await tick(
    page.getByLabel("I read the free text and it holds nothing private"),
  );
  await act(button(page, "Export prompt"));
  await expect(page.getByText(/^Prompt exported\./)).toBeVisible();
  await act(button(page, "Start conversion draft"));
  await page.getByLabel("label", { exact: true }).first().fill("Brown");
  await act(button(page, "Save draft"));
  await expect(page.getByText("Draft saved.")).toBeVisible();
  await act(button(page, "Approve and save recipe"));
  await recipeLoaded(page);
  expect((await read(page, recipe)).document.engineering.actions[0].label).toBe(
    "Brown",
  );

  await page.goto(`/recipes/${recipe.id}/edit`);
  await page
    .getByLabel("Connection source")
    .selectOption({ label: "Move salt from Season" });
  await page.getByLabel("Connection target").selectOption({ index: 1 });
  await act(button(page, "Cancel connection"));
  await expect(
    page.getByRole("group", { name: "Proposed connection" }),
  ).toHaveCount(0);
  await act(button(page, "Promote a group"));
  await tick(page.getByLabel("Steps: Make the base"));
  await act(button(page, "Preview promotion"));
  await expect(region(page, "References to repair")).toContainText("salt");
  await expect(button(page, "Promote group")).toBeDisabled();

  await page.goto("/recipes/import-text");
  await page
    .getByLabel("Recipe YAML document")
    .fill(
      "version: 1\ntitle: Toast\ningredients: [bread]\nsteps: [Toast it.]\n",
    );
  await act(button(page, "Validate preview"));
  await act(button(page, "Approve import"));
  await expect(heading(page, "Toast")).toBeVisible();
}
test("by keyboard", async ({ page }) => {
  await register(page);
  await journey(
    page,
    (control) => press(page, control),
    async (control) => {
      await tabTo(page, control);
      await page.keyboard.press("Space");
    },
    pressEnter,
  );
});

test.describe("a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });

  test("by touch", async ({ page }) => {
    await register(page);
    await journey(page, tap, tap);
  });

  test("a diagram of twelve steps is edited to its end", async ({ page }) => {
    await register(page);
    const names = Array.from({ length: 12 }, (_, i) => "Work " + (i + 1));
    const recipe = await seed(page, {
      title: "Long soup " + randomUUID(),
      ingredients: [{ text: "salt" }],
      steps: names.map((text, i) => ({ id: "temp:" + i, text: text + "." })),
      engineering: {
        complete: false,
        totals: [],
        actions: names.map((label, i) => ({
          id: "a" + i,
          step_id: "temp:" + i,
          label,
        })),
      },
    });
    await page.goto(`/recipes/${recipe.id}/edit`);
    const editor = page.getByRole("group", { name: "Engineering actions" });
    const last = editor
      .getByRole("group", { name: "Work 12", exact: true })
      .first();
    await last.getByLabel("cue", { exact: true }).fill("It is thick");
    await last.getByLabel("Add input").selectOption({ label: "salt" });
    await expectNoSideways(page);
    await tap(button(page, "Save recipe"));
    await recipeLoaded(page);
    const { actions } = (await read(page, recipe)).document.engineering;
    expect(actions).toHaveLength(12);
    expect(actions[11]).toMatchObject({
      cue: "It is thick",
      inputs: [{ source: "ingredient" }],
    });
  });
});
