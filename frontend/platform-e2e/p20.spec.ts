import { randomUUID } from "node:crypto";
import {
  expect,
  test,
  type Page,
  type PlaywrightTestArgs,
} from "@playwright/test";
import { SCREENS } from "./fixtures";
import { pressEnter } from "./keyboard";

const source = (title: string, last: string) =>
  `<h1>${title}</h1><h2>Ingredients</h2><ul><li>Salt</li></ul><h2>Steps</h2><ol><li>${last}</li></ol>`;

async function register(page: Page, name: string) {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill(name + randomUUID());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await page.getByRole("button", { name: "Import recipe" }).click();
}

async function capture(page: Page, html: string) {
  await page.getByLabel("Source format").selectOption("text/html");
  await page.getByLabel("Paste source").fill(html);
  await page.getByRole("button", { name: "Capture for review" }).click();
}

async function reopen(page: Page) {
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).click();
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page.getByRole("button", { name: "Load saved imports" }).click();
  await page.getByRole("button", { name: /Import .*review/ }).click();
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
  await page.getByLabel("Ingredient 1").fill("Sea salt");
  await page.getByRole("button", { name: "Save review corrections" }).click();
  await expect(page.getByLabel("Ingredient 1")).toHaveValue("Sea salt");
  await reopen(page);
  await expect(page.getByLabel("Ingredient 1")).toHaveValue("Sea salt");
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
  await capture(page, source("Toast", "Toast the bread"));
  await page.getByLabel("Ingredient 1").fill("Flaky salt");
  await page.getByRole("button", { name: "Save review corrections" }).click();
  const comparison = page.getByRole("region", { name: "Local AI comparison" });
  await expect(comparison).toContainText("Your draft is unchanged", {
    timeout: 15_000,
  });
  await expect(comparison).toContainText("earlier version");
  await expect(comparison).toContainText("Salt");
  await expect(page.getByLabel("Ingredient 1")).toHaveValue("Flaky salt");
  await reopen(page);
  await expect(comparison).toContainText("Toast the bread");
  await page.getByRole("button", { name: "Approve and save recipe" }).click();
  await expect(page.getByText("Status · approved")).toBeVisible();
};
for (const [screen, viewport] of Object.entries(SCREENS))
  test.describe(screen, () => {
    test.use({ viewport });
    test("shows a late comparison beside an unchanged draft", compareLate);
  });
