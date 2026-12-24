import { expect, type Locator, type Page } from "@playwright/test";
import { register, test } from "./fixtures";
import { pressEnter } from "./keyboard";
import { recipeLoaded } from "./loaded";

type Seeded = {
  id: string;
  revision_id: string;
  document: { outputs?: Array<{ id: string }>; [field: string]: unknown };
};

/** Calls the API as the signed-in user, for the parts of a journey that are not under test. */
async function call(page: Page, method: string, path: string, body: object) {
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const response = await page.request.fetch("/api" + path, {
    method,
    data: { operation_id: crypto.randomUUID(), ...body },
    headers: { Authorization: "Bearer " + token },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json()) as Seeded;
}

const seed = (page: Page, document: object) =>
  call(page, "POST", "/recipes", { document });

const line = (amount: string, unit: string, food: string) => ({
  text: amount + " " + unit + " " + food,
  interpretation: {
    requirements: [{ choices: [{ food, amount: { value: amount, unit } }] }],
  },
});

const sauceDocument = {
  title: "Sauce",
  ingredients: [
    { id: "temp:tomatoes", ...line("200", "g", "tomatoes") },
    { id: "temp:leaf", ...line("1", "unit", "bay leaf") },
  ],
  steps: [{ id: "temp:stir", text: "Stir until smooth." }],
  outputs: [
    { id: "temp:red", label: "Red sauce", yield: { amount: "400", unit: "g" } },
  ],
  engineering: {
    complete: true,
    totals: [{ ingredient_id: "temp:leaf", quantity: "1", unit: "unit" }],
    actions: [
      {
        id: "mix",
        step_id: "temp:stir",
        label: "Stir",
        inputs: [
          { source: "ingredient", source_id: "temp:tomatoes" },
          {
            source: "ingredient",
            source_id: "temp:leaf",
            quantity: "1",
            scale_mode: "fixed",
          },
        ],
      },
    ],
  },
};

const linkTo = (
  child: Seeded,
  label: string,
  amount: string,
  unit: string,
) => ({
  label,
  recipe_id: child.id,
  revision_id: child.revision_id,
  output_id: child.document.outputs![0].id,
  amount,
  unit,
});

/** Sauce twice: 120 g directly and 0.08 kg inside a pie. */
async function dinner(page: Page) {
  const sauce = await seed(page, sauceDocument);
  const pie = await seed(page, {
    title: "Pie",
    ingredients: [line("250", "g", "flour")],
    outputs: [{ label: "Pie", yield: { amount: "1", unit: "unit" } }],
    components: [linkTo(sauce, "Filling", "0.08", "kg")],
  });
  await seed(page, {
    title: "Dinner",
    components: [
      linkTo(sauce, "Left", "120", "g"),
      linkTo(pie, "Pie", "1", "unit"),
    ],
  });
  return sauce;
}

const reyield = (page: Page, sauce: Seeded, amount: string) => {
  const document = structuredClone(sauce.document) as {
    outputs: Array<{ yield: { amount: string } }>;
  };
  document.outputs[0].yield.amount = amount;
  return call(page, "PUT", "/recipes/" + sauce.id, {
    base_revision: sauce.revision_id,
    document,
  });
};

/**
 * Moves focus with Tab alone, or Shift+Tab to a control further up, and checks that the
 * focused control shows it. Going round the whole page instead takes over 80 presses.
 */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeEnabled();
  for (let i = 0; i < 300; i++) {
    const key = await target.evaluate((node) => {
      const focused = node.ownerDocument.activeElement;
      if (node === focused) return null;
      return focused &&
        node.compareDocumentPosition(focused) & Node.DOCUMENT_POSITION_FOLLOWING
        ? "Shift+Tab"
        : "Tab";
    });
    if (!key) {
      expect(
        await target.evaluate((node) => getComputedStyle(node).outlineStyle),
      ).not.toBe("none");
      return;
    }
    await page.keyboard.press(key);
  }
  throw new Error("Tab never reached " + target.toString());
}

async function enter(page: Page, target: Locator) {
  await tabTo(page, target);
  await pressEnter(target);
}

async function openPlan(page: Page, press: (target: Locator) => Promise<void>) {
  await page.reload();
  await press(page.getByRole("button", { name: "Load library" }));
  await press(page.getByRole("button", { name: "Dinner", exact: true }));
  await recipeLoaded(page);
  await press(page.getByRole("button", { name: "Open cooking plan" }));
  await expect(linked(page)).toBeVisible();
}

const linked = (page: Page) =>
  page.getByRole("region", { name: "Linked recipes", exact: true });
const shared = (page: Page) =>
  page.getByRole("group", { name: "Sauce batch for Sauce, Pie › Sauce" });
const phoneWidth = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth);

test("a changed sauce is approved, saved and reopened by keyboard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await register(page);
  const sauce = await dinner(page);
  const press = (target: Locator) => enter(page, target);
  const links = linked(page);
  await openPlan(page, press);
  await expect(shared(page)).toContainText(
    "200 g · Scale 1/2 of a 400 g batch",
  );
  await expect(shared(page)).toContainText("100 g tomatoes");
  await expect(shared(page)).toContainText(
    "1 unit bay leaf · Set by the recipe",
  );

  await reyield(page, sauce, "200");
  await openPlan(page, press);
  await expect(
    links.getByText("Not expanded · Changed since last review"),
  ).toHaveCount(2);
  await expect(links.getByText("Red sauce — 400 g")).toHaveCount(2);
  await expect(links.getByText("Red sauce — 200 g")).toHaveCount(2);
  await expect(shared(page)).toHaveCount(0);
  await press(
    links.getByRole("button", {
      name: "Keep reviewed revision for Sauce",
      exact: true,
    }),
  );
  await expect(
    page.getByText(
      "Kept the reviewed revision for Sauce. It stays unexpanded.",
    ),
  ).toBeVisible();
  await press(
    links.getByRole("button", {
      name: "Use current revision for Sauce",
      exact: true,
    }),
  );
  await expect(
    links.getByText("Not expanded · Changed since last review"),
  ).toHaveCount(1);
  await press(
    links.getByRole("button", { name: "Use current revision for Pie › Sauce" }),
  );
  await expect(shared(page)).toContainText("200 g · Scale 1 of a 200 g batch");
  await expect(shared(page)).toContainText("200 g tomatoes");
  const separate = links.getByLabel("Make a separate batch for Sauce", {
    exact: true,
  });
  await tabTo(page, separate);
  await page.keyboard.press("Space");
  await expect(
    page.getByRole("group", { name: "Sauce batch for Pie › Sauce" }),
  ).toContainText("80 g");
  await tabTo(page, separate);
  await page.keyboard.press("Space");
  await expect(shared(page)).toContainText("200 g tomatoes");
  await press(page.getByRole("button", { name: "Save cooking plan" }));
  await expect(page.getByText("Cooking plan saved.")).toBeVisible();

  await openPlan(page, press);
  await expect(page.getByText("Saved plan", { exact: true })).toBeVisible();
  await expect(shared(page)).toContainText("200 g tomatoes");
  expect(await phoneWidth(page)).toBeLessThanOrEqual(390);
});

test("archiving an approved sauce blocks its saved plan by keyboard, until it is unarchived", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await register(page);
  const sauce = await dinner(page);
  const newer = await reyield(page, sauce, "200");
  const press = (target: Locator) => enter(page, target);
  const links = linked(page);
  // The test above approves by keyboard.
  await openPlan(page, (target) => target.click());
  for (const use of ["Sauce", "Pie › Sauce"])
    await links
      .getByRole("button", {
        name: "Use current revision for " + use,
        exact: true,
      })
      .click();
  await expect(shared(page)).toContainText("200 g tomatoes");
  await page.getByRole("button", { name: "Save cooking plan" }).click();
  await expect(page.getByText("Cooking plan saved.")).toBeVisible();

  await call(page, "POST", "/recipes/" + sauce.id + "/archive", {
    base_revision: newer.revision_id,
  });
  await openPlan(page, press);
  await expect(
    links.getByText("Not expanded · Linked recipe is archived"),
  ).toHaveCount(2);
  await expect(shared(page)).toHaveCount(0);
  // The reviewed method stays readable from the recipe that links it.
  const method = page.getByRole("region", {
    name: "Outputs and linked recipes",
  });
  await method.getByText("Linked method").first().click();
  await expect(method).toContainText("Stir until smooth.");

  await call(page, "POST", "/recipes/" + sauce.id + "/unarchive", {
    base_revision: newer.revision_id,
  });
  await openPlan(page, press);
  await expect(shared(page)).toContainText("200 g tomatoes");
});

test("the cook's own factor replaces the recipe's by keyboard, until they return to its scaling", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await register(page);
  await dinner(page);
  const press = (target: Locator) => enter(page, target);
  await openPlan(page, press);
  const leaf = shared(page)
    .getByRole("listitem")
    .filter({ hasText: "bay leaf" });
  const scaling = leaf.getByLabel("Scaling for bay leaf");
  await tabTo(page, scaling);
  await scaling.selectOption("custom");
  await tabTo(page, leaf.getByLabel("Custom multiplier for bay leaf"));
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("5");
  await press(page.getByRole("button", { name: "Preview plan" }));
  await expect(leaf).toContainText("5 unit bay leaf");
  await expect(leaf).not.toContainText("Set by the recipe");
  expect(await phoneWidth(page)).toBeLessThanOrEqual(390);
  await press(page.getByRole("button", { name: "Save cooking plan" }));
  await expect(page.getByText("Cooking plan saved.")).toBeVisible();
  await openPlan(page, press);
  await expect(leaf).toContainText("5 unit bay leaf");
  await scaling.selectOption("normal");
  await press(page.getByRole("button", { name: "Preview plan" }));
  await expect(leaf).toContainText("1 unit bay leaf · Set by the recipe");
});

test.describe("on a touch phone", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });

  test("approves, separates and saves by tapping, and signing out drops the draft", async ({
    page,
  }) => {
    await register(page);
    const sauce = await dinner(page);
    await reyield(page, sauce, "200");
    const tap = (target: Locator) => target.tap();
    const links = linked(page);
    await openPlan(page, tap);

    await links
      .getByRole("button", {
        name: "Use current revision for Sauce",
        exact: true,
      })
      .tap();
    await expect(
      page.getByText("Preview updated. Save to keep these choices."),
    ).toBeVisible();
    await links
      .getByRole("button", { name: "Use current revision for Pie › Sauce" })
      .tap();
    await links
      .getByLabel("Make a separate batch for Sauce", { exact: true })
      .tap();
    await expect(
      page.getByRole("group", { name: "Sauce batch for Sauce", exact: true }),
    ).toContainText("1 unit bay leaf");
    await expect(
      page.getByRole("group", { name: "Sauce batch for Pie › Sauce" }),
    ).toContainText("80 g tomatoes");
    await page.getByRole("button", { name: "Save cooking plan" }).tap();
    await expect(page.getByText("Cooking plan saved.")).toBeVisible();
    expect(await phoneWidth(page)).toBeLessThanOrEqual(390);

    await openPlan(page, tap);
    await expect(
      links.getByLabel("Make a separate batch for Sauce", { exact: true }),
    ).toBeChecked();
    await links
      .getByLabel("Measurement context for Sauce (optional)", { exact: true })
      .fill("warm");
    await expect
      .poll(() => page.evaluate(() => JSON.stringify(sessionStorage)))
      .toContain("measurement_context");
    await page.getByRole("button", { name: "Sign out" }).tap();
    await expect(page.getByLabel("Username")).toBeVisible();
    expect(
      await page.evaluate(() => JSON.stringify(sessionStorage)),
    ).not.toContain("measurement_context");
  });
});
