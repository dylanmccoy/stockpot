import { expect, type Locator, type Page } from "@playwright/test";
import { call } from "./dinners";
import {
  linksInEditor,
  register,
  test,
  openLibrary,
  tap,
  signOut,
} from "./fixtures";
import { expectFocusShown } from "./keyboard";
import { fromMenu, recipeLoaded } from "./loaded";

/** Saves a recipe as the signed-in user, for the parts of a journey that are not under test. */
async function seed(
  page: Page,
  document: object,
  recipe?: { id: string; revision_id: string },
) {
  const headers = {
    Authorization:
      "Bearer " +
      (await page.evaluate(() => sessionStorage.getItem("platform-token"))),
  };
  const data = {
    operation_id: crypto.randomUUID(),
    base_revision: recipe?.revision_id ?? null,
    document,
  };
  const response = recipe
    ? await page.request.put("/api/recipes/" + recipe.id, { data, headers })
    : await page.request.post("/api/recipes", { data, headers });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as {
    id: string;
    revision_id: string;
    document: { outputs?: Array<{ id: string }>; [field: string]: unknown };
  };
}

const lasagna = {
  title: "Lasagna",
  steps: [{ id: "temp:layer", text: "Layer the pasta." }],
  engineering: {
    complete: false,
    totals: [],
    actions: [{ id: "layer", step_id: "temp:layer", label: "Layer" }],
  },
};
const sauce = (step: string, amount: string) => ({
  title: "Tomato sauce",
  steps: [{ text: step }],
  outputs: [
    { id: "temp:red", label: "Red sauce", yield: { amount, unit: "g" } },
  ],
});

/** Moves focus with Tab alone and checks that the focused control shows it. */
async function tabTo(page: Page, target: Locator) {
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

async function enter(page: Page, target: Locator) {
  await tabTo(page, target);
  await page.keyboard.press("Enter");
}

async function type(page: Page, target: Locator, value: string) {
  await tabTo(page, target);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(value);
}

async function choose(page: Page, target: Locator, label: string) {
  await tabTo(page, target);
  await expect(target).toContainText(label);
  await page.keyboard.press("ArrowDown");
  await expect(target.locator("option:checked")).toContainText(label);
}

async function open(page: Page, title: string) {
  await page.reload();
  await openLibrary(page, (link) => enter(page, link));
  await enter(page, page.getByRole("button", { name: title, exact: true }));
  await expect(
    page.getByRole("heading", { name: title, level: 1 }),
  ).toBeVisible();
  await recipeLoaded(page);
}

const linksOf = (page: Page) =>
  page.getByRole("region", { name: "Outputs and linked recipes" });

test("a cook names an output and links it into another recipe, by keyboard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await register(page);
  await seed(page, lasagna);
  await seed(page, {
    title: "Tomato sauce",
    steps: [{ text: "Simmer briefly." }],
  });
  const save = page.getByRole("button", { name: "Save recipe" });
  const edit = () =>
    fromMenu(page, "Edit recipe", (control) => enter(page, control));
  const links = linksOf(page);

  await open(page, "Tomato sauce");
  await edit();
  await enter(page, linksInEditor(page));
  await enter(page, page.getByRole("button", { name: "Add output" }));
  await type(page, page.getByLabel("Output label"), "Red sauce");
  await type(page, page.getByLabel("Yield amount"), "400");
  await type(page, page.getByLabel("Yield unit"), "g");
  await enter(page, save);
  await expect(links).toContainText("Red sauce — 400 g");

  await open(page, "Lasagna");
  await edit();
  await enter(page, linksInEditor(page));
  await enter(page, page.getByRole("button", { name: "Link a saved recipe" }));
  await choose(page, page.getByLabel("Recipe to link"), "Tomato sauce");
  await choose(page, page.getByLabel("Output to use"), "Red sauce");
  await enter(page, page.getByRole("button", { name: "Add link" }));
  await type(page, page.getByLabel("Required amount"), "100");
  await type(page, page.getByLabel("Required unit"), "g");
  await choose(page, page.getByLabel("Consuming action"), "Layer");
  await enter(page, save);
  await expect(links).toContainText("100 g of Tomato sauce · Red sauce");
  await expect(links).toContainText("Used by Layer");
  await open(page, "Lasagna");
  await expect(links).toContainText("100 g of Tomato sauce · Red sauce");
  await expect(links).toContainText("Used by Layer");
  await expect(links).not.toContainText("Changed since last review");
});

test("a linked child output is reviewed again after the child changes, by keyboard", async ({
  page,
}) => {
  test.slow(); // It walks through five pages by Tab, which takes over 30 s on a busy machine.
  await page.setViewportSize({ width: 390, height: 844 });
  await register(page);
  const child = await seed(page, sauce("Simmer briefly.", "400"));
  // What the journey above saves.
  await seed(page, {
    ...lasagna,
    components: [
      {
        label: "Tomato sauce · Red sauce",
        recipe_id: child.id,
        revision_id: child.revision_id,
        output_id: child.document.outputs![0].id,
        amount: "100",
        unit: "g",
        action_id: "layer",
      },
    ],
  });
  const save = page.getByRole("button", { name: "Save recipe" });
  const edit = () =>
    fromMenu(page, "Edit recipe", (control) => enter(page, control));
  const links = linksOf(page);

  await open(page, "Lasagna");
  await expect(links).toContainText("Used by Layer");
  await enter(page, links.getByRole("button", { name: "Open Tomato sauce" }));
  await expect(
    page.getByRole("heading", { name: "Tomato sauce", level: 1 }),
  ).toBeVisible();
  await edit();
  await expect(page.getByText("Linked by Lasagna.")).toBeVisible();
  await type(
    page,
    page.getByRole("textbox", { name: "Step 1", exact: true }),
    "Simmer for an hour.",
  );
  await type(page, page.getByLabel("Yield amount"), "800");
  await enter(page, save);
  await expect(links).toContainText("Red sauce — 800 g");
  await open(page, "Tomato sauce");
  await expect(links).toContainText("Red sauce — 800 g");

  await open(page, "Lasagna");
  await expect(links).toContainText("Changed since last review");
  const before = page.getByRole("region", { name: "Last reviewed revision" });
  const after = page.getByRole("region", { name: "Current revision" });
  await expect(before).toContainText("Simmer briefly.");
  await expect(before).toContainText("400 g");
  await expect(after).toContainText("Simmer for an hour.");
  await expect(after).toContainText("800 g");
  // Both revisions are readable on a phone without sideways scrolling.
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);

  await edit();
  await enter(page, page.getByRole("button", { name: "Use current revision" }));
  await enter(page, save);
  await expect(links).not.toContainText("Changed since last review");
  await open(page, "Lasagna");
  await expect(links).toContainText("100 g of Tomato sauce · Red sauce");
  await expect(links).not.toContainText("Changed since last review");
});

test("the last linked recipe and the last output are removed and saved", async ({
  page,
}) => {
  await register(page);
  const child = await seed(page, sauce("Simmer briefly.", "400"));
  const parent = await seed(page, {
    ...lasagna,
    components: [
      {
        label: "Tomato sauce · Red sauce",
        recipe_id: child.id,
        revision_id: child.revision_id,
        output_id: child.document.outputs![0].id,
        amount: "100",
        unit: "g",
      },
    ],
  });
  for (const [{ id }, field, remove] of [
    [parent, "components", "Remove link"],
    [child, "outputs", "Remove output"],
  ] as const) {
    await page.goto("/recipes/" + id);
    await recipeLoaded(page);
    await expect(linksOf(page)).toContainText("Red sauce");
    await fromMenu(page, "Edit recipe");
    await page.getByRole("button", { name: remove }).click();
    await expect(page.getByRole("button", { name: remove })).toHaveCount(0);
    await page.getByRole("button", { name: "Save recipe" }).click();
    await expect(page).toHaveURL("/recipes/" + id);
    await page.reload();
    await recipeLoaded(page);
    await expect(linksOf(page)).toHaveCount(0);
    const saved = await call<{ number: number; document: object }>(
      page,
      "GET",
      "/recipes/" + id,
    );
    expect(saved).toMatchObject({ number: 2, document: { [field]: [] } });
  }
});

test.describe("on a touch phone", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });

  test("links and accepts by tapping, shows the saved state after reload, and clears drafts", async ({
    page,
  }) => {
    await register(page);
    await seed(page, lasagna);
    const child = await seed(page, sauce("Simmer briefly.", "400"));
    const links = linksOf(page);
    const reopen = async () => {
      await page.reload();
      await openLibrary(page, tap);
      await page.getByRole("button", { name: "Lasagna", exact: true }).tap();
      await expect(
        page.getByRole("heading", { name: "Lasagna", level: 1 }),
      ).toBeVisible();
      await recipeLoaded(page);
    };

    await reopen();
    await fromMenu(page, "Edit recipe", tap);
    await linksInEditor(page).tap();
    await page.getByRole("button", { name: "Link a saved recipe" }).tap();
    await page.getByLabel("Recipe to link").tap();
    await page
      .getByLabel("Recipe to link")
      .selectOption({ label: "Tomato sauce" });
    await page.getByLabel("Output to use").tap();
    await page
      .getByLabel("Output to use")
      .selectOption({ label: "Red sauce — 400 g" });
    await page.getByRole("button", { name: "Add link" }).tap();
    await page.getByLabel("Required amount").fill("100");
    // The review of the link loads above the save button.
    await expect(page.getByText("Linked method")).toBeVisible();
    await page.getByRole("button", { name: "Save recipe" }).tap();
    await expect(links).toContainText("100 g of Tomato sauce · Red sauce");

    await seed(
      page,
      { ...child.document, steps: [{ text: "Simmer for an hour." }] },
      child,
    );
    await reopen();
    await expect(links).toContainText("Changed since last review");
    await expect(
      page.getByRole("region", { name: "Last reviewed revision" }),
    ).toContainText("Simmer briefly.");
    await expect(
      page.getByRole("region", { name: "Current revision" }),
    ).toContainText("Simmer for an hour.");
    await fromMenu(page, "Edit recipe", tap);
    await page.getByRole("button", { name: "Use current revision" }).tap();
    await expect(page.getByText("Linked method")).toBeVisible();
    await page.getByRole("button", { name: "Save recipe" }).tap();
    await expect(links).not.toContainText("Changed since last review");

    await reopen();
    await expect(links).toContainText("100 g of Tomato sauce · Red sauce");
    await links.getByText("Linked method").tap();
    await expect(
      page.getByRole("region", { name: "Current revision" }),
    ).toContainText("Revision 2");
    await expect(links).not.toContainText("Changed since last review");

    const drafts = () =>
      page.evaluate(() =>
        Object.entries(sessionStorage)
          .filter(([key]) => key.startsWith("stockpot.private-draft."))
          .map(([, value]) => value)
          .join(),
      );
    await fromMenu(page, "Edit recipe", tap);
    await page.getByRole("button", { name: "Add output" }).tap();
    await page.getByLabel("Output label").fill("Unsaved tray");
    await expect.poll(drafts).toContain("Unsaved tray");
    expect(await drafts()).toContain("output_id");
    await signOut(page, tap);
    await expect(page.getByLabel("Password")).toBeVisible();
    expect(await drafts()).toBe("");
  });
});
