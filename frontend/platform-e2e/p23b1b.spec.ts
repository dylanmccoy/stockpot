import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { register, test } from "./fixtures";
import { pressEnter } from "./keyboard";

// A run starts a process of its own, which takes seconds on a busy machine.
const RUN = { timeout: 15_000 };

const FIXTURE = "../backend/tests/fixtures/bundle_v1.json";
const NAME = /p09-synthetic-1, 2 cases, [0-9a-f]{8}/;

const panel = (page: Page) =>
  page.getByRole("region", { name: "Import evaluation bundle" });
const cases = (page: Page) =>
  page.getByRole("region", { name: "Cases in the file" });
const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
const picker = (page: Page) => page.getByLabel(/^Bundle file/);
const opened = (page: Page) => page.getByRole("region", { name: "Opened run" });

const outlined = (page: Page) =>
  page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle);
const fits = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );

test("previews, imports and replays two cases by keyboard", async ({
  signedInPage: page,
}) => {
  const press = async (name: string | RegExp) => {
    await button(page, name).focus();
    expect(await outlined(page)).toBe("solid");
    await pressEnter(button(page, name));
  };
  await page.keyboard.press("Tab");
  await press("Evaluation runs");
  await press("Import cases");
  await expect(
    panel(page).getByRole("heading", { name: "Import cases" }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(button(page, "Close import")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(picker(page)).toBeFocused();
  expect(await outlined(page)).toBe("solid");
  const chooser = page.waitForEvent("filechooser");
  await page.keyboard.press("Space");
  await (await chooser).setFiles(FIXTURE);

  await expect(cases(page).getByRole("listitem")).toHaveCount(2);
  await expect(
    cases(page).getByRole("heading", { name: "Cases in bundle_v1.json" }),
  ).toBeFocused();
  await expect(panel(page).getByText("Nothing imported yet.")).toBeVisible();
  await page.screenshot({ path: "shots/p23b1b-desktop.png", fullPage: true });
  await press("Import 2 cases");
  await expect(
    panel(page).getByText(/^Imported p09-synthetic-1/),
  ).toBeFocused();

  // A reload shows what was imported, and it can be read and replayed.
  await page.reload();
  await press(new RegExp("^Open " + NAME.source));
  const input = page.getByRole("region", {
    name: "Imported input of rep_grouped_bread",
  });
  await expect(input).toContainText("<h1>Country Bread</h1>");
  await page.screenshot({ path: "shots/p23b1b-opened.png", fullPage: true });
  await press(new RegExp("^Close " + NAME.source));
  await press("Close import");

  const manifest = page.getByRole("combobox", {
    name: "Manifest",
    exact: true,
  });
  await manifest.focus();
  expect(await outlined(page)).toBe("solid");
  await page.keyboard.press("ArrowDown");
  await expect(manifest.locator("option:checked")).toHaveText(
    new RegExp("^Imported " + NAME.source),
  );
  const baseline = page.getByRole("combobox", {
    name: "Baseline",
    exact: true,
  });
  await baseline.focus();
  await page.keyboard.press("p");
  await expect(baseline).toHaveValue("platform_cards");
  await press("Start run");
  await expect(opened(page).getByText("State: Complete")).toBeVisible(RUN);
  await expect(
    opened(page).getByText(/^Measured on imported cases/),
  ).toBeVisible();
  await expect(opened(page).getByText("Eligible cases (2)")).toBeVisible();
  await page.screenshot({ path: "shots/p23b1b-run.png", fullPage: true });
});

test("works by touch at 390 px", async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await register(page);
  await button(page, "Evaluation runs").tap();
  await button(page, "Import cases").tap();
  const choose = async (name: string, buffer: Buffer) => {
    const chooser = page.waitForEvent("filechooser");
    await picker(page).tap();
    await (
      await chooser
    ).setFiles({ name, mimeType: "application/json", buffer });
  };

  const data = await readFile(FIXTURE, "utf8");
  await choose("altered.json", Buffer.from(data.replace("at 350", "at 375")));
  await expect(
    page.getByRole("region", { name: "Problems in the file" }),
  ).toContainText("entries[0]");
  await expect(
    page.getByText("This file has problems, so it cannot be imported."),
  ).toBeVisible();
  expect(await fits(page)).toBe(true);
  await page.screenshot({
    path: "shots/p23b1b-phone-problems.png",
    fullPage: true,
  });

  await choose("bundle.json", Buffer.from(data));
  await expect(cases(page).getByRole("listitem")).toHaveCount(2);
  expect(await fits(page)).toBe(true);
  await page.screenshot({ path: "shots/p23b1b-phone.png", fullPage: true });
  await button(page, "Import 2 cases").tap();
  await expect(
    panel(page).getByText(/^Imported p09-synthetic-1/),
  ).toBeVisible();
  await button(page, new RegExp("^Open " + NAME.source)).tap();
  await expect(
    page.getByRole("article", { name: "Imported case chal_temp_conflict" }),
  ).toBeVisible();
  expect(await fits(page)).toBe(true);

  await button(page, "Close import").tap();
  const imported = page
    .getByRole("combobox", { name: "Manifest", exact: true })
    .getByRole("option", { name: /^Imported/ });
  await page
    .getByRole("combobox", { name: "Manifest", exact: true })
    .selectOption((await imported.getAttribute("value"))!);
  await button(page, "Start run").tap();
  await expect(opened(page).getByText("State: Complete")).toBeVisible(RUN);
  await context.close();
});
