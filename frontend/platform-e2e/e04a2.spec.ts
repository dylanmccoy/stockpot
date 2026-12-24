import { expect, type Locator, type Page } from "@playwright/test";
import { test, openLibrary, tap } from "./fixtures";
import { recipeLoaded } from "./loaded";

const lasagna = {
  title: "Lasagna",
  outputs: [{ label: "Lasagna" }],
  instruction_groups: [
    { id: "temp:sauce", title: "Make the sauce" },
    { id: "temp:assemble", title: "Assemble" },
  ],
  ingredient_groups: [{ id: "temp:tin", title: "Sauce" }],
  ingredients: [{ text: "400 g tomatoes", group: "temp:tin" }],
  steps: [
    {
      id: "temp:simmer",
      text: "Simmer the tomatoes [S].",
      group: "temp:sauce",
    },
    {
      id: "temp:layer",
      text: "Layer the pasta with the sauce [S].",
      group: "temp:assemble",
    },
  ],
  engineering: {
    complete: false,
    totals: [],
    actions: [
      {
        id: "simmer",
        step_id: "temp:simmer",
        label: "Simmer",
        outputs: [
          {
            id: "sauce",
            label: "Sauce",
            quantity: "400",
            unit: "g",
            reference: "S",
          },
        ],
      },
      {
        id: "layer",
        step_id: "temp:layer",
        label: "Layer",
        inputs: [
          {
            source: "output",
            source_id: "sauce",
            quantity: "400",
            reference: "S",
          },
        ],
      },
    ],
  },
};

/** Saves the recipe the journey starts from. */
async function seed(page: Page) {
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const response = await page.request.post("/api/recipes", {
    headers: { Authorization: "Bearer " + token },
    data: { operation_id: crypto.randomUUID(), document: lasagna },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
}

/** Moves focus with Tab alone and checks that the focused control shows it. */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeEnabled();
  for (let i = 0; i < 300; i++) {
    if (
      await target.evaluate((node) => node === node.ownerDocument.activeElement)
    ) {
      expect(
        await target.evaluate((node) => getComputedStyle(node).outlineStyle),
      ).not.toBe("none");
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

async function tick(page: Page, target: Locator) {
  await tabTo(page, target);
  await page.keyboard.press("Space");
}

async function reopen(page: Page, title: string) {
  await page.reload();
  await openLibrary(page, (link) => enter(page, link));
  await enter(page, page.getByRole("button", { name: title, exact: true }));
}

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

test("a group becomes a linked recipe that survives a relabel and needs relinking in a copy", async ({
  signedInPage: page,
}) => {
  await seed(page);
  await reopen(page, "Lasagna");
  const links = page.getByRole("region", {
    name: "Outputs and linked recipes",
  });

  await enter(page, page.getByRole("button", { name: "Edit recipe" }));
  await tabTo(page, page.getByLabel("Title", { exact: true }));
  await page.keyboard.press("End");
  await page.keyboard.type(" bake");
  await expect(button(page, "Link a saved recipe")).toBeVisible();
  await enter(page, button(page, "Promote a group"));
  await tick(page, page.getByLabel("Ingredients: Sauce"));
  await tick(page, page.getByLabel("Steps: Make the sauce"));
  await enter(page, button(page, "Save changes and preview"));
  await expect(
    page.getByRole("region", { name: "References to repair" }),
  ).toContainText("Layer uses Sauce from the selected group.");
  await expect(button(page, "Promote group")).toBeDisabled();
  await enter(page, button(page, "Use the promoted output in Layer"));
  await expect(
    page.getByRole("region", { name: "Proposed recipe" }),
  ).toContainText("Simmer the tomatoes [S].");
  await expect(
    page.getByRole("region", { name: "In this recipe" }),
  ).toContainText("Layer takes 400 g of Sauce from Make the sauce");
  await enter(page, button(page, "Promote group"));
  await expect(
    page.getByText("Group promoted into a linked recipe.", { exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/recipes\/[^/]+$/);

  await reopen(page, "Lasagna bake");
  await expect(links).toContainText("400 g of Sauce");
  await expect(links).toContainText("Used by Layer");
  await enter(page, button(page, "Open Make the sauce"));
  await expect(
    page.getByRole("heading", { name: "Make the sauce", level: 2 }),
  ).toBeVisible();
  await expect(page.getByRole("article")).toContainText("400 g tomatoes");
  await expect(page.getByRole("article")).toContainText(
    "Simmer the tomatoes [S].",
  );

  await reopen(page, "Lasagna bake");
  await page.getByText("⋯ More recipe actions").click();
  await button(page, "Export YAML").click();
  const exported = await page.getByLabel("Exported YAML").inputValue();
  expect(exported).not.toContain("recipe_id");
  const relabelled = exported.replace(
    /(components:[\s\S]*?label: )Sauce/,
    "$1Filling",
  );
  expect(relabelled).not.toBe(exported);
  await button(page, "Close").click();
  await page.getByText("⋯ More recipe actions").click();
  await button(page, "Edit YAML / JSON").click();
  await page.getByLabel("Recipe YAML document").fill(relabelled);
  await button(page, "Validate preview").click();
  await button(page, "Approve save").click();
  await expect(links).toContainText("400 g of Filling");
  await reopen(page, "Lasagna bake");
  await expect(links).toContainText("400 g of Filling");
  await expect(links).not.toContainText("Needs relinking");
  await expect(button(page, "Open Make the sauce")).toBeVisible();

  await button(page, "Library").click();
  await page.getByText("⋯ Advanced import").click();
  await button(page, "Import YAML / JSON").click();
  await page.getByLabel("Recipe YAML document").fill(relabelled);
  await button(page, "Validate preview").click();
  await expect(
    page.getByText("Linked recipes to relink after saving: 1"),
  ).toBeVisible();
  await button(page, "Approve import").click();
  await expect(links).toContainText("400 g of Filling");
  await expect(links).toContainText("Needs relinking");
});

test.describe("on a touch phone", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });

  test("previews, repairs and promotes by tapping, then signs out clean", async ({
    signedInPage: page,
  }) => {
    await seed(page);
    await page.reload();
    await openLibrary(page, tap);
    await button(page, "Lasagna").tap();
    await recipeLoaded(page);
    await page.getByRole("button", { name: "Edit recipe" }).tap();
    await button(page, "Promote a group").tap();
    await page.getByLabel("Ingredients: Sauce").tap();
    await page.getByLabel("Steps: Make the sauce").tap();
    await button(page, "Preview promotion").tap();
    await button(page, "Use the promoted output in Layer").tap();
    await expect(
      page.getByRole("region", { name: "Proposed recipe" }),
    ).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);
    await button(page, "Promote group").tap();
    await expect(
      page.getByRole("region", { name: "Outputs and linked recipes" }),
    ).toContainText("400 g of Sauce");
    await recipeLoaded(page);

    await page.getByRole("button", { name: "Edit recipe" }).tap();
    await page.getByLabel("Title", { exact: true }).fill("Private draft");
    await button(page, "Promote a group").tap();
    await button(page, "Sign out").tap();
    await expect(page.getByLabel("Password")).toBeVisible();
    expect(
      await page.evaluate(() =>
        Object.keys(sessionStorage).filter((key) =>
          key.startsWith("stockpot.private-draft."),
        ),
      ),
    ).toEqual([]);
  });
});
