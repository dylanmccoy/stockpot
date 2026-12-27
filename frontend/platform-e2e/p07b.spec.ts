import { randomUUID } from "node:crypto";
import {
  expect,
  type Locator,
  type Page,
  type PlaywrightTestArgs,
} from "@playwright/test";
import {
  openRarer,
  SCREENS,
  register,
  test,
  openLibrary,
  signOut,
} from "./fixtures";
import { openNewest, openTools, saveImport } from "./imports";
import { pressEnter } from "./keyboard";
import { fromMenu, recipeLoaded } from "./loaded";

const POLICY = process.env.PLATFORM_TEST_VERIFICATION || "always";

// Each journey captures its own page, so the fixture server treats it as unseen.
const source = (title: string, ingredients: string[], after = "") =>
  `<h1>${title}</h1><h2>Ingredients</h2><ul>${ingredients
    .map((line) => `<li>${line}</li>`)
    .join("")}</ul><h2>Steps</h2><ol><li>Whisk</li></ol>${after}`;

async function openImports(page: Page) {
  await register(page);
  await page.getByRole("button", { name: "Import recipe" }).click();
}

async function capture(page: Page, html: string) {
  await page.getByLabel("Source format").selectOption("text/html");
  await page.getByLabel("Paste source").fill(html);
  await page.getByRole("button", { name: "Capture for review" }).click();
  await openTools(page);
}

async function reopenImport(page: Page) {
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: "Import recipe" }).click();
  await openNewest(page);
  await openTools(page);
}

async function openRecipe(page: Page, title: string) {
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: title, exact: true }).click();
  await recipeLoaded(page);
}

/** Approve the open review, then correct its first ingredient in the household's recipe. */
async function saveAndCorrect(page: Page, title: string) {
  await saveImport(page);
  await openRecipe(page, title);
  await fromMenu(page, "Edit recipe");
  await page.getByLabel("Ingredient 1").fill("25 g sugar");
  await openRarer(page);
  await page.getByLabel("Revision reason").fill("Household sugar");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByText("25 g sugar")).toBeVisible();
  await recipeLoaded(page);
  await fromMenu(page, "Check the web page again");
}

const noSidewaysScroll = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );

const checkRegion = (page: Page) =>
  page.getByRole("region", { name: "Local AI check" });

test.describe("with automatic checks", () => {
  test.skip(POLICY !== "always", "Needs the default verification policy.");

  const regenerate = async ({ page }: PlaywrightTestArgs) => {
    const title = "Glaze " + randomUUID();
    await openImports(page);
    await capture(page, source(title, ["20 g sugar"]));
    await saveAndCorrect(page, title);

    await page
      .getByRole("button", { name: "Preview extraction regeneration" })
      .click();
    const confirm = page.getByRole("region", {
      name: "Regenerate extraction",
    });
    await expect(confirm).toContainText("Input digest");
    await expect(confirm).toContainText("20 g sugar");
    await expect(confirm).toContainText("Nothing is fetched or sent");
    await confirm
      .getByRole("button", { name: "Regenerate extraction" })
      .click();

    const review = page.getByRole("form", { name: "Regenerated extraction" });
    await expect(review.locator("thead th")).toHaveText([
      "Field",
      "Status",
      "Previous",
      "Proposed",
      "Household",
      "Use",
    ]);
    const row = review.getByRole("row", { name: /Ingredients/ });
    // A phone hides the column names and shows each cell's own label.
    for (const [index, label, sugar] of [
      [1, "Previous", "20 g sugar"],
      [2, "Proposed", "30 g sugar"],
      [3, "Household", "25 g sugar"],
    ] as const) {
      const cell = row.getByRole("cell").nth(index);
      await expect(cell).toHaveText(sugar);
      await expect(cell).toHaveAttribute("data-label", label);
    }
    await page.screenshot({
      path: `shots/p07b-merge-${page.viewportSize()!.width}.png`,
      fullPage: true,
    });

    await openRecipe(page, title);
    await fromMenu(page, "Check the web page again");
    await expect(review).toContainText("30 g sugar");
    const apply = review.getByRole("button", {
      name: "Apply regenerated fields",
    });
    await expect(apply).toBeDisabled();
    await review
      .getByRole("radio", { name: "Keep household Ingredients" })
      .check();
    await apply.click();
    await expect(review).toHaveCount(0);
    await openRecipe(page, title);
    await expect(
      page.getByRole("button", { name: "25 g sugar" }),
    ).toBeVisible();
    await expect(page.getByText("30 g sugar")).toHaveCount(0);
  };
  for (const [screen, viewport] of Object.entries(SCREENS))
    test.describe(screen, () => {
      test.use({ viewport });
      test("regenerate and merge", regenerate);
    });

  const checkAndNote = async ({ page }: PlaywrightTestArgs) => {
    await openImports(page);
    await capture(
      page,
      source(
        "Dough " + randomUUID(),
        ["20 g flour", "DIFFER 2 g salt"],
        "<h2>Notes</h2><p>Dough keeps two days.</p>",
      ),
    );
    const check = checkRegion(page);
    const table = check.getByRole("table", { name: "Conflicting selections" });
    await expect(table).toContainText("DIFFER 2 g salt (only here)", {
      timeout: 15_000,
    });
    await expect(
      check.getByText(/requests already queued stay queued/),
    ).toContainText("Cancel them first");

    const draft = () =>
      page.getByRole("button", { name: /^Edit/ }).allTextContents();
    const before = await draft();
    const core = check.getByText(/^Core check limits:/);
    const attempts = /attempts 1 of \d+ /;
    await expect(core).toHaveText(attempts);
    await check.getByRole("button", { name: "Get supplemental notes" }).click();
    const notes = check.getByRole("region", { name: "Supplemental notes" });
    await expect(notes).toContainText("Dough keeps two days.", {
      timeout: 15_000,
    });
    expect(await draft()).toEqual(before);

    await notes
      .getByRole("button", { name: "Preview notes regeneration" })
      .click();
    const confirm = notes.getByRole("region", { name: "Regenerate notes" });
    await expect(confirm).toContainText("Dough keeps two days.");
    await expect(confirm).toContainText("local AI queue on this computer");
    await confirm.getByRole("button", { name: "Regenerate notes" }).click();
    // One core call, one notes call and this one.
    await expect(notes).toContainText("calls 3 of 100", { timeout: 15_000 });
    await expect(notes).toContainText("Notes: Check complete.", {
      timeout: 15_000,
    });
    await expect(table).toContainText("DIFFER 2 g salt (only here)");
    // Two requests for notes later, the core check still has its one attempt.
    await expect(core).toHaveText(attempts);
    await page.screenshot({
      path: `shots/p07b-check-${page.viewportSize()!.width}.png`,
      fullPage: true,
    });
    await reopenImport(page);
    await expect(notes).toContainText("Dough keeps two days.");
    await expect(notes).toContainText("calls 3 of 100");

    // A queued request made while checks were on stays queued when they are off.
    await openLibrary(page);
    await page.getByRole("button", { name: "Import recipe" }).click();
    await capture(page, source("Held " + randomUUID(), ["HOLD 1 g salt"]));
    await expect(check.getByRole("status").first()).toContainText(
      "Waiting in the local queue",
      { timeout: 15_000 },
    );
    // The fixture server has one policy, so this shows the reply of a turned-off household.
    await page.route("**/api/imports/*/check**", async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        json: {
          ...(await response.json()),
          configured: false,
          verification: "disabled",
        },
      });
    });
    await reopenImport(page);
    await expect(check.getByText(/turned off/)).toBeVisible();
    await expect(check.getByText(/not configured/)).toHaveCount(0);
    await check.getByRole("button", { name: "Cancel local AI check" }).click();
    await expect(check.getByRole("status").first()).toContainText("Cancelled");
    // A poll may still be inside the handler when the journey ends.
    await page.unrouteAll({ behavior: "ignoreErrors" });
  };
  for (const [screen, viewport] of Object.entries(SCREENS))
    test.describe(screen, () => {
      test.use({ viewport });
      test("check, notes and policy", checkAndNote);
    });

  test("extend after reload", async ({ page }) => {
    await openImports(page);
    await capture(page, source("Stock " + randomUUID(), ["SLOW 1 l water"]));
    const check = checkRegion(page);
    await expect(check).toContainText("active time 60 of 60 minutes", {
      timeout: 15_000,
    });
    const extend = check.getByRole("button", {
      name: "Extend core check active time",
    });
    await extend.click();
    await expect(check).toContainText(
      "Adds 60 minutes of active time to the core check only",
    );
    await check
      .getByRole("button", { name: "Keep core check stopped" })
      .click();
    await reopenImport(page);
    await expect(check).toContainText("active time 60 of 60 minutes");

    // The server grants the extension, then its reply is lost.
    const sent: unknown[] = [];
    await page.route("**/api/imports/*/check", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      sent.push(route.request().postDataJSON());
      await route.fetch();
      await route.abort();
    });
    await extend.click();
    const confirm = check.getByRole("button", {
      name: "Confirm core check active time extension",
    });
    await confirm.click();
    await expect(check.getByRole("alert")).toBeVisible();
    await page.unroute("**/api/imports/*/check");

    await reopenImport(page);
    await expect(check).toContainText("of 120 minutes");
    const replay = page.waitForRequest(
      (request) =>
        request.method() === "POST" && /\/check$/.test(request.url()),
    );
    await confirm.click();
    expect((await replay).postDataJSON()).toEqual(sent[0]);
    await expect(confirm).toHaveCount(0);
    // One grant, not two.
    await expect(check).toContainText("of 120 minutes");
    await reopenImport(page);
    await expect(check).toContainText("of 120 minutes");
    expect(
      await page.evaluate(() =>
        Object.keys(sessionStorage).filter((key) =>
          key.includes("check-extension"),
        ),
      ),
    ).toEqual([]);
  });

  test("sign-out removes a pending extension", async ({ page }) => {
    await openImports(page);
    await capture(page, source("Broth " + randomUUID(), ["SLOW 2 l water"]));
    const check = checkRegion(page);
    await expect(check).toContainText("active time 60 of 60 minutes", {
      timeout: 15_000,
    });
    await page.route("**/api/imports/*/check", (route) =>
      route.request().method() === "POST" ? route.abort() : route.fallback(),
    );
    await check
      .getByRole("button", { name: "Extend core check active time" })
      .click();
    await check
      .getByRole("button", {
        name: "Confirm core check active time extension",
      })
      .click();
    await expect(check.getByRole("alert")).toBeVisible();
    const pending = () =>
      page.evaluate(
        () =>
          Object.keys(sessionStorage).filter((key) =>
            key.includes("check-extension"),
          ).length,
      );
    expect(await pending()).toBe(1);
    await signOut(page);
    await expect(page.getByLabel("Username")).toBeVisible();
    expect(await pending()).toBe(0);
  });

  /** Preview, confirm, extend and merge with one way of activating controls. */
  async function journey(
    page: Page,
    name: string,
    activate: (control: Locator) => Promise<void>,
    choose: (radio: Locator) => Promise<void>,
  ) {
    const title = "Syrup " + name + randomUUID();
    await openImports(page);
    await capture(page, source(title, ["20 g sugar", "SLOW " + name]));
    const check = checkRegion(page);
    await expect(check).toContainText("active time 60 of 60 minutes", {
      timeout: 15_000,
    });
    await activate(
      check.getByRole("button", { name: "Extend core check active time" }),
    );
    await activate(
      check.getByRole("button", {
        name: "Confirm core check active time extension",
      }),
    );
    await expect(check).toContainText("of 120 minutes");
    await saveAndCorrect(page, title);

    await activate(
      page.getByRole("button", { name: "Preview extraction regeneration" }),
    );
    await activate(
      page
        .getByRole("region", { name: "Regenerate extraction" })
        .getByRole("button", { name: "Regenerate extraction" }),
    );
    const review = page.getByRole("form", { name: "Regenerated extraction" });
    await choose(
      review.getByRole("radio", { name: "Use regenerated Ingredients" }),
    );
    expect(await noSidewaysScroll(page)).toBe(true);
    await page.screenshot({
      path: `shots/p07b-${name}.png`,
      fullPage: true,
    });
    await activate(
      review.getByRole("button", { name: "Apply regenerated fields" }),
    );
    await expect(review).toHaveCount(0);
    await openRecipe(page, title);
    await expect(
      page.getByRole("button", { name: "30 g sugar" }),
    ).toBeVisible();
    expect(await noSidewaysScroll(page)).toBe(true);
  }

  test("by keyboard", async ({ page }) => {
    const outlined = async (control: Locator) => {
      await expect(control).toBeEnabled();
      await control.focus();
      // Leave and come back by keyboard, so the browser shows its keyboard focus ring.
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(control).toBeFocused();
      await expect(control).not.toHaveCSS("outline-style", "none");
    };
    await journey(
      page,
      "keys",
      async (control) => {
        await outlined(control);
        await pressEnter(control);
      },
      async (radio) => {
        await outlined(radio);
        await page.keyboard.press("Space");
        await expect(radio).toBeChecked();
      },
    );
  });

  test.describe("by touch at 390 px", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
    test("by touch at 390 px", async ({ page }) => {
      await journey(
        page,
        "touch",
        (control) => control.tap(),
        async (radio) => {
          await radio.tap();
          await expect(radio).toBeChecked();
        },
      );
    });
  });
});

const skipByPolicy = async ({ page }: PlaywrightTestArgs) => {
  test.skip(
    POLICY !== "uncertain",
    "Run with PLATFORM_TEST_VERIFICATION=uncertain.",
  );
  await openImports(page);
  await capture(page, source("Toast " + randomUUID(), ["1 slice bread"]));
  await expect(checkRegion(page)).toContainText(
    "No check was queued: the policy checks only uncertain drafts",
  );
};
for (const [screen, viewport] of Object.entries(SCREENS))
  test.describe(screen, () => {
    test.use({ viewport });
    test("policy skip", skipByPolicy);
  });
