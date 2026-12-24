import { expect, type Page } from "@playwright/test";
import { register, test } from "./fixtures";
import { pressEnter } from "./keyboard";

const save = (page: Page) =>
  page.getByRole("button", { name: "Save stock change" });
const undo = (page: Page, line: string) =>
  page
    .getByRole("listitem")
    .filter({ hasText: line })
    .getByRole("button", { name: "Reverse change" });

/** The outline a keyboard user sees on the control in focus. */
const outlined = (page: Page) =>
  page.evaluate(() => {
    const style = getComputedStyle(document.activeElement!);
    return style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0;
  });

test("set and undo a level by keyboard", async ({ signedInPage: page }) => {
  await pressEnter(
    page.getByRole("button", { name: "Food stock", exact: true }),
  );
  await pressEnter(
    page.getByRole("button", { name: "Browse tracking settings" }),
  );
  await pressEnter(page.getByRole("button", { name: /^Salt · presence/ }));
  const level = page.getByLabel("Level");
  await level.focus();
  await page.keyboard.press("H");
  await expect(level).toHaveValue("half");
  expect(await outlined(page)).toBe(true);
  // From the level to Save goes over Estimated and Reason, and nothing is typed.
  for (const next of [
    page.getByLabel("Estimated"),
    page.getByLabel("Reason"),
    save(page),
  ]) {
    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
    expect(await outlined(page)).toBe(true);
  }
  await pressEnter(save(page));
  await expect(page.getByText("Stock change saved.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit Half" })).toBeVisible();
  await expect(level).toHaveValue("half");
  await undo(page, "Set to Half").focus();
  expect(await outlined(page)).toBe(true);
  await pressEnter(undo(page, "Set to Half"));
  await expect(
    page.getByRole("button", { name: "Edit Unknown" }),
  ).toBeVisible();
  await expect(
    page.getByRole("listitem").filter({ hasText: "Half → Unknown" }),
  ).toContainText("Undone");
});

test.describe("on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("set and undo a level by touch at 390 px, then reload", async ({
    page,
  }) => {
    await register(page);
    const open = async () => {
      await page.getByRole("button", { name: "Food stock", exact: true }).tap();
      await page
        .getByRole("button", { name: "Browse tracking settings" })
        .tap();
      await page.getByRole("button", { name: /^Salt · presence/ }).tap();
    };
    await open();
    for (const [level, line] of [
      ["Full", "Set to Full"],
      ["A little", "Set to A little"],
    ]) {
      await page.getByLabel("Level").selectOption(level);
      await save(page).tap();
      await expect(
        page.getByRole("listitem").filter({ hasText: line }),
      ).toBeVisible();
    }
    await undo(page, "Set to A little").tap();
    await expect(page.getByRole("button", { name: "Edit Full" })).toBeVisible();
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
    await open();
    await expect(page.getByRole("button", { name: "Edit Full" })).toBeVisible();
    await expect(page.getByLabel("Level")).toHaveValue("full");
    await expect(
      page.getByRole("listitem").filter({ hasText: "A little → Full" }),
    ).toContainText("Undone");
  });
});
