import { randomUUID } from "node:crypto";
import { expect, type Page, type PlaywrightTestArgs } from "@playwright/test";
import { devMode, SCREENS, test, openLibrary } from "./fixtures";
import { correctLine, openNewest, openTools, saveImport } from "./imports";
import { pressEnter } from "./keyboard";

const source = (title: string, last: string, ingredient = "Salt") =>
  `<h1>${title}</h1><h2>Ingredients</h2><ul><li>${ingredient}</li></ul><h2>Steps</h2><ol><li>${last}</li></ol>`;

async function register(page: Page, name: string) {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill(name + randomUUID());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await devMode(page);
  await page.getByRole("button", { name: "Import recipe" }).click();
}

async function capture(page: Page, html: string) {
  await page.getByLabel("Source format").selectOption("text/html");
  await page.getByLabel("Paste source").fill(html);
  await page.getByRole("button", { name: "Capture for review" }).click();
  await openTools(page);
}

async function reopen(page: Page) {
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: "Import recipe" }).click();
  await openNewest(page);
  await openTools(page);
}

test("edits and reloads while queued, then cancels by keyboard on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await register(page, "p20_wait_");
  await capture(page, source("Soup", "HOLD then simmer"));
  const check = page.getByRole("region", { name: "Local AI check" });
  await expect(check.getByRole("status")).toContainText(
    "Waiting in the local queue",
  );
  await correctLine(page, /^Edit Salt/, "Sea salt");
  await page.getByRole("button", { name: "Save corrections" }).click();
  await expect(page.getByText(/^Your corrections are saved/)).toBeVisible();
  await reopen(page);
  await expect(
    page.getByRole("button", { name: "Edit Sea salt" }),
  ).toBeVisible();
  await expect(check.getByRole("status")).toContainText(
    "Waiting in the local queue",
  );
  await pressEnter(
    check.getByRole("button", { name: "Cancel local AI check" }),
  );
  await expect(check.getByRole("status")).toContainText("Cancelled");
  await expect(
    check.getByRole("button", { name: "Retry local AI check" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

const compareLate = async ({ page }: PlaywrightTestArgs) => {
  await register(page, "p20_done_");
  await capture(page, source("Toast", "Toast the bread", "30 g sugar"));
  await correctLine(page, /^Edit 30 g sugar/, "25 g sugar");
  await page.getByRole("button", { name: "Save corrections" }).click();
  const comparison = page.getByRole("region", { name: "Local AI comparison" });
  // What the page says stands beside what the cook made of it.
  const comparisonBesideDraft = async () => {
    await expect(comparison).toContainText("Your draft is unchanged", {
      timeout: 15_000,
    });
    await expect(comparison).toContainText("earlier version");
    await expect(comparison).toContainText("30 g sugar");
    await expect(comparison).not.toContainText("25 g sugar");
    await expect(
      page.getByRole("button", { name: "Edit 25 g sugar" }),
    ).toBeVisible();
  };
  await comparisonBesideDraft();
  await reopen(page);
  await comparisonBesideDraft();
  await expect(comparison).toContainText("Toast the bread");
  await saveImport(page);
  await expect(page.getByRole("button", { name: /^25 g sugar/ })).toBeVisible();
};
for (const [screen, viewport] of Object.entries(SCREENS))
  test.describe(screen, () => {
    test.use({ viewport });
    test("shows a late comparison beside an unchanged draft", compareLate);
  });
