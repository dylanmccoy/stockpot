import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, type Locator, type Page } from "@playwright/test";
import { button, call, press, tabTo } from "./dinners";
import {
  devMode,
  openLibrary,
  place,
  register,
  SCREENS,
  settings,
  tap,
  test,
} from "./fixtures";
import { expectNoSideways, expectReadable, expectTouchable } from "./looks";

const COMPARE = "/evaluations/compare";
const at = (page: Page) => new URL(page.url()).pathname;
const opened = (page: Page) => page.getByRole("region", { name: "Opened run" });
const title = (page: Page) => opened(page).getByRole("heading", { level: 3 });
const verdict = (page: Page) => page.getByRole("status", { name: "Verdict" });
const choice = (page: Page) => page.getByLabel(/^Use of run/);
const refresh = (page: Page) => button(page, "Refresh runs");
const seen = (page: Page) => page.getByLabel("What was seen for finding 1");
const openRun = (page: Page, name: RegExp) =>
  page.getByRole("button", { name }).first();

/** An offline run, which has ended when this returns. */
const offline = (page: Page, baseline: string) =>
  call<{ run_id: string }>(page, "POST", "/evaluation-runs", {
    manifest_id: "p09",
    baseline,
  });
/** A live run that was cancelled at once, so it waits for no queue. */
async function cancelled(page: Page, model: string) {
  const { run_id } = await call<{ run_id: string }>(
    page,
    "POST",
    "/evaluation-runs/live",
    {
      manifest_id: "p09",
      workflow: "structured-generation",
      repetitions: 1,
      uncached: true,
      model_policy: "exact",
      model,
    },
  );
  await call(page, "POST", `/evaluation-runs/${run_id}/cancel`, {});
  return run_id;
}

const LONG = "m".repeat(128);
const LINE = "x".repeat(2000);
type Side = Record<string, { hits: number; total: number }>;
/**
 * What a comparison and a live run can hold at most. Two whole live runs would take a minute at the
 * queue that all tests share.
 */
async function fill(page: Page, line = LINE) {
  await page.route("**/api/evaluation-runs/compare", async (route) => {
    const reply = await route.fetch();
    const report = await reply.json();
    const count = (hits: number) => ({ hits, total: 14 });
    const scores = (hits: number): Side => ({
      passed: count(hits),
      ingredient_precision: count(hits),
      ingredient_recall: count(hits),
      step_precision: count(hits),
      step_recall: count(hits),
      group_retention: { hits: 0, total: 0 },
    });
    const scored = {
      case_count: 1,
      baseline: scores(14),
      candidate: scores(12),
    };
    const link = {
      run_id: report.candidate.runs[0].run_id,
      repetition: 1,
      attempt_id: "a",
    };
    const answers = (passed: boolean, consistency: string) => ({
      passed: { hits: passed ? 1 : 0, total: 1 },
      consistency,
      evidence: [{ ...link, passed }],
    });
    await route.fulfill({
      response: reply,
      json: {
        ...report,
        verdict: "blocked",
        blockers: [
          {
            code: "invented_number",
            message: "An answer has a number that the page does not have.",
            case_id: "soup",
            split: "representative",
            line: line.slice(0, 300),
            ...link,
          },
        ],
        candidate: {
          ...report.candidate,
          model: { alias: LONG, revision: LONG, sha256: "b".repeat(64) },
        },
        splits: {
          representative: {
            ...scored,
            sources: [
              { ...scored, source_family: "family-a", changed_cases: ["soup"] },
            ],
          },
        },
        cases: [
          {
            id: "soup",
            split: "representative",
            changed: true,
            baseline: answers(true, "same"),
            candidate: answers(false, "changed"),
          },
        ],
      },
    });
  });
  await page.route(/\/api\/evaluation-runs\/[0-9a-f-]{36}$/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const reply = await route.fetch();
    const run = await reply.json();
    if (run.queued) {
      run.queued.cases[0].messages = [{ role: "user", content: line }];
      run.queued.cases[0].consistency = "changed";
      Object.assign(run.queued.attempts[0], { state: "complete", raw: line });
    }
    await route.fulfill({ response: reply, json: run });
  });
}

const VIEWS = ["runs", "models"] as const;
/** One of the two pages with as much on it as it can have. */
async function show(page: Page, view: (typeof VIEWS)[number], line?: string) {
  await register(page);
  await fill(page, line);
  await cancelled(page, LONG);
  await cancelled(page, "model-b");
  if (view === "runs") {
    await offline(page, "library_recipe_scrapers");
    await offline(page, "platform_cards");
    await page.goto("/evaluations");
    await openRun(page, /^Open platform_cards/).click();
    await page.getByLabel(/^Compare with/).selectOption({ index: 1 });
    await openRun(page, /^Compare runs/).click();
    await expect(
      page.getByRole("region", { name: "Comparison" }),
    ).toBeVisible();
    await opened(page).getByText("Frozen manifest and versions").click();
    return;
  }
  await page.goto(COMPARE);
  await choice(page).nth(0).selectOption("Candidate");
  await choice(page).nth(1).selectOption("Baseline");
  await button(page, "Add a finding").click();
  await seen(page).fill("It undid a corrected line.");
  await button(page, "Compare the two sets").click();
  await expect(verdict(page)).toContainText("Blocked");
  await page.getByText("family-a, 1 of 1 changed or blocking").click();
  await openRun(page, /^Open baseline run/).click();
  await expect(title(page)).toBeFocused();
  await opened(page)
    .getByText(/^Request and answers for/)
    .first()
    .click();
}
/** Hides the panels that U17B restyles. */
const hideOld = (page: Page) =>
  page.addStyleTag({ content: "[data-old] { display: none !important; }" });
const background = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const controls = (page: Page) =>
  page
    .locator("a, button, input, select, textarea, summary")
    .filter({ visible: true });

for (const view of VIEWS) {
  test(`does not scroll sideways · ${view}`, async ({ page }) => {
    await show(page, view);
    // Nothing scrolls by itself or is cut off either.
    const cut = () =>
      page.evaluate(() =>
        [...document.querySelectorAll("main [data-ui] *")]
          .filter(
            (box) =>
              !box.closest("[data-old], select, input, textarea, .sr-only") &&
              box.clientWidth > 0 &&
              box.scrollWidth > box.clientWidth + 1,
          )
          .map((box) => `${box.tagName} ${box.textContent?.slice(0, 40)}`),
      );
    for (const width of [390, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await expectNoSideways(page);
      expect(await cut(), String(width)).toEqual([]);
    }
    await page.setViewportSize(SCREENS.phone);
    await page.addStyleTag({ content: "html { font-size: 200%; }" });
    await expectNoSideways(page);
    expect(await cut(), "200%").toEqual([]);
    mkdirSync("shots/u17a", { recursive: true });
    await page.screenshot({
      path: `shots/u17a/after-${view}-390-200pct.png`,
      fullPage: true,
    });
  });

  test(`the pages follow the device · ${view}`, async ({
    signedInPage: page,
  }) => {
    await page.goto(view === "runs" ? "/evaluations" : COMPARE);
    await expect(page.getByText("No runs saved.")).toBeVisible();
    await expect.poll(() => background(page)).toBe("rgb(255, 255, 255)");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect.poll(() => background(page)).toBe("rgb(27, 18, 12)");
  });

  for (const [device, viewport] of Object.entries(SCREENS))
    test(`contrast, focus, names and target sizes · ${view} · ${device}`, async ({
      page,
    }) => {
      test.slow();
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: "reduce" });
      // axe cannot measure a text that is taller than the screen.
      await show(page, view, "Two cups of lentils.");
      await hideOld(page);
      await expectReadable(page);
      await expectTouchable(page);
      for (const control of await controls(page).all()) {
        await expect(control).toHaveAccessibleName(/\S/);
        if (!(await control.isEnabled())) continue;
        await control.focus();
        const ring = () =>
          control.evaluate((element) => {
            const card = element.matches("[data-card-link]")
              ? element.closest("[data-ui]:not([data-card-link])")!
              : element;
            return getComputedStyle(card).outlineStyle;
          });
        // The focus counts as one by keyboard after a key.
        await page.keyboard.press("Shift");
        expect(await ring()).toBe("solid");
      }
    });

  test(`nothing moves with reduced motion · ${view}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await show(page, view);
    await hideOld(page);
    for (const control of await controls(page).all()) {
      await control.hover({ force: true });
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(
        0,
      );
    }
  });
}

test("comparing at its own address", async ({ signedInPage: page }) => {
  await cancelled(page, "model-a");
  await cancelled(page, "model-b");
  await settings(page).click();
  await page.getByRole("link", { name: "Compare two models" }).click();
  await expect(page).toHaveTitle("Compare two models · Stockpot");
  await expect(page.getByText("No qualifications saved.")).toBeVisible();
  await expect(button(page, /^Start/)).toHaveCount(0);
  await expect(page.locator("[data-old]")).toHaveCount(0);
  await choice(page).nth(0).selectOption("Candidate");
  await choice(page).nth(1).selectOption("Baseline");
  await button(page, "Compare the two sets").click();
  await expect(verdict(page)).toContainText("Not enough evidence");
  await button(page, /^Open baseline run/).click();
  await expect(title(page)).toBeFocused();
  await expect(opened(page).getByText("State: Cancelled")).toBeVisible();
  expect(at(page)).toBe(COMPARE);
  await expect(verdict(page)).toBeVisible();
  await expect(choice(page).nth(1)).toHaveValue("baseline");
  await page.getByRole("link", { name: "Evaluation runs" }).click();
  await expect(button(page, "Start run")).toBeVisible();
  expect(at(page)).toBe("/evaluations");
});

test("the button keeps the address", async ({ signedInPage: page }) => {
  await page.goto("/evaluations");
  const toggle = button(page, "Compare two models");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(page.getByText("There is no live run to choose.")).toBeVisible();
  expect(at(page)).toBe("/evaluations");
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await toggle.click();
  await expect(page.getByText("There is no live run to choose.")).toHaveCount(
    0,
  );
});

test("a link opens after signing in", async ({ page }) => {
  const name = "linked_" + randomUUID();
  await page.goto("/");
  await page.getByLabel("Username").fill(name);
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await button(page, "Register").click();
  await devMode(page);
  for (const [address, heading] of [
    ["/evaluations", "Evaluation runs"],
    [COMPARE, "Compare two models"],
  ]) {
    await settings(page).click();
    await button(page, "Sign out").click();
    await expect(page.getByLabel("Username")).toBeVisible();
    await page.goto(address);
    await page.getByLabel("Username").fill(name);
    await page.getByLabel("Password").fill("password123");
    await button(page, "Sign in").click();
    await expect(
      page.getByRole("heading", { level: 1, name: heading }),
    ).toBeVisible();
    expect(at(page)).toBe(address);
  }
});

test("offline keeps what is on screen", async ({
  signedInPage: page,
  context,
}) => {
  await cancelled(page, "model-a");
  await cancelled(page, "model-b");
  await page.goto(COMPARE);
  await choice(page).nth(0).selectOption("Candidate");
  await choice(page).nth(1).selectOption("Baseline");
  await button(page, "Add a finding").click();
  await seen(page).fill("It undid a corrected line.");
  await button(page, "Compare the two sets").click();
  await button(page, /^Open baseline run/).click();
  await expect(opened(page)).toBeVisible();
  await context.setOffline(true);
  await refresh(page).click();
  const problem = page.getByRole("alert").filter({ hasText: "could not be" });
  await expect(problem).toBeVisible();
  await expect(verdict(page)).toBeVisible();
  await expect(opened(page).getByText("State: Cancelled")).toBeVisible();
  await expect(seen(page)).toHaveValue("It undid a corrected line.");
  await expect(choice(page).nth(0)).toHaveValue("candidate");
  await context.setOffline(false);
  await refresh(page).click();
  await expect(problem).toHaveCount(0);
  await expect(seen(page)).toHaveValue("It undid a corrected line.");
});

test("a reload keeps only what was saved", async ({ signedInPage: page }) => {
  await cancelled(page, "model-a");
  await cancelled(page, "model-b");
  await page.goto(COMPARE);
  await choice(page).nth(0).selectOption("Candidate");
  await choice(page).nth(1).selectOption("Baseline");
  await button(page, "Add a finding").click();
  await seen(page).fill("It undid a corrected line.");
  await button(page, "Compare the two sets").click();
  await button(page, "Save this qualification").click();
  await expect(
    page.getByRole("heading", { name: /^Saved qualification / }),
  ).toBeFocused();
  const stored = await page.evaluate(
    () => JSON.stringify(sessionStorage) + JSON.stringify(localStorage),
  );
  expect(stored).not.toMatch(/corrected line|candidate|model-a/);
  await page.reload();
  await expect(choice(page).nth(0)).toHaveValue("");
  await expect(seen(page)).toHaveCount(0);
  await expect(opened(page)).toHaveCount(0);
  await button(page, /^Open qualification: Not enough evidence/).click();
  await expect(verdict(page)).toContainText("Not enough evidence");
  await expect(page.getByText(/It undid a corrected line/)).toBeVisible();
});

test("the old panels keep their look", async ({ signedInPage: page }) => {
  await page.goto("/evaluations");
  await page.emulateMedia({ colorScheme: "dark" });
  const old = page.locator("[data-old]");
  await page.setViewportSize(SCREENS.phone);
  await page.addStyleTag({ content: "html { font-size: 200%; }" });
  expect(
    await old.evaluate((box) => getComputedStyle(box).backgroundColor),
  ).toBe("rgb(255, 255, 255)");
  for (const [name, close] of [
    ["Export cases", "Close export"],
    ["Import cases", "Close import"],
    ["Export training examples", "Close training examples"],
    ["Review challenge cases", "Close challenge cases"],
  ]) {
    await old.getByRole("button", { name }).click();
    await expect(old.getByRole("button", { name: close })).toBeVisible();
    await expectNoSideways(page);
    await old.getByRole("button", { name: close }).click();
  }
});

/** Compares two sets, reads the run behind them and saves, with one way of pressing. */
async function journey(
  page: Page,
  act: (control: Locator) => Promise<void>,
  choose: (select: Locator, side: "Baseline" | "Candidate") => Promise<void>,
) {
  await cancelled(page, "model-a");
  await cancelled(page, "model-b");
  await openLibrary(page, act);
  await act(place(page, "Meals"));
  await act(settings(page));
  await act(page.getByRole("link", { name: "Compare two models" }));
  await choose(choice(page).nth(0), "Candidate");
  await choose(choice(page).nth(1), "Baseline");
  await act(button(page, "Compare the two sets"));
  await expect(verdict(page)).toContainText("Not enough evidence");
  await act(button(page, /^Open candidate run/));
  await expect(title(page)).toBeFocused();
  await act(button(page, "Save this qualification"));
  await expect(
    page.getByRole("heading", { name: /^Saved qualification / }),
  ).toBeFocused();
}

test("by keyboard", async ({ signedInPage: page }) => {
  await journey(
    page,
    (control) => press(page, control),
    async (select, side) => {
      await tabTo(page, select);
      await page.keyboard.type(side);
      await expect(select).toHaveValue(side.toLowerCase());
    },
  );
});

test.describe("on a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("by touch at 390 px", async ({ signedInPage: page }) => {
    await journey(page, tap, async (select, side) => {
      await select.tap();
      await select.selectOption(side);
    });
  });
});
