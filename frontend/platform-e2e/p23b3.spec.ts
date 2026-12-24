import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { apiUrl } from "./api-url";
import { register, test, openLibrary } from "./fixtures";
import { pressEnter } from "./keyboard";

// The two P09 cases as one file. The backend test spells out its lines.
const SHA = "4b0330c5cc8a6022ed6ece095e6d01c3290fad0838dfc538fb73ac2eabbdceee";

const panel = (page: Page) =>
  page.getByRole("region", { name: "Training examples" });
const shown = (page: Page) =>
  page.getByRole("region", { name: "Training preview" });
const box = (page: Page, name: RegExp | string) =>
  page.getByRole("checkbox", { name });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const why = (page: Page, id: string) =>
  page.getByRole("textbox", { name: `Why ${id} may be used for training` });

async function openPanel(page: Page) {
  await openLibrary(page);
  await button(page, "Evaluation runs").click();
  await button(page, "Export training examples").click();
  await expect(box(page, /^Use rep_grouped_bread/)).toBeVisible();
}

async function allow(page: Page, id: string) {
  await button(page, `Allow ${id} for training`).click();
  await why(page, id).fill("We wrote this page ourselves");
  await button(page, `Save consent for ${id}`).click();
  await expect(box(page, new RegExp("^Use " + id))).toBeEnabled();
}

test("allows two cases, reloads, downloads them and revokes one", async ({
  signedInPage: page,
}) => {
  await openPanel(page);
  await expect(
    panel(page).getByRole("checkbox", { checked: true }),
  ).toHaveCount(0);
  await expect(box(page, /^Use rep_grouped_bread/)).toBeDisabled();
  await allow(page, "rep_grouped_bread");
  await allow(page, "chal_temp_conflict");

  await page.reload();
  await openPanel(page);
  await expect(
    panel(page).getByText(
      /^Training use allowed by fixture_.+\(decision 1\)\. Reason: We wrote this page ourselves$/,
    ),
  ).toHaveCount(2);
  await expect(
    panel(page).getByRole("checkbox", { checked: true }),
  ).toHaveCount(0);
  await box(page, /^Use rep_grouped_bread/).check();
  await box(page, /^Use chal_temp_conflict/).check();
  await button(page, "Preview training examples").click();
  await expect(shown(page).getByRole("article")).toHaveCount(2);
  await expect(button(page, "Download training examples")).toBeDisabled();
  await box(page, "I reviewed the example rep_grouped_bread").check();
  await box(page, "I reviewed the example chal_temp_conflict").check();
  await page.screenshot({ path: "shots/p23b3-desktop.png", fullPage: true });
  const download = page.waitForEvent("download");
  await button(page, "Download training examples").click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("stockpot-training-examples-v1.jsonl");
  const bytes = await readFile(await file.path());
  expect(bytes.length).toBe(2710);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(SHA);

  // Another tab revokes one case, so the reviewed file may no longer leave.
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const revoked = await page.request.post(
    apiUrl + "/api/training-consents/revoke",
    {
      data: {
        operation_id: randomUUID(),
        manifest_id: "p09",
        case_id: "rep_grouped_bread",
        version: 1,
      },
      headers: { Authorization: "Bearer " + token },
    },
  );
  expect(revoked.ok()).toBe(true);
  await button(page, "Download training examples").click();
  await expect(panel(page).getByRole("alert")).toContainText("not allowed now");
  await expect(shown(page)).toBeHidden();
  await expect(
    panel(page).getByText(/^Training use revoked by fixture_.+\(decision 2\)/),
  ).toBeVisible();
  await expect(box(page, /^Use chal_temp_conflict/)).toBeChecked();
  await page.screenshot({ path: "shots/p23b3-refused.png", fullPage: true });
});

test("cancelling downloads nothing", async ({ signedInPage: page }) => {
  let downloads = 0;
  page.on("download", () => downloads++);
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route("**/api/training-exports/download", async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  await openPanel(page);
  await allow(page, "rep_grouped_bread");
  await box(page, /^Use rep_grouped_bread/).check();
  await button(page, "Preview training examples").click();
  await box(page, "I reviewed the example rep_grouped_bread").check();
  const answered = page.waitForResponse("**/api/training-exports/download");
  await button(page, "Download training examples").click();
  await expect(shown(page).getByText("Preparing the file…")).toBeVisible();
  await button(page, "Cancel training preview").click();
  await expect(shown(page)).toBeHidden();
  release();
  await (await answered).finished();
  // eslint-disable-next-line no-restricted-syntax -- Nothing shows that no download starts.
  await page.waitForTimeout(300);
  expect(downloads).toBe(0);
});

test("works on a phone by touch and by keyboard", async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await register(page);

  await button(page, "Evaluation runs").tap();
  await button(page, "Export training examples").tap();
  await button(page, "Allow rep_grouped_bread for training").tap();
  await why(page, "rep_grouped_bread").fill("We wrote this page ourselves");
  await button(page, "Save consent for rep_grouped_bread").tap();
  await box(page, /^Use rep_grouped_bread/).tap();
  await button(page, "Preview training examples").tap();
  await box(page, "I reviewed the example rep_grouped_bread").tap();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({ path: "shots/p23b3-phone.png", fullPage: true });
  let download = page.waitForEvent("download");
  await button(page, "Download training examples").tap();
  await download;
  await button(page, "Cancel training preview").tap();
  await expect(button(page, "Preview training examples")).toBeFocused();
  await button(page, "Revoke training use of rep_grouped_bread").tap();
  await expect(panel(page).getByText(/\(decision 2\)/)).toBeVisible();
  await button(page, "Close training examples").tap();

  // The same by keyboard, with the focus visible on each control.
  const outlined = async (control: ReturnType<typeof button>) =>
    expect(
      await control.evaluate((node) => getComputedStyle(node).outlineStyle),
    ).toBe("solid");
  const press = async (name: string) => {
    const control = button(page, name);
    await control.focus();
    await outlined(control);
    await pressEnter(control);
  };
  const toggle = async (name: RegExp | string) => {
    await box(page, name).focus();
    await page.keyboard.press("Space");
    await expect(box(page, name)).toBeChecked();
    await outlined(box(page, name));
  };
  await expect(button(page, "Export training examples")).toBeFocused();
  // The browser shows a focus outline once a key moves the focus.
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await press("Export training examples");
  await expect(
    panel(page).getByRole("heading", { name: "Training examples" }),
  ).toBeFocused();
  await press("Allow chal_temp_conflict for training");
  await expect(why(page, "chal_temp_conflict")).toBeFocused();
  await outlined(why(page, "chal_temp_conflict"));
  await page.keyboard.type("We wrote it");
  await page.keyboard.press("Tab");
  await expect(
    button(page, "Save consent for chal_temp_conflict"),
  ).toBeFocused();
  await press("Save consent for chal_temp_conflict");
  await expect(panel(page).getByText(/Reason: We wrote it$/)).toBeFocused();
  await toggle(/^Use chal_temp_conflict/);
  await press("Preview training examples");
  await expect(
    shown(page).getByRole("heading", { name: "Training preview" }),
  ).toBeFocused();
  await toggle("I reviewed the example chal_temp_conflict");
  download = page.waitForEvent("download");
  await press("Download training examples");
  await download;
  await press("Cancel training preview");
  await expect(shown(page)).toBeHidden();
  await press("Revoke training use of chal_temp_conflict");
  await expect(
    panel(page)
      .getByText(/^Training use revoked/)
      .last(),
  ).toBeVisible();
  await context.close();
});
