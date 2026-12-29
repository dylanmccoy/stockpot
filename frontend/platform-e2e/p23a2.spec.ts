import { expect, type Locator, type Page } from "@playwright/test";
import { apiUrl } from "./api-url";
import { register, test } from "./fixtures";
import { pressEnter } from "./keyboard";

// The worker sends one request at a time and first polls it two seconds later.
const SLOW = { timeout: 30_000 };
const opened = (page: Page) => page.getByRole("region", { name: "Opened run" });
const heading = (page: Page) => opened(page).getByRole("heading", { level: 3 });
const caseRow = (page: Page, id: string) =>
  opened(page).getByRole("listitem", { name: "Case " + id, exact: true });
const workflow = (page: Page) => page.getByLabel("Workflow for the live run");
const startLive = (page: Page) =>
  page.getByRole("button", { name: "Start live run" });
const cancel = (page: Page) =>
  page.getByRole("button", { name: /^Cancel run / });
const token = (page: Page) =>
  page.evaluate(() => sessionStorage.getItem("platform-token"));

async function focusShows(control: Locator) {
  await expect(control).toBeFocused();
  expect(
    await control.evaluate((node) => getComputedStyle(node).outlineStyle),
  ).toBe("solid");
}

test("live run completes after a reload", async ({
  signedInPage: page,
}, testInfo) => {
  test.setTimeout(90_000);
  await page.getByRole("button", { name: "Evaluation runs" }).click();
  await expect(
    page.getByText(
      "Sends up to 5 requests with synthetic fixture pages to the local queue. Nothing leaves this machine.",
    ),
  ).toBeVisible();
  await startLive(page).click();
  await expect(heading(page)).toContainText("Constrained selection on p09");
  const name = (await heading(page).textContent()) ?? "";

  await page.reload();
  await page.getByRole("button", { name: "Open " + name }).click();
  await expect(opened(page).getByText("State: Complete")).toBeVisible(SLOW);

  await expect(opened(page).getByText("5 of 5 done, 1 failed")).toBeVisible();
  await expect(caseRow(page, "rep_jsonld_soup")).toContainText(
    "Pass 1: Passed",
  );
  await expect(caseRow(page, "reg_nested_howto")).toContainText(
    "Pass 1: Failed: Source has no text to check.",
  );
  await expect(
    opened(page).getByText("Ran: unknown. The queue reported no model."),
  ).toBeVisible();
  await expect(opened(page).getByText("Provider calls: 4")).toBeVisible();
  await expect(
    opened(page).getByText("Active time: Unknown (0 known, 4 unknown)"),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("live.png"),
    fullPage: true,
  });
});

test("cancel keeps completed cases", async ({
  signedInPage: page,
  browser,
}) => {
  test.setTimeout(90_000);
  await page.getByRole("button", { name: "Evaluation runs" }).click();
  await workflow(page).selectOption({ label: "Validated generation" });
  await startLive(page).click();
  await expect(opened(page).getByText("2 of 5 done")).toBeVisible(SLOW);
  const headers = { Authorization: "Bearer " + (await token(page)) };
  const get = async (path: string) =>
    (
      await page.request.get(apiUrl + "/api/evaluation-runs" + path, {
        headers,
      })
    ).json();
  const [{ run_id }] = (await get("")).runs;
  // The queue can confirm a cancellation only once it holds the third case.
  await expect
    .poll(async () => {
      const { attempts } = (await get("/" + run_id)).queued;
      return attempts.some(
        (attempt: {
          state: string;
          job: { remote_id: string | null } | null;
        }) => attempt.state === "active" && !!attempt.job?.remote_id,
      );
    }, SLOW)
    .toBe(true);

  await cancel(page).click();
  await expect(
    opened(page).getByText("Cancelled. The queue confirmed it."),
  ).toBeVisible(SLOW);
  await expect(caseRow(page, "rep_jsonld_soup")).toContainText(
    "Pass 1: Passed",
  );
  await expect(caseRow(page, "chal_temp_conflict")).toContainText(
    "Pass 1: Cancelled",
  );
  await expect(caseRow(page, "chal_plain_unstructured")).toContainText(
    "Pass 1: Cancelled",
  );

  // A second household can neither open nor cancel the run.
  const context = await browser.newContext();
  const other = await context.newPage();
  await register(other);
  const theirs = { Authorization: "Bearer " + (await token(other)) };
  const run = apiUrl + "/api/evaluation-runs/" + run_id;
  expect((await other.request.get(run, { headers: theirs })).status()).toBe(
    404,
  );
  expect(
    (
      await other.request.post(run + "/cancel", {
        headers: theirs,
        data: { operation_id: "theirs" },
      })
    ).status(),
  ).toBe(404);
  await context.close();
});

test("starts, resolves and cancels by keyboard", async ({
  signedInPage: page,
}, testInfo) => {
  test.setTimeout(120_000);
  await page.getByRole("button", { name: "Evaluation runs" }).click();
  await workflow(page).focus();
  await page.keyboard.type("Hybrid");
  await expect(workflow(page)).toHaveValue("hybrid-verification");
  // Passes, saved answers, model policy, then the button.
  for (let step = 0; step < 4; step++) await page.keyboard.press("Tab");
  await focusShows(startLive(page));
  await pressEnter(startLive(page));

  const again = page.getByRole("button", {
    name: "Send again for rep_grouped_bread, pass 1",
  });
  await expect(again).toBeVisible(SLOW);
  await expect(
    opened(page).getByText(/The queue may already hold this request\./),
  ).toBeVisible();
  await heading(page).focus();
  await page.keyboard.press("Tab");
  await focusShows(again);
  await page.screenshot({
    path: testInfo.outputPath("keyboard.png"),
    fullPage: true,
  });
  await pressEnter(again);
  await expect(opened(page).getByText("State: Complete")).toBeVisible(SLOW);

  await workflow(page).focus();
  // “Validated generation” is just above. Letters within a second of “Hybrid” would count as more of that word.
  await page.keyboard.press("ArrowUp");
  await expect(workflow(page)).toHaveValue("structured-generation");
  await startLive(page).focus();
  await pressEnter(startLive(page));
  await expect(heading(page)).toContainText("Validated generation");
  await expect(opened(page).getByText("2 of 5 done")).toBeVisible(SLOW);
  await heading(page).focus();
  await page.keyboard.press("Tab");
  await focusShows(cancel(page));
  await pressEnter(cancel(page));
  await expect(opened(page).getByText("State: Cancelled")).toBeVisible();
});

test("works on a phone by touch and writes its states in words", async ({
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await register(page);
  await page.getByRole("button", { name: "Evaluation runs" }).tap();

  await page.getByLabel("Model policy for the live run").selectOption("exact");
  await expect(
    page.getByText("Write the name of the exact model."),
  ).toBeVisible();
  await expect(startLive(page)).toBeDisabled();
  await page
    .getByLabel("Model policy for the live run")
    .selectOption("default");

  await workflow(page).selectOption({ label: "Hybrid verification" });
  await startLive(page).tap();
  await page
    .getByRole("button", {
      name: "Mark as failed for rep_grouped_bread, pass 1",
    })
    .tap(SLOW);
  await expect(opened(page).getByText("State: Complete")).toBeVisible(SLOW);
  await expect(caseRow(page, "rep_grouped_bread")).toContainText(
    "It was marked as failed.",
  );

  // Saved answers are named as such.
  await page.getByLabel(/Ask again instead of using saved answers/).uncheck();
  await workflow(page).selectOption({ label: "Constrained selection" });
  await startLive(page).tap();
  await expect(heading(page)).toContainText("Constrained selection");
  await expect(opened(page).getByText("State: Complete")).toBeVisible(SLOW);
  const first = (await heading(page).textContent()) ?? "";
  await startLive(page).tap();
  await expect(heading(page)).not.toHaveText(first);
  await expect(caseRow(page, "rep_jsonld_soup")).toContainText(
    /Saved answer from run [0-9a-f]{8}, not an independent repeat/,
    SLOW,
  );
  await expect(opened(page).getByText("State: Complete")).toBeVisible(SLOW);
  await page.getByLabel("Compare with").selectOption({ label: first });
  await page.getByRole("button", { name: /^Compare runs/ }).tap();
  const comparison = page.getByRole("region", { name: "Comparison" });
  await expect(comparison).toContainText("0 of 5 cases changed");

  // Against the run with a failed case, that case is marked in words.
  await page.getByLabel("Compare with").selectOption({ index: 2 });
  await page.getByRole("button", { name: /^Compare runs/ }).tap();
  await expect(
    comparison.getByRole("listitem", {
      name: "Comparison of rep_grouped_bread",
    }),
  ).toContainText("Changed");
  await page.screenshot({
    path: testInfo.outputPath("phone-compared.png"),
    fullPage: true,
  });

  await workflow(page).selectOption({ label: "Validated generation" });
  await startLive(page).tap();
  await expect(heading(page)).toContainText("Validated generation");
  await cancel(page).tap();
  await expect(opened(page).getByText("State: Cancelled")).toBeVisible();
  await caseRow(page, "rep_jsonld_soup")
    .getByText("Request and answers for rep_jsonld_soup")
    .tap();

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
