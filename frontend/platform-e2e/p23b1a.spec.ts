import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { apiUrl } from "./api-url";
import { register, test, openLibrary } from "./fixtures";
import { pressEnter } from "./keyboard";

// The two-case file that P23B1b imports, and the file this journey must save.
const FIXTURE = "../backend/tests/fixtures/bundle_v1.json";
const SHA = "677f59b9abdca198ff9bf1c3829f2a189e998266f9c8323524a809aaa0f34263";

const panel = (page: Page) =>
  page.getByRole("region", { name: "Evaluation bundle" });
const shown = (page: Page) =>
  page.getByRole("region", { name: "Bundle preview" });
const box = (page: Page, name: RegExp | string) =>
  page.getByRole("checkbox", { name });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

async function api(page: Page, path: string, method = "GET", data?: unknown) {
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  return page.request.fetch(apiUrl + "/api" + path, {
    method,
    data: data as string | object | undefined,
    headers: {
      Authorization: "Bearer " + token,
      ...(typeof data === "string"
        ? { "Content-Type": "text/html", "X-Operation-Key": randomUUID() }
        : {}),
    },
  });
}

/** Saves a page that holds an email address, and returns its import. */
async function saveSource(page: Page, title: string) {
  const response = await api(
    page,
    "/imports",
    "POST",
    `<h1>${title}</h1><p>1 cup oats. Ask cook@home.example.</p>`,
  );
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()).id as string;
}

async function openPanel(page: Page) {
  await openLibrary(page);
  await button(page, "Evaluation runs").click();
  await button(page, "Export cases").click();
  await expect(box(page, /^rep_grouped_bread/)).toBeVisible();
}

test("previews, reviews and downloads two cases", async ({
  signedInPage: page,
}) => {
  await openPanel(page);
  await expect(
    panel(page).getByRole("checkbox", { checked: true }),
  ).toHaveCount(0);
  await box(page, /^rep_grouped_bread/).check();
  await box(page, /^chal_temp_conflict/).check();
  await button(page, "Preview bundle").click();
  await expect(shown(page).getByRole("article")).toHaveCount(2);
  await expect(
    shown(page).getByRole("region", { name: "Input of rep_grouped_bread" }),
  ).toContainText("<h1>Country Bread</h1>");
  await expect(button(page, "Download bundle")).toBeDisabled();
  await expect(shown(page).getByText("2 of 2 still to review.")).toBeVisible();
  await box(page, "I reviewed rep_grouped_bread").check();
  await box(page, "I reviewed chal_temp_conflict").check();
  await page.screenshot({
    path: "shots/p23b1a-desktop.png",
    fullPage: true,
  });

  const download = page.waitForEvent("download");
  await button(page, "Download bundle").click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("stockpot-evaluation-bundle-v1.json");
  const bytes = await readFile(await file.path());
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(SHA);
  expect(bytes.equals(await readFile(FIXTURE))).toBe(true);

  // Nothing is kept: a reload starts empty.
  await page.reload();
  await openPanel(page);
  await expect(
    panel(page).getByRole("checkbox", { checked: true }),
  ).toHaveCount(0);
});

test("cancelling downloads nothing", async ({ signedInPage: page }) => {
  let downloads = 0;
  page.on("download", () => downloads++);
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route("**/api/evaluation-bundles/export", async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  await openPanel(page);
  await box(page, /^rep_grouped_bread/).check();
  await button(page, "Preview bundle").click();
  await box(page, "I reviewed rep_grouped_bread").check();
  const answered = page.waitForResponse("**/api/evaluation-bundles/export");
  await button(page, "Download bundle").click();
  await expect(shown(page).getByText("Preparing the file…")).toBeVisible();
  await button(page, "Cancel preview").click();
  await expect(shown(page)).toBeHidden();
  release();
  await (await answered).finished();
  await expect(box(page, /^rep_grouped_bread/)).toBeChecked();
  // eslint-disable-next-line no-restricted-syntax -- Nothing shows that no download starts.
  await page.waitForTimeout(300);
  expect(downloads).toBe(0);
});

test("a source is redacted, reviewed apart and refused once deleted", async ({
  signedInPage: page,
}) => {
  const id = await saveSource(page, "Porridge");
  await openPanel(page);
  await box(page, /^rep_jsonld_soup/).check();
  await box(page, /^Attach Porridge/).check();
  await button(page, "Preview bundle").click();
  const source = shown(page).getByRole("article", { name: /^Source Porridge/ });
  await expect(source).toContainText("Ask [REDACTED].");
  await expect(source).toContainText("Source text: email address (1)");
  await box(page, "I reviewed rep_jsonld_soup").check();
  await expect(shown(page).getByText("1 of 2 still to review.")).toBeVisible();
  await box(page, /^I reviewed the source Porridge/).check();

  const removed = await api(page, "/imports/" + id, "DELETE", {
    operation_id: randomUUID(),
  });
  expect(removed.ok()).toBe(true);
  await button(page, "Download bundle").click();
  await expect(panel(page).getByRole("alert")).toContainText("was not found");
  await expect(
    panel(page).getByText(/^No longer available, so not selected: Porridge/),
  ).toBeVisible();
  await expect(box(page, /^rep_jsonld_soup/)).toBeChecked();
  await page.screenshot({ path: "shots/p23b1a-refused.png", fullPage: true });
});

test("works on a phone by touch and by keyboard", async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await register(page);
  await saveSource(page, "Porridge");

  await button(page, "Evaluation runs").tap();
  await button(page, "Export cases").tap();
  await box(page, /^rep_grouped_bread/).tap();
  await box(page, /^Attach Porridge/).tap();
  await button(page, "Preview bundle").tap();
  await box(page, "I reviewed rep_grouped_bread").tap();
  await box(page, /^I reviewed the source Porridge/).tap();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({ path: "shots/p23b1a-phone.png", fullPage: true });
  let download = page.waitForEvent("download");
  await button(page, "Download bundle").tap();
  await download;
  await button(page, "Cancel preview").tap();
  await expect(button(page, "Preview bundle")).toBeFocused();
  await button(page, "Close export").tap();

  // The same by keyboard, with the focus visible on each control.
  const press = async (name: string) => {
    const control = button(page, name);
    await control.focus();
    expect(
      await control.evaluate((node) => getComputedStyle(node).outlineStyle),
    ).toBe("solid");
    await pressEnter(control);
  };
  const toggle = async (name: RegExp | string) => {
    await box(page, name).focus();
    await page.keyboard.press("Space");
    await expect(box(page, name)).toBeChecked();
    expect(
      await box(page, name).evaluate(
        (node) => getComputedStyle(node).outlineStyle,
      ),
    ).toBe("solid");
  };
  await expect(button(page, "Export cases")).toBeFocused();
  // The browser shows a focus outline once a key moves the focus.
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await press("Export cases");
  await expect(
    panel(page).getByRole("heading", { name: "Export cases" }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(button(page, "Close export")).toBeFocused();
  await toggle(/^chal_temp_conflict/);
  await press("Preview bundle");
  await expect(
    shown(page).getByRole("heading", { name: "Bundle preview" }),
  ).toBeFocused();
  // The long text can be scrolled without a mouse.
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("region", { name: "Input of chal_temp_conflict" }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(box(page, "I reviewed chal_temp_conflict")).toBeFocused();
  await toggle("I reviewed chal_temp_conflict");
  download = page.waitForEvent("download");
  await press("Download bundle");
  await download;
  await press("Cancel preview");
  await expect(shown(page)).toBeHidden();
  await context.close();
});
