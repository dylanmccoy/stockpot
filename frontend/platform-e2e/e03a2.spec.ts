import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { apiUrl } from "./api-url";
import { pressEnter } from "./keyboard";
import { onEachDevice, openLibrary, devMode, signOut } from "./fixtures";
import { recipeLoaded } from "./loaded";

// Run with PLATFORM_TEST_PROVIDER=off to prove these journeys need no provider or worker.

const STEPS = ["Melt 60 g butter.", "Stir in the rest."];
const PASSWORD = "password123";

type Recipe = {
  id: string;
  revision_id: string;
  document: { ingredients: Array<{ id: string; text: string }> };
};

async function register(page: Page) {
  const username = "e03a2_" + randomUUID();
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await expect(page.getByRole("button", { name: "New recipe" })).toBeEnabled();
  await devMode(page);
  return username;
}

async function signIn(page: Page, username: string) {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(PASSWORD);
  await pressEnter(page.getByRole("button", { name: "Sign in" }));
  await expect(page.getByRole("button", { name: "New recipe" })).toBeEnabled();
}

async function api<T>(
  page: Page,
  path: string,
  method = "GET",
  data?: unknown,
): Promise<T> {
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const response = await page.request.fetch(apiUrl + "/api" + path, {
    method,
    data,
    headers: { Authorization: "Bearer " + token },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<T>;
}

const seed = (page: Page, title: string) =>
  api<Recipe>(page, "/recipes", "POST", {
    operation_id: randomUUID(),
    document: {
      title,
      ingredients: [{ text: "100 g butter" }],
      steps: STEPS.map((text) => ({ text })),
    },
  });

async function openRecipe(page: Page, title: string) {
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: title }));
  await recipeLoaded(page);
}

/** What a well-behaved outside tool returns: the exported recipe with a 60 g and remainder split. */
async function answer(page: Page, recipeId: string) {
  const exported = await api<{ content: string }>(
    page,
    `/recipes/${recipeId}/export?format=json`,
  );
  const document = JSON.parse(exported.content) as {
    ingredients: Array<{ id: string }>;
    steps: Array<{ id: string }>;
    engineering?: unknown;
  };
  const butter = document.ingredients[0].id;
  const [melt, stir] = document.steps.map((step) => step.id);
  document.engineering = {
    complete: true,
    totals: [{ ingredient_id: butter, quantity: "100", unit: "g" }],
    actions: [
      {
        id: "melt",
        step_id: melt,
        label: "Melt",
        outputs: [],
        inputs: [{ source: "ingredient", source_id: butter, quantity: "60" }],
      },
      {
        id: "stir",
        step_id: stir,
        label: "Stir",
        prerequisites: ["melt"],
        outputs: [],
        inputs: [{ source: "ingredient", source_id: butter, remainder: true }],
      },
    ],
  };
  return JSON.stringify(document);
}

/** Reach a control with Tab alone and confirm the focus ring can be seen. */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeEnabled();
  for (let i = 0; i < 300; i++) {
    if (await target.evaluate((element) => element === document.activeElement))
      break;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
  expect(
    await target.evaluate((element) => {
      const style = getComputedStyle(element);
      return (
        element.matches(":focus-visible") &&
        (style.outlineStyle !== "none" || style.boxShadow !== "none")
      );
    }),
  ).toBe(true);
}

/** One way of working the page: with the keyboard alone, or by tapping. */
function hands(page: Page, input: "keyboard" | "touch") {
  const press = async (target: Locator, key = "Enter") => {
    if (input === "touch") return target.tap();
    await tabTo(page, target);
    await page.keyboard.press(key);
  };
  const enter = async (target: Locator, text: string) => {
    if (input === "touch") {
      await target.tap();
      return target.fill(text);
    }
    await tabTo(page, target);
    await page.keyboard.press("Control+a");
    await page.keyboard.insertText(text);
  };
  const choose = async (target: Locator, index: number) => {
    if (input === "touch") {
      await target.tap();
      await target.selectOption({ index });
      return;
    }
    await tabTo(page, target);
    for (let i = 0; i < index; i++) await page.keyboard.press("ArrowDown");
  };
  return { press, enter, choose };
}

async function everyControlIsNamed(region: Locator) {
  for (const role of ["button", "textbox", "combobox", "checkbox"] as const) {
    for (const control of await region.getByRole(role).all())
      await expect(control).toHaveAccessibleName(/\S/);
  }
}

const fits = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );
const stored = (page: Page) =>
  page.evaluate(() => Object.values({ ...sessionStorage }).join());

test("prompt to recipe: paste, review, export, answer and approve", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const exports: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      /\/prompt-exchanges$/.test(request.url())
    )
      exports.push(request.url());
  });
  await register(page);
  // Pasted recipe text goes through the normal review and save first.
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page.getByLabel("Source format").selectOption("text/html");
  await page
    .getByLabel("Paste source")
    .fill(
      "<h1>Pasted butter</h1><h2>Ingredients</h2><ul><li>100 g butter</li></ul>" +
        "<h2>Directions</h2><ol><li>Melt 60 g butter.</li><li>Stir in the rest.</li></ol>",
    );
  await page.getByRole("button", { name: "Capture for review" }).click();
  await page.getByRole("button", { name: "Approve and save recipe" }).click();
  await expect(page.getByText("Status · approved")).toBeVisible();
  await page.getByRole("button", { name: "Back to library" }).click();
  await page.getByRole("button", { name: "Pasted butter" }).click();
  await page.getByRole("button", { name: "Convert to engineering" }).click();

  const panel = page.getByRole("region", { name: "Prompt exchange" });
  await expect(panel).toContainText("Destination: manual");
  await expect(panel).toContainText("Interchange v1 recipe in YAML or JSON");
  await page.evaluate(() => navigator.clipboard.writeText("untouched"));
  await panel.getByRole("button", { name: "Preview prompt" }).click();
  await expect(panel.getByLabel("Exact prompt")).toContainText("100 g butter");
  await expect(panel.getByRole("button", { name: "Copy prompt" })).toHaveCount(
    0,
  );
  await expect(
    panel.getByRole("button", { name: "Download prompt" }),
  ).toHaveCount(0);
  await expect(panel).toContainText(
    "Copy and download become available after you confirm and export.",
  );
  await panel.getByRole("button", { name: "Cancel export" }).click();
  await expect(panel.getByLabel("Exact prompt")).toHaveCount(0);
  expect(exports).toEqual([]);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "untouched",
  );

  await panel.getByRole("button", { name: "Preview prompt" }).click();
  const prompt = (await panel.getByLabel("Exact prompt").textContent())!;
  await panel
    .getByLabel("I read the free text and it holds nothing private")
    .check();
  await panel.getByRole("button", { name: "Export prompt" }).click();
  await panel.getByRole("button", { name: "Copy prompt" }).click();
  await expect(panel.getByRole("status")).toContainText("Prompt copied.");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    prompt,
  );
  const download = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Download prompt" }).click();
  expect(await readFile(await (await download).path(), "utf8")).toBe(prompt);

  const { recipes } = await api<{ recipes: Array<{ id: string }> }>(
    page,
    "/recipes",
  );
  const id = recipes[0].id;
  const response = await answer(page, id);
  // A broken answer names its path and keeps the text.
  await panel.getByLabel("Format").selectOption("json");
  const pasted = panel.getByLabel("Pasted response");
  await pasted.fill(response.replace('"complete":true', '"complete":"maybe"'));
  await panel.getByRole("button", { name: "Check response" }).click();
  await expect(panel.getByRole("alert")).toContainText("engineering.complete");
  await expect(panel).toContainText(
    "Check this response before opening a draft from it.",
  );
  await openRecipe(page, "Pasted butter");
  await page.getByRole("button", { name: "Convert to engineering" }).click();
  await expect(pasted).toHaveValue(/"complete":"maybe"/);

  await panel.getByLabel("Or upload a response file").setInputFiles({
    name: "answer.json",
    mimeType: "application/json",
    buffer: Buffer.from(response),
  });
  await panel.getByRole("button", { name: "Check response" }).click();
  await expect(panel).toContainText("The response is valid.");
  await panel.getByRole("button", { name: "Open draft" }).click();
  await expect(page.getByRole("region", { name: "Source" })).toContainText(
    "Melt 60 g butter.",
  );
  await expect(
    page.getByRole("region", { name: "Resolved amounts" }),
  ).toContainText("remainder 40 g");
  await expect(page.getByLabel("Response provenance")).toContainText(
    "engineering-exchange/1",
  );
  await page.getByRole("button", { name: "Approve and save recipe" }).click();
  await expect(page.getByText("Revision 2")).toBeVisible();

  await openRecipe(page, "Pasted butter");
  await page.getByRole("button", { name: "Convert to engineering" }).click();
  await page
    .getByRole("button", {
      name: /Revision 1 · approved · from a pasted response/,
    })
    .click();
  await expect(page.getByText("Draft approved · read only")).toBeVisible();
  await expect(page.getByLabel("Response provenance")).toContainText(
    "engineering-exchange/1",
  );
});

test("an exported prompt is discarded, then its recipe is removed", async ({
  page,
}) => {
  await register(page);
  await seed(page, "Unanswered butter");
  await openRecipe(page, "Unanswered butter");
  await page.getByRole("button", { name: "Convert to engineering" }).click();
  const panel = page.getByRole("region", { name: "Prompt exchange" });
  const discard = panel.getByRole("button", {
    name: "Discard this exported prompt",
  });
  // A second export hides the first until it is discarded.
  for (let i = 0; i < 2; i++) {
    await panel.getByRole("button", { name: "Preview prompt" }).click();
    await panel
      .getByLabel("I read the free text and it holds nothing private")
      .check();
    await panel.getByRole("button", { name: "Export prompt" }).click();
    await expect(panel.getByRole("status")).toContainText("Prompt exported.");
  }
  await panel.getByLabel("Pasted response").fill("title: half an answer");
  page.once("dialog", (dialog) => void dialog.accept());
  await pressEnter(discard);
  await expect(panel.getByRole("status")).toHaveText(
    "Exported prompt discarded. An earlier unfinished one is shown below.",
  );
  await expect(panel.getByRole("status")).toBeFocused();
  await expect(panel.getByLabel("Pasted response")).toHaveValue("");
  await expect.poll(() => stored(page)).not.toContain("half an answer");

  // Removal is refused while the first one is unfinished, and says what to do.
  await openRecipe(page, "Unanswered butter");
  const archive = async () => {
    await page.getByRole("button", { name: "History and lifecycle" }).click();
    await page.getByRole("button", { name: "Archive recipe" }).click();
    await page.getByRole("button", { name: "Confirm archive" }).click();
    await expect(
      page.getByRole("button", { name: "Convert to engineering" }),
    ).toBeDisabled();
    await page.getByRole("button", { name: "History and lifecycle" }).click();
    await page
      .getByRole("button", { name: "Preview permanent removal" })
      .click();
  };
  await archive();
  await expect(
    page.getByText("Unfinished prompt exchanges block removal (1)."),
  ).toContainText("Unarchive the recipe");
  await page.getByRole("button", { name: "Unarchive recipe" }).click();
  await page.getByRole("button", { name: "Convert to engineering" }).click();
  await pressEnter(discard);
  await expect(panel.getByRole("status")).toHaveText(
    "Exported prompt discarded.",
  );
  await expect(discard).toHaveCount(0);

  await openRecipe(page, "Unanswered butter");
  await archive();
  await expect(
    page.getByText("Its finished prompt exchanges are removed with it (2)."),
  ).toBeVisible();
  await page.getByLabel("Confirm permanent removal").check();
  await page.getByRole("button", { name: "Remove permanently" }).click();
  await expect(
    page.getByRole("heading", { name: "Recipes", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Unanswered butter" }),
  ).toHaveCount(0);
});

test("two devices share the saved response and keep unsaved corrections", async ({
  page,
  browser,
}) => {
  const username = await register(page);
  const recipe = await seed(page, "Shared butter");
  await openRecipe(page, "Shared butter");
  await page.getByRole("button", { name: "Convert to engineering" }).click();
  await page
    .getByLabel("Instructions for the tool (optional)")
    .fill("Private device note");
  await expect.poll(() => stored(page)).toContain("Private device note");
  await page.getByRole("button", { name: "Preview prompt" }).click();
  await page
    .getByLabel("I read the free text and it holds nothing private")
    .check();
  await page.getByRole("button", { name: "Export prompt" }).click();
  await page.getByLabel("Format").selectOption("json");
  await page.getByLabel("Pasted response").fill(await answer(page, recipe.id));
  await page.getByRole("button", { name: "Check response" }).click();
  await expect(page.getByText("The response is valid.")).toBeVisible();

  const context = await browser.newContext();
  const other = await context.newPage();
  await signIn(other, username);
  await pressEnter(other.getByRole("button", { name: "Shared butter" }));
  await other.getByRole("button", { name: "Convert to engineering" }).click();
  await expect(other.getByLabel("Pasted response")).toHaveValue(
    /"engineering"/,
  );
  await other.getByRole("button", { name: "Open draft" }).click();
  await expect(other.getByRole("region", { name: "Source" })).toBeVisible();

  // The first device can no longer open a second review of the same exchange.
  await page.getByRole("button", { name: "Open draft" }).click();
  await expect(
    page.getByRole("region", { name: "Prompt exchange" }).getByRole("alert"),
  ).toBeVisible();
  await openRecipe(page, "Shared butter");
  await page.getByRole("button", { name: "Convert to engineering" }).click();
  await page
    .getByLabel("label", { exact: true })
    .first()
    .fill("Melt on the first device");

  await other
    .getByLabel("label", { exact: true })
    .nth(1)
    .fill("Stir on the second device");
  await other.getByRole("button", { name: "Save draft" }).click();
  await expect(other.getByText("Draft saved.")).toBeVisible();
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(
    page.getByRole("group", { name: "Draft changed elsewhere" }),
  ).toBeVisible();
  await openRecipe(page, "Shared butter");
  await page.getByRole("button", { name: "Convert to engineering" }).click();
  await expect(page.getByLabel("label", { exact: true }).first()).toHaveValue(
    "Melt on the first device",
  );
  await expect.poll(() => stored(page)).toContain("Melt on the first device");

  await signOut(page);
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(await stored(page)).not.toContain("Melt on the first device");
  expect(await stored(page)).not.toContain("Private device note");
  await context.close();
});

test("relink warnings name both uses before approval and after reload", async ({
  page,
}) => {
  await register(page);
  const content = JSON.stringify({
    version: 1,
    title: "Linked pie",
    steps: [{ text: "Bake." }],
    components: ["Sauce", "Dough"].map((label) => ({
      label,
      amount: "100",
      unit: "g",
    })),
  });
  const recipe = await api<Recipe>(page, "/interchange/import", "POST", {
    operation_id: randomUUID(),
    format: "json",
    content,
  });
  await openRecipe(page, "Linked pie");
  await page.getByRole("button", { name: "Convert to engineering" }).click();
  await page.getByRole("button", { name: "Preview prompt" }).click();
  await page
    .getByLabel("I read the free text and it holds nothing private")
    .check();
  await page.getByRole("button", { name: "Export prompt" }).click();
  const exported = await api<{ content: string }>(
    page,
    `/recipes/${recipe.id}/export?format=json`,
  );
  await page.getByLabel("Format").selectOption("json");
  await page.getByLabel("Pasted response").fill(exported.content);
  await page.getByRole("button", { name: "Check response" }).click();
  const warnings = page.getByRole("region", { name: "Links to repair" });
  await expect(warnings).toContainText("Sauce needs relinking.");
  await expect(warnings).toContainText("Dough needs relinking.");
  await page.getByRole("button", { name: "Open draft" }).click();
  await expect(warnings).toContainText("Sauce needs relinking.");
  await openRecipe(page, "Linked pie");
  await page.getByRole("button", { name: "Convert to engineering" }).click();
  await expect(warnings).toContainText("Sauce needs relinking.");
  await expect(warnings).toContainText("Dough needs relinking.");
});

/** Opens a draft from a pasted answer. The first journey below does this by keyboard and by touch. */
async function openDraft(page: Page) {
  await register(page);
  const recipe = await seed(page, "Stale butter");
  await openRecipe(page, "Stale butter");
  await page.getByRole("button", { name: "Convert to engineering" }).click();
  const panel = page.getByRole("region", { name: "Prompt exchange" });
  await panel.getByRole("button", { name: "Preview prompt" }).click();
  await panel
    .getByLabel("I read the free text and it holds nothing private")
    .check();
  await panel.getByRole("button", { name: "Export prompt" }).click();
  await panel.getByLabel("Format").selectOption("json");
  await panel.getByLabel("Pasted response").fill(await answer(page, recipe.id));
  await panel.getByRole("button", { name: "Check response" }).click();
  await panel.getByRole("button", { name: "Open draft" }).click();
  await expect(
    page.getByRole("region", { name: "Resolved amounts" }),
  ).toContainText("remainder 40 g");
  return recipe;
}

/** Someone else changes the butter while this review is open. */
async function changeButter(page: Page, recipe: Recipe) {
  const butter = recipe.document.ingredients[0];
  await api(page, "/recipes/" + recipe.id, "PUT", {
    operation_id: randomUUID(),
    base_revision: recipe.revision_id,
    document: {
      ...recipe.document,
      ingredients: [{ ...butter, text: "80 g butter" }],
    },
  });
}

/** A draft carried to the changed recipe, by clicks. The second journey below does this by keyboard and by touch. */
async function transferDraft(page: Page) {
  await changeButter(page, await openDraft(page));
  await page.getByRole("button", { name: "Approve and save recipe" }).click();
  await page
    .getByRole("button", { name: "Compare with latest revision" })
    .click();
  await page.getByRole("button", { name: "Transfer to a new draft" }).click();
  await expect(page.getByText("Draft · saved version 1")).toBeVisible();
}

// One journey in four tests, since a walk to every control by Tab takes long.
for (const input of ["keyboard", "touch"] as const) {
  onEachDevice(() => {
    const name = "by " + input;

    test(`${name}: copy a prompt and paste an answer`, async ({
      page,
      context,
    }, testInfo) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      const { press, enter, choose } = hands(page, input);
      await register(page);
      const recipe = await seed(page, "Stale butter");
      await openRecipe(page, "Stale butter");
      await press(page.getByRole("button", { name: "Convert to engineering" }));

      const panel = page.getByRole("region", { name: "Prompt exchange" });
      await press(panel.getByRole("button", { name: "Preview prompt" }));
      const prompt = (await panel.getByLabel("Exact prompt").textContent())!;
      await expect(
        panel.getByRole("button", { name: "Export prompt" }),
      ).toBeDisabled();
      await press(
        panel.getByLabel("I read the free text and it holds nothing private"),
        "Space",
      );
      await press(panel.getByRole("button", { name: "Export prompt" }));
      await press(panel.getByRole("button", { name: "Copy prompt" }));
      await expect(panel.getByRole("status")).toContainText("Prompt copied.");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        prompt,
      );
      await choose(panel.getByLabel("Format"), 1);
      await enter(
        panel.getByLabel("Pasted response"),
        await answer(page, recipe.id),
      );
      await press(panel.getByRole("button", { name: "Check response" }));
      await expect(panel).toContainText("The response is valid.");
      await everyControlIsNamed(panel);
      expect(await fits(page)).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`exchange-${input}.png`),
        fullPage: true,
      });
      await press(panel.getByRole("button", { name: "Open draft" }));
      await expect(
        page.getByRole("region", { name: "Resolved amounts" }),
      ).toContainText("remainder 40 g");
    });

    test(`${name}: compare with a newer revision and transfer the draft`, async ({
      page,
    }, testInfo) => {
      const { press } = hands(page, input);
      await changeButter(page, await openDraft(page));
      await press(
        page.getByRole("button", { name: "Approve and save recipe" }),
      );
      await expect(page.getByText(/so it cannot be approved/)).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Approve and save recipe" }),
      ).toBeDisabled();
      await expect(
        page.getByText("Approval unavailable: The recipe changed"),
      ).toBeVisible();

      await press(
        page.getByRole("button", { name: "Compare with latest revision" }),
      );
      const transfer = page.getByRole("region", {
        name: "Carry corrections to the latest revision",
      });
      await expect(
        transfer.getByRole("region", { name: "Pinned source" }),
      ).toContainText("100 g butter");
      await expect(
        transfer.getByRole("region", { name: "Latest revision" }),
      ).toContainText("80 g butter");
      await expect(transfer).toContainText("Conflict · ");
      await everyControlIsNamed(transfer);
      expect(await fits(page)).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`compare-${input}.png`),
        fullPage: true,
      });
      await press(transfer.getByRole("button", { name: "Keep this draft" }));
      await expect(transfer).toHaveCount(0);
      await press(
        page.getByRole("button", { name: "Compare with latest revision" }),
      );
      await press(
        transfer.getByRole("button", { name: "Transfer to a new draft" }),
      );
      await expect(page.getByText("Draft · saved version 1")).toBeVisible();
    });

    test(`${name}: the original review stays readable beside the transferred draft`, async ({
      page,
    }) => {
      const { press } = hands(page, input);
      await transferDraft(page);
      const reviews = page.getByRole("navigation", {
        name: "Conversion drafts of this recipe",
      });
      await everyControlIsNamed(reviews);
      await press(
        page.getByRole("button", { name: "Open the original draft" }),
      );
      await expect(page.getByRole("region", { name: "Source" })).toContainText(
        "100 g butter",
      );
      await press(
        reviews.getByRole("button", { name: /carried from revision 1/ }),
      );
      await expect(page.getByRole("region", { name: "Source" })).toContainText(
        "80 g butter",
      );
    });

    test(`${name}: repair a transferred draft and approve it`, async ({
      page,
    }, testInfo) => {
      const { press, enter } = hands(page, input);
      await transferDraft(page);
      const conflicts = page.getByRole("region", { name: "Conflicts" });
      await expect(conflicts).toContainText("Conflict · ");
      await press(conflicts.getByRole("button", { name: /^Put back / }));
      await expect(conflicts).toContainText("Marked repaired.");
      await enter(page.getByLabel("quantity", { exact: true }), "80");
      await press(page.getByLabel("Complete graph"), "Space");
      await press(page.getByRole("button", { name: "Save draft" }));
      await expect(
        page.getByRole("region", { name: "Resolved amounts" }),
      ).toContainText("remainder 20 g");
      expect(await fits(page)).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`conflict-${input}.png`),
        fullPage: true,
      });
      await press(
        page.getByRole("button", { name: "Approve and save recipe" }),
      );
      await expect(page.getByText("Revision 3")).toBeVisible();
    });
  }, input === "touch");
}
