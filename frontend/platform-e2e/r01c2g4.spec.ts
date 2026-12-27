import { readFileSync } from "node:fs";
import { expect, type Locator, type Page } from "@playwright/test";
import { button, call } from "./dinners";
import { DEVICES, register, test } from "./fixtures";
import { fromMenu, recipeLoaded } from "./loaded";
import { details, listed, openShopping, typed } from "./shopping";

// R01C2-G4. A tap beside a question over a sheet means no, and presses nothing in the sheet.

test.use({ viewport: DEVICES.phone, hasTouch: true, isMobile: true });

const popup = (page: Page, name: string) =>
  page.getByRole("dialog", { name, exact: true });
/** Taps where a control behind the question is. Gives what the page has sent since. */
async function tapBehind(page: Page, asks: Locator, control: Locator) {
  await expect(asks).toBeVisible();
  // Two of them would make the page nearly black.
  await expect(page.locator("[data-beside]")).toHaveCount(2);
  await expect(page.locator("[data-beside]").last()).toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0)",
  );
  const { x, y, width, height } = (await control.boundingBox())!;
  const at = [x + width / 2, y + height / 2] as const;
  const box = (await asks.boundingBox())!;
  expect(at[1] < box.y || at[1] > box.y + box.height).toBe(true);
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") sent.push(request.method());
  });
  await page.touchscreen.tap(...at);
  await expect(asks).toHaveCount(0);
  return sent;
}

test("Save photo behind a question", async ({ page }) => {
  await register(page, { chef: true });
  const { id } = await call<{ id: string }>(page, "POST", "/recipes", {
    document: {
      title: "Stew",
      ingredients: [{ id: "temp:onion", text: "1 onion" }],
      steps: [{ text: "Fry." }],
    },
  });
  await page.goto("/recipes/" + id);
  await recipeLoaded(page);
  const sheet = popup(page, "Change picture");
  // No role finds it behind a question, as no screen reader does.
  const save = page.locator("[data-sheet] button", { hasText: "Save photo" });
  const choose = async (name: string, mimeType: string) => {
    await fromMenu(page, "Change picture");
    await sheet.locator("input[type=file]:not([capture])").setInputFiles({
      ...{ name, mimeType },
      buffer: readFileSync(new URL("images/" + name, import.meta.url)),
    });
    await expect(sheet.getByRole("application")).toBeVisible();
  };
  const saved = () => call<object>(page, "GET", `/recipes/${id}/picture`);
  await choose("rotated-photo.jpg", "image/jpeg");
  await save.tap();
  await expect(sheet).toHaveCount(0);
  const before = await saved();
  await choose("screenshot.png", "image/png");
  for (const [press, title] of [
    ["Close", "Close without saving?"],
    ["Back", "Go back without saving?"],
  ]) {
    await sheet.getByRole("button", { name: press, exact: true }).tap();
    expect(await tapBehind(page, popup(page, title), save)).toEqual([]);
    await expect(sheet.getByRole("application")).toBeVisible();
    expect(await saved()).toEqual(before);
  }
  await save.tap();
  await expect(sheet).toHaveCount(0);
  expect(await saved()).not.toEqual(before);
});

test("Save of a shopping line behind a question", async ({ page }) => {
  await register(page, { chef: true });
  await typed(page, "salt");
  await openShopping(page);
  await details(page, "salt").tap();
  const amount = page.getByLabel("Amount", { exact: true });
  await amount.fill("3");
  await button(page, "Remove salt").tap();
  const asks = popup(page, "Remove salt?");
  const save = page.locator("[data-sheet] [type=submit]");
  expect(await tapBehind(page, asks, save)).toEqual([]);
  await expect(amount).toHaveValue("3");
  expect((await listed(page)).items[0].amount).toBeNull();
  await save.tap();
  await expect.poll(async () => (await listed(page)).items[0].amount).toBe("3");
});
