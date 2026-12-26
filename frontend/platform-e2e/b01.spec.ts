import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, type Locator } from "@playwright/test";
import { apiUrl } from "./api-url";
import { SCREENS, tabToken, test, openLibrary } from "./fixtures";
import { fromMenu, recipeLoaded, settingsLoaded } from "./loaded";

const shots = "shots/b01";
const DARK = "rgb(27, 18, 12)";
const LIGHT = "rgb(255, 255, 255)";

const theme = (page: Page, name: string) =>
  page
    .getByRole("group", { name: "Theme" })
    .getByRole("button", { name, exact: true });

/** Load the page again and open the recipe in kitchen view. */
async function openKitchen(
  page: Page,
  press: (target: Locator) => Promise<void>,
) {
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: "Lentil soup" }).click();
  await recipeLoaded(page);
  await fromMenu(page, "Kitchen view", press);
  await settingsLoaded(page);
  await press(page.getByText("Kitchen settings"));
}
const background = (page: Page, color: string) =>
  expect(page.locator("body")).toHaveCSS("background-color", color);

/** Follow the device, choose Dark, then follow it again and reload. */
async function followed(
  page: Page,
  press: (target: Locator) => Promise<void>,
  name: string,
) {
  const token = await tabToken(page);
  const made = await page.request.post(apiUrl + "/api/recipes", {
    headers: { Authorization: "Bearer " + token },
    data: {
      operation_id: randomUUID(),
      document: {
        title: "Lentil soup",
        ingredients: [{ text: "300 g red lentils" }],
        steps: [{ text: "Simmer for 25 minutes." }],
      },
    },
  });
  expect(made.ok()).toBe(true);
  const saves: string[] = [];
  page.on("request", (sent) => {
    if (sent.method() === "PUT") saves.push(sent.postDataJSON().theme);
  });
  await page.emulateMedia({ colorScheme: "dark" });
  await openKitchen(page, press);
  await expect(theme(page, "Same as device")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await background(page, DARK);
  await page.screenshot({ path: `${shots}/${name}-device-dark.png` });
  // The device changes while the page is open.
  await page.emulateMedia({ colorScheme: "light" });
  await background(page, LIGHT);
  await page.screenshot({ path: `${shots}/${name}-device-light.png` });
  expect(saves).toEqual([]);

  // A chosen theme stays.
  await press(theme(page, "Dark"));
  await expect(page.getByText("Settings saved.")).toBeVisible();
  await background(page, DARK);
  await press(theme(page, "Same as device"));
  await background(page, LIGHT);
  await expect.poll(() => saves).toEqual(["dark", "device"]);
  await expect(page.getByText("Settings saved.")).toBeVisible();
  await openKitchen(page, press);
  await expect(theme(page, "Same as device")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await background(page, LIGHT);
  await press(theme(page, "Dark"));
  await expect(page.getByText("Settings saved.")).toBeVisible();
  await openKitchen(page, press);
  await background(page, DARK);
}

test.describe("on a phone", () => {
  test.use({ viewport: SCREENS.phone, hasTouch: true, isMobile: true });
  test("the kitchen theme follows the device, by touch", async ({
    signedInPage: page,
  }) => {
    await followed(page, (target) => target.tap(), "phone");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  });
});

test("the kitchen theme follows the device, by keyboard", async ({
  signedInPage: page,
}) => {
  /** Tab from the start of the page to a control, and press it only if its focus shows. Arrows go through a menu. */
  const press = async (target: Locator) => {
    await target.waitFor();
    const item = (await target.getAttribute("role")) === "menuitem";
    const reached = () =>
      target.evaluate((control) =>
        (control.closest("summary") ?? control).matches(":focus-visible"),
      );
    for (let tabs = 0; !(await reached()); tabs++) {
      expect(tabs, "The control can be reached by keyboard").toBeLessThan(80);
      await page.keyboard.press(item ? "ArrowDown" : "Tab");
    }
    const outline = await target.evaluate(
      (control) =>
        getComputedStyle(control.closest("summary") ?? control).outlineStyle,
    );
    expect(outline).not.toBe("none");
    await page.keyboard.press("Enter");
  };
  await followed(page, press, "desktop");
});
