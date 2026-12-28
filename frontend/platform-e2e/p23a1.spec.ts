import { expect, type Page } from "@playwright/test";
import { apiUrl } from "./api-url";
import { register, test } from "./fixtures";
import { pressEnter } from "./keyboard";

// A run starts a process of its own, which takes seconds on a busy machine.
const RUN = { timeout: 15_000 };

const panel = (page: Page) =>
  page.getByRole("region", { name: "Evaluation runs" });
const opened = (page: Page) => page.getByRole("region", { name: "Opened run" });
const token = (page: Page) =>
  page.evaluate(() => sessionStorage.getItem("platform-token"));

async function startRun(page: Page, baseline: string) {
  await page.getByLabel("Baseline").selectOption(baseline);
  await page.getByRole("button", { name: "Start run" }).click();
  const name = opened(page).getByRole("heading", { level: 3 });
  await expect(name).toContainText(baseline + " on p09", RUN);
  return (await name.textContent()) ?? "";
}

test("runs and compares offline evaluations for one household", async ({
  signedInPage: page,
  browser,
}, testInfo) => {
  await page.getByRole("button", { name: "Evaluation runs" }).click();
  await expect(panel(page).getByText("No runs saved.")).toBeVisible();

  const first = await startRun(page, "platform_cards");
  await expect(opened(page).getByText("State: Complete")).toBeVisible();
  await expect(
    opened(page).getByText(
      "Synthetic fixture measurement, not household accuracy.",
    ),
  ).toBeVisible();
  await expect(
    opened(page).getByRole("heading", { name: "Eligible cases (5)" }),
  ).toBeVisible();
  await expect(
    opened(page).getByRole("heading", { name: "Excluded cases (4)" }),
  ).toBeVisible();
  const second = await startRun(page, "library_recipe_scrapers");

  // Reload: the saved runs, their errors and their timings come back.
  await page.reload();
  await page.getByRole("button", { name: "Open " + second }).click();
  const bread = opened(page).getByRole("listitem", {
    name: "Case rep_grouped_bread",
    exact: true,
  });
  await bread.getByText("Results for rep_grouped_bread").click();
  await expect(bread.getByText(/^Error: (?!None)/)).toBeVisible();
  await expect(bread.getByText(/^Time: [\d.]+ ms$/)).toBeVisible();
  await opened(page).getByText("Frozen manifest and versions").click();
  await expect(
    opened(page).getByText(/^Manifest hash: e9a080b4/),
  ).toBeVisible();
  await expect(
    opened(page).getByText(/^rep_grouped_bread: e9afee76/),
  ).toBeVisible();
  await expect(
    opened(page).getByText(/^baseline: recipe-scrapers\//),
  ).toBeVisible();
  await page.getByLabel("Compare with").selectOption({ label: first });
  await page.getByRole("button", { name: "Compare runs" }).click();
  const comparison = page.getByRole("region", { name: "Comparison" });
  await expect(comparison.getByText(/of 5 cases changed/)).toBeVisible();
  await expect(
    comparison.getByRole("listitem", {
      name: "Comparison of rep_grouped_bread",
    }),
  ).toContainText("Changed");
  await page.screenshot({
    path: testInfo.outputPath("comparison.png"),
    fullPage: true,
  });

  // Another household sees no run and can open neither side.
  const listed = await page.request.get(apiUrl + "/api/evaluation-runs", {
    headers: { Authorization: "Bearer " + (await token(page)) },
  });
  const ids: string[] = (await listed.json()).runs.map(
    (run: { run_id: string }) => run.run_id,
  );
  const context = await browser.newContext();
  const other = await context.newPage();
  await register(other);
  await other.getByRole("button", { name: "Evaluation runs" }).click();
  await expect(panel(other).getByText("No runs saved.")).toBeVisible();
  const headers = { Authorization: "Bearer " + (await token(other)) };
  await startRun(other, "platform_cards");
  const mine = (
    await (
      await other.request.get(apiUrl + "/api/evaluation-runs", { headers })
    ).json()
  ).runs[0].run_id;
  for (const path of [ids[0], `${mine}?compare_to=${ids[0]}`]) {
    const response = await other.request.get(
      apiUrl + "/api/evaluation-runs/" + path,
      { headers },
    );
    expect(response.status()).toBe(404);
  }
  await context.close();
});

test("recipe views show no evaluation data", async ({ signedInPage: page }) => {
  await page.getByRole("button", { name: "Evaluation runs" }).click();
  await startRun(page, "platform_cards");
  await page.getByRole("button", { name: "Back to library" }).click();

  await page.getByRole("button", { name: "New recipe" }).click();
  await page.getByLabel("Title").fill("Soup");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByRole("heading", { name: "Soup" })).toBeVisible();

  await expect(page.locator("body")).not.toContainText(
    /rep_grouped_bread|platform_cards|p09|Synthetic fixture/,
  );
});

test("works on a phone by touch and by keyboard", async ({
  browser,
}, testInfo) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await register(page);
  await page.getByRole("button", { name: "Evaluation runs" }).tap();
  await page.getByLabel("Baseline").selectOption("platform_cards");
  await page.getByRole("button", { name: "Start run" }).tap();
  const heading = opened(page).getByRole("heading", { level: 3 });
  await expect(heading).toContainText("platform_cards on p09", RUN);
  const first = (await heading.textContent()) ?? "";
  await expect(
    page.getByText("There is no other complete run to compare with."),
  ).toBeVisible();

  // Keyboard: choose a baseline, start, open and compare.
  await page.getByLabel("Baseline").focus();
  await page.keyboard.type("library");
  await expect(page.getByLabel("Baseline")).toHaveValue(
    "library_recipe_scrapers",
  );
  await page.keyboard.press("Tab");
  const start = page.getByRole("button", { name: "Start run" });
  await expect(start).toBeFocused();
  expect(
    await start.evaluate((node) => getComputedStyle(node).outlineStyle),
  ).toBe("solid");
  await pressEnter(start);
  await expect(heading).toContainText("library_recipe_scrapers on p09", RUN);
  const second = (await heading.textContent()) ?? "";
  await pressEnter(page.getByRole("button", { name: "Open " + first }));
  await expect(heading).toHaveText(first);
  await page.getByRole("button", { name: "Open " + second }).tap();
  await expect(heading).toHaveText(second);
  await page.getByLabel("Compare with").selectOption({ label: first });
  await page.getByRole("button", { name: "Compare runs" }).tap();
  const comparison = page.getByRole("region", { name: "Comparison" });
  await expect(comparison.getByText(/of 5 cases changed/)).toBeVisible();

  // The same comparison by keyboard, after reopening the run.
  await pressEnter(page.getByRole("button", { name: "Open " + second }));
  await expect(comparison).toBeHidden();
  await page.getByLabel("Compare with").focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Tab");
  const compare = page.getByRole("button", { name: "Compare runs" });
  await expect(compare).toBeFocused();
  expect(
    await compare.evaluate((node) => getComputedStyle(node).outlineStyle),
  ).toBe("solid");
  await pressEnter(compare);
  await expect(comparison.getByText(/of 5 cases changed/)).toBeVisible();
  await comparison.getByText("Compare rep_jsonld_soup").tap();

  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("phone.png"),
    fullPage: true,
  });
  await context.close();
});
