import { expect, type Locator, type Page } from "@playwright/test";
import { register, test } from "./fixtures";
import { pressEnter } from "./keyboard";

// The worker sends one request at a time and first polls it two seconds later.
const SLOW = { timeout: 60_000 };
const opened = (page: Page) => page.getByRole("region", { name: "Opened run" });
const tool = (page: Page) =>
  page.getByRole("region", { name: "Compare two models" });
const result = (page: Page) =>
  page.getByRole("region", { name: "Comparison of the two sets" });
const kept = (page: Page) =>
  page.getByRole("region", { name: "Saved qualification" });

async function focusShows(control: Locator) {
  await expect(control).toBeFocused();
  expect(
    await control.evaluate((node) => getComputedStyle(node).outlineStyle),
  ).toBe("solid");
}

/** Starts an exact run of validated generation and returns the name it is listed under. */
async function startExact(page: Page, model: string, passes: string) {
  const before = await page.getByRole("button", { name: /^Open / }).count();
  await page
    .getByLabel("Workflow for the live run")
    .selectOption({ label: "Validated generation" });
  await page.getByLabel("Model policy for the live run").selectOption("exact");
  await page.getByLabel("Model name, as the queue lists it").fill(model);
  await page.getByLabel("Passes for the live run (1 to 10)").fill(passes);
  await page.getByRole("button", { name: "Start live run" }).click();
  await expect(page.getByRole("button", { name: /^Open / })).toHaveCount(
    before + 1,
  );
  await expect(
    opened(page).getByText(`Requested: one exact model, ${model}`),
  ).toBeVisible();
  const heading = opened(page).getByRole("heading", { level: 3 });
  return `${await heading.textContent()}, ${model}`;
}

/** The label a run has in the comparison. */
const use = (page: Page, name: string) =>
  page.getByLabel("Use of run " + name, { exact: true });

async function fits(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}

test("compares two models by keyboard and saves the reason", async ({
  signedInPage: page,
}, testInfo) => {
  test.setTimeout(180_000);
  await page.getByRole("button", { name: "Evaluation runs" }).click();
  const first = await startExact(page, "model-a", "2");
  const second = await startExact(page, "model-b", "2");
  await expect(opened(page).getByText("State: Complete")).toBeVisible({
    timeout: 120_000,
  });
  await expect(
    opened(page).getByText(
      /^Ran: model-b, file [0-9a-f]{12}, as the queue reported\.$/,
    ),
  ).toBeVisible();

  const toggle = page.getByRole("button", { name: "Compare two models" });
  await toggle.focus();
  await pressEnter(toggle);
  const compare = page.getByRole("button", { name: "Compare the two sets" });
  await expect(compare).toBeDisabled();
  await expect(
    page.getByText("Choose at least one baseline run."),
  ).toBeVisible();
  // The latest run is listed first.
  await page.keyboard.press("Tab");
  await focusShows(use(page, second));
  await page.keyboard.type("Cand");
  await page.keyboard.press("Tab");
  await focusShows(use(page, first));
  await page.keyboard.type("Base");
  await page.keyboard.press("Tab"); // Add a finding
  await page.keyboard.press("Tab");
  await focusShows(compare);
  await pressEnter(compare);

  await expect(
    result(page).getByRole("heading", { name: "Needs a written reason" }),
  ).toBeVisible();
  await expect(
    result(page).getByText(
      "Advice from synthetic fixtures. Nothing here changes a model.",
    ),
  ).toBeVisible();
  await expect(result(page)).toContainText("Regressions: Not measured");
  await expect(
    result(page).getByRole("region", { name: "Split representative" }),
  ).toContainText("Ingredient recall: 14/14 → 12/14");
  await expect(
    result(page).getByRole("region", { name: "Lower quality" }),
  ).toContainText("Ingredient recall fell from 100.00% to 66.67%.");
  await page.screenshot({
    path: testInfo.outputPath("verdict.png"),
    fullPage: true,
  });

  // A reason leads to the run behind it, and the comparison stays.
  const evidence = result(page)
    .getByRole("region", { name: "Lower quality" })
    .getByRole("button", { name: /pass 1, for rep_jsonld_soup$/ })
    .first();
  await evidence.focus();
  await pressEnter(evidence);
  await expect(opened(page).getByRole("heading", { level: 3 })).toBeFocused();
  await expect(result(page)).toBeVisible();

  const save = page.getByRole("button", { name: "Save this qualification" });
  await expect(save).toBeDisabled();
  const reason = page.getByLabel("Why the lower quality is acceptable");
  await reason.focus();
  await page.keyboard.type("Salt is added at the table.");
  await page.keyboard.press("Tab");
  await focusShows(save);
  await pressEnter(save);
  await expect(
    kept(page).getByRole("heading", { name: /^Saved qualification/ }),
  ).toBeFocused();

  await page.reload();
  await page.getByRole("button", { name: "Evaluation runs" }).click();
  await page.getByRole("button", { name: "Compare two models" }).click();
  const saved = page.getByRole("button", {
    name: /^Open qualification: Needs a written reason/,
  });
  await saved.focus();
  await pressEnter(saved);
  await expect(kept(page)).toContainText(
    "Written reason: Salt is added at the table.",
  );
  await expect(kept(page)).toContainText("Needs a written reason");
  await expect(kept(page)).toContainText("Model: model-b, revision model-b:");
  await page.screenshot({
    path: testInfo.outputPath("reopened.png"),
    fullPage: true,
  });
});

test("compares on a phone by touch and explains missing evidence", async ({
  browser,
}, testInfo) => {
  test.setTimeout(150_000);
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await register(page);
  await page.getByRole("button", { name: "Evaluation runs" }).tap();
  const first = await startExact(page, "model-a", "1");
  const second = await startExact(page, "model-b", "1");
  await expect(opened(page).getByText("State: Complete")).toBeVisible(SLOW);

  await page.getByRole("button", { name: "Compare two models" }).tap();
  await use(page, first).selectOption("Baseline");
  await use(page, second).selectOption("Candidate");
  await page.getByRole("button", { name: "Add a finding" }).tap();
  await page
    .getByLabel("Kind of finding 1")
    .selectOption("Overwritten correction");
  await page
    .getByLabel("What was seen for finding 1")
    .fill("It undid a corrected line.");
  await page.getByRole("button", { name: "Compare the two sets" }).tap();
  await expect(
    result(page).getByRole("heading", { name: "Not enough evidence" }),
  ).toBeVisible();
  const missing = result(page).getByRole("region", {
    name: "Missing evidence",
  });
  for (const side of ["baseline", "candidate"])
    await expect(missing).toContainText(
      `The ${side} set has 1 of the 2 independent passes it needs.`,
    );
  await expect(result(page)).toContainText(
    "Overwritten correction: It undid a corrected line.",
  );
  await fits(page);
  await page.screenshot({
    path: testInfo.outputPath("phone-missing.png"),
    fullPage: true,
  });

  await page.getByRole("button", { name: "Save this qualification" }).tap();
  await expect(kept(page)).toContainText("Not enough evidence");
  await fits(page);
  await tool(page).screenshot({ path: testInfo.outputPath("phone-saved.png") });
  await context.close();
});
