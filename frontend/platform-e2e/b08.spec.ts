import { expect, type Page } from "@playwright/test";
import { register, tap, test } from "./fixtures";
import { pressEnter } from "./keyboard";
import { historyLine, openFood, openPart, saveChange } from "./pantry";

const undo = (page: Page, line: string) =>
  historyLine(page, line).getByRole("button", { name: /^Undo/ });

/** The outline a keyboard user sees on the control in focus. */
const outlined = (page: Page) =>
  page.evaluate(() => {
    const style = getComputedStyle(document.activeElement!);
    return style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0;
  });

test("set and undo a level by keyboard", async ({ signedInPage: page }) => {
  const salt = await openFood(page, "Salt", pressEnter);
  await openPart(page, "Exact change", pressEnter);
  const level = page.getByLabel("Level", { exact: true });
  await level.focus();
  await page.keyboard.press("H");
  await expect(level).toHaveValue("half");
  expect(await outlined(page)).toBe(true);
  // From the level to Save goes over the estimate and Reason, and nothing is typed.
  for (const next of [
    page.getByLabel("This is an estimate"),
    page.getByLabel("Reason"),
    saveChange(page),
  ]) {
    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
    expect(await outlined(page)).toBe(true);
  }
  await pressEnter(saveChange(page));
  await expect(
    page.getByText("Salt was set to Half.", { exact: true }),
  ).toBeVisible();
  await expect(salt).toContainText("Half");
  await expect(level).toHaveValue("half");
  await openPart(page, "History", pressEnter);
  await undo(page, "Set Unknown → Half").focus();
  expect(await outlined(page)).toBe(true);
  await pressEnter(undo(page, "Set Unknown → Half"));
  // Its only change was taken back.
  await expect(salt).toContainText("Not in stock yet");
  await expect(historyLine(page, "Half → Unknown")).toContainText("Undone");
});

test.describe("on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("set and undo a level by touch at 390 px, then reload", async ({
    page,
  }) => {
    await register(page);
    const salt = await openFood(page, "Salt", tap);
    await openPart(page, "History", tap);
    const levels = page.getByRole("group", { name: /^How much there is/ });
    for (const [level, line] of [
      ["Full", "Set Unknown → Full"],
      ["A little", "Set Full → A little"],
    ]) {
      await levels.getByRole("button", { name: level, exact: true }).tap();
      await expect(historyLine(page, line)).toBeVisible();
    }
    await undo(page, "Set Full → A little").tap();
    await expect(salt).toContainText("Full");
    // The words fit, so nothing makes the page scroll sideways.
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    await page.screenshot({ path: "shots/b08-phone-390.png", fullPage: true });
    await page.reload();
    await openFood(page, "Salt", tap);
    await openPart(page, "History", tap);
    await expect(salt).toContainText("Full");
    await expect(
      levels.getByRole("button", { name: "Full", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(historyLine(page, "A little → Full")).toContainText("Undone");
  });
});
