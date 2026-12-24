import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, type Locator, type Page } from "@playwright/test";
import { apiUrl } from "./api-url";
import { register, test, openLibrary } from "./fixtures";
import { pressEnter } from "./keyboard";

const GLUGS = "2 glugs milk";
const LEMON = "🍋 2 cups flour, sifted twice";
const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
const box = (page: Page, name: string) =>
  page.getByRole("checkbox", { name, exact: true });
const field = (page: Page, name: string) =>
  page.getByRole("textbox", { name, exact: true });
const pick = (page: Page, name: string) =>
  page.getByRole("combobox", { name, exact: true });

/** Requests of the signed-in cook, as from another device. */
async function device(page: Page) {
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  return {
    get: async (path: string) =>
      (await page.request.get(apiUrl + "/api" + path, { headers })).json(),
    send: async (method: string, path: string, data: object) => {
      const reply = await page.request.fetch(apiUrl + "/api" + path, {
        method,
        headers,
        data: { operation_id: randomUUID(), ...data },
      });
      expect(reply.ok(), await reply.text()).toBe(true);
      return reply.json();
    },
    upload: async (origin: string, ...lines: string[]) => {
      const recipe = {
        "@type": "Recipe",
        name: "From " + origin,
        recipeIngredient: lines,
        recipeInstructions: ["Stir."],
      };
      const reply = await page.request.post(apiUrl + "/api/imports", {
        headers: {
          ...headers,
          "Content-Type": "text/html",
          "X-Operation-Key": randomUUID(),
          "X-Source-Origin": origin,
        },
        data: `<html><script type="application/ld+json">${JSON.stringify(recipe)}</script></html>`,
      });
      expect(reply.ok(), await reply.text()).toBe(true);
      return reply.json();
    },
  };
}

/** A line from an address, reviewed by the local AI, which did not know all of its words. */
async function unfamiliar(page: Page, origin: string, line: string) {
  const { get, send, upload } = await device(page);
  const imported = await upload(origin, line);
  const { recipe_id } = await send("POST", `/imports/${imported.id}/approve`, {
    draft_id: imported.draft_id,
  });
  const recipe = await get("/recipes/" + recipe_id);
  const proposal = await send("POST", `/recipes/${recipe_id}/food-proposals`, {
    base_revision: recipe.revision_id,
    task: "measurement-spans",
    ingredient_id: recipe.document.ingredients[0].id,
    choice: null,
    rank: true,
  });
  await expect
    .poll(async () => (await get("/food-proposals/" + proposal.id)).challenge, {
      timeout: 15_000,
    })
    .not.toBeNull();
}

/** A page whose first line was corrected twice. */
async function corrected(page: Page, origin: string) {
  const { get, send, upload } = await device(page);
  const { id } = await upload(origin, "1 cup oats", "1 egg");
  for (const text of ["2 cups oats", "3 cups oats"]) {
    const { draft_id, document } = await get("/imports/" + id);
    document.ingredients[0].text = text;
    await send("PUT", "/imports/" + id, { draft_id, document });
  }
}

async function openPanel(page: Page) {
  await openLibrary(page);
  await button(page, "Evaluation runs").click();
  await button(page, "Review challenge cases").click();
  await expect(
    page.getByRole("heading", { name: "Challenge cases" }),
  ).toBeFocused();
}

const fits = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );

test("joins a copied line, verifies it, reloads and exports it", async ({
  signedInPage: page,
}) => {
  await unfamiliar(page, "https://one.example/milk", GLUGS);
  await unfamiliar(page, "https://two.example/milk", GLUGS);
  await unfamiliar(page, "https://one.example/cake", LEMON);
  await corrected(page, "https://one.example/oats");
  await openPanel(page);
  const first = `${GLUGS} from url:https://one.example/milk`;
  const second = `${GLUGS} from url:https://two.example/milk`;
  await expect(page.getByRole("button", { name: /^Review / })).toHaveCount(4);
  await page.screenshot({ path: "shots/p23b2-list.png", fullPage: true });
  await pick(page, "Show challenge cases found because").selectOption(
    "Corrected repeatedly",
  );
  await expect(page.getByRole("button", { name: /^Review / })).toHaveCount(1);
  await pick(page, "Show challenge cases found because").selectOption(
    "Any reason",
  );

  // Two addresses that copy each other become one case.
  for (const name of [first, second]) {
    await button(page, "Review " + name).click();
    await field(page, "Source family of " + name).fill("Family/Glugs");
    await button(page, "Assign the source family of " + name).click();
    await expect(
      page.getByText("The source family was assigned."),
    ).toBeVisible();
    if (name === first)
      await button(page, "Back to the challenge cases").click();
  }
  const sources = page.getByRole("list", { name: "Evidence for " + second });
  await expect(sources.getByRole("listitem")).toHaveCount(2);
  await expect(sources).toContainText("url:https://one.example/milk");
  await expect(sources).toContainText("url:https://two.example/milk");
  await field(page, "Reason for the decision about " + second).fill(
    "A glug is no unit",
  );
  await page.screenshot({ path: "shots/p23b2-review.png", fullPage: true });
  await button(page, `Verify ${second} with this answer`).click();
  await expect(page.getByText("Verified.", { exact: true })).toBeVisible();

  await page.reload();
  await openPanel(page);
  await pick(page, "Show challenge cases in state").selectOption("Verified");
  await expect(page.getByRole("button", { name: /^Review / })).toHaveCount(1);
  await button(page, "Review " + GLUGS).click();
  await expect(
    page.getByText(
      /^Verified by fixture_.+ on .*20\d\d.*\. Reason: A glug is no unit$/,
    ),
  ).toBeVisible();
  await expect(page.getByText("Must stay unknown: Unit")).toBeVisible();
  await button(page, "Back to the challenge cases").click();

  await box(page, "Export " + GLUGS).check();
  await button(page, "Preview challenge file").click();
  await box(page, "I reviewed " + GLUGS).check();
  await page.screenshot({ path: "shots/p23b2-export.png", fullPage: true });
  const download = page.waitForEvent("download");
  await button(page, "Download challenge file").click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("stockpot-challenges-v1.json");
  const { entries } = JSON.parse(await readFile(await file.path(), "utf8"));
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({
    task: "measurement_spans",
    source_family: "Family/Glugs",
    input: { text: GLUGS },
    expected: { abstain: ["unit"] },
  });
});

test("another device decides first", async ({ signedInPage: page }) => {
  await unfamiliar(page, "https://one.example/cake", LEMON);
  await openPanel(page);
  await button(page, "Review " + LEMON).click();
  await expect(field(page, "Part 1 words, as in the line")).toHaveValue("2");
  await field(page, "Part 2 means").fill("cups");
  await field(page, "Reason for the decision about " + LEMON).fill("Read it");
  const { get, send } = await device(page);
  const { challenges } = await get("/challenges");
  const path = "/challenges/" + challenges[0].challenge_id;
  await send("POST", path + "/assign-family", {
    version: challenges[0].version,
    source_family: "Elsewhere",
  });
  await button(page, `Verify ${LEMON} with this answer`).click();
  await expect(page.getByRole("alert")).toContainText("This case changed");
  await expect(field(page, "Part 2 means")).toHaveValue("cups");
  await page.screenshot({ path: "shots/p23b2-refused.png", fullPage: true });
  await button(page, "Load the newest version of " + LEMON).click();
  await expect(page.getByText("Elsewhere", { exact: true })).toBeVisible();
  await expect(
    field(page, "Reason for the decision about " + LEMON),
  ).toHaveValue("Read it");
  await button(page, `Verify ${LEMON} with this answer`).click();
  await expect(page.getByText("Verified.", { exact: true })).toBeVisible();
  const { decision } = await get(path);
  expect(decision.expected.terms).toEqual([
    { field: "quantity", start: 2, end: 3, value: "2" },
    { field: "unit", start: 4, end: 8, value: "cups" },
    { field: "food", start: 9, end: 14, value: null },
  ]);
});

test("works on a phone by touch and by keyboard", async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await register(page);
  await unfamiliar(page, "https://one.example/milk", GLUGS);
  await corrected(page, "https://one.example/oats");
  const oats = "From https://one.example/oats";

  await button(page, "Evaluation runs").tap();
  await button(page, "Review challenge cases").tap();
  await button(page, "Review " + GLUGS).tap();
  await field(page, "Source family of " + GLUGS).fill("Family/Glugs");
  await button(page, "Assign the source family of " + GLUGS).tap();
  await expect(page.getByText("The source family was assigned.")).toBeVisible();
  await field(page, "Reason for the decision about " + GLUGS).fill("Read it");
  expect(await fits(page)).toBe(true);
  await page.screenshot({ path: "shots/p23b2-phone.png", fullPage: true });
  await button(page, `Verify ${GLUGS} with this answer`).tap();
  await expect(page.getByText("Verified.", { exact: true })).toBeVisible();
  await button(page, "Back to the challenge cases").tap();
  await pick(page, "Show challenge cases in state").selectOption("Verified");
  await box(page, "Export " + GLUGS).tap();
  await button(page, "Preview challenge file").tap();
  await box(page, "I reviewed " + GLUGS).tap();
  expect(await fits(page)).toBe(true);
  await page.screenshot({
    path: "shots/p23b2-phone-export.png",
    fullPage: true,
  });
  let download = page.waitForEvent("download");
  await button(page, "Download challenge file").tap();
  await download;
  await button(page, "Close challenge cases").tap();

  // The same by keyboard, with the focus visible on each control.
  const outlined = async (control: Locator) => {
    await expect(control).toBeFocused();
    expect(
      await control.evaluate((node) => getComputedStyle(node).outlineStyle),
    ).toBe("solid");
  };
  const press = async (name: string) => {
    await button(page, name).focus();
    await outlined(button(page, name));
    await pressEnter(button(page, name));
  };
  const type = async (name: string, text: string) => {
    await field(page, name).focus();
    await outlined(field(page, name));
    await page.keyboard.type(text);
  };
  const toggle = async (name: string) => {
    // A disabled box takes no focus, so Space would press the control before it.
    await expect(box(page, name)).toBeEnabled();
    await box(page, name).focus();
    await page.keyboard.press("Space");
    await expect(box(page, name)).toBeChecked();
    await outlined(box(page, name));
  };
  // The browser shows a focus outline once a key moves the focus.
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await press("Review challenge cases");
  await expect(button(page, "Review " + oats)).toBeVisible();
  const reasons = pick(page, "Show challenge cases found because");
  await reasons.focus();
  await outlined(reasons);
  await page.keyboard.type("Corrected");
  await expect(button(page, "Review " + GLUGS)).toHaveCount(0);
  await press("Review " + oats);
  await expect(
    page.getByRole("heading", { name: "Review of " + oats }),
  ).toBeFocused();
  await expect(field(page, "Ingredient 1")).toHaveValue("3 cups oats");
  await type("Source family of " + oats, "Family/Oats");
  await page.keyboard.press("Enter");
  await expect(page.getByText("The source family was assigned.")).toBeVisible();
  await type("Reason for the decision about " + oats, "Read the page");
  await press(`Verify ${oats} with this answer`);
  await expect(page.getByText("Verified.", { exact: true })).toBeVisible();
  await press("Back to the challenge cases");
  await expect(button(page, "Review " + oats)).toBeFocused();
  await toggle("Export " + oats);
  await press("Preview challenge file");
  await expect(
    page.getByRole("heading", { name: "Challenge preview" }),
  ).toBeFocused();
  await toggle("I reviewed " + oats);
  download = page.waitForEvent("download");
  await press("Download challenge file");
  await download;
  await context.close();
});
