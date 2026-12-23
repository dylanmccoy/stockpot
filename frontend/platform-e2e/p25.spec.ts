import { expect, type PlaywrightTestArgs } from "@playwright/test";
import { SCREENS, register, test } from "./fixtures";
import { pressEnter } from "./keyboard";

const resetLearning = async ({ page, request }: PlaywrightTestArgs) => {
  await register(page);
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  for (const [index, mode] of ["metric", "us", "metric"].entries()) {
    const saved = await request.post("/api/preferences/display", {
      headers,
      data: { operation_id: "display-" + index, mode },
    });
    expect(saved.ok()).toBeTruthy();
  }
  await pressEnter(page.getByRole("button", { name: "Learning preferences" }));
  await page.getByLabel("Capability").selectOption("display.personal_units");
  await expect(page.getByText("Saved personal units")).toBeVisible();
  await pressEnter(page.getByRole("button", { name: "Replay rule" }));
  const replayed = page.getByLabel("Replay comparison");
  await expect(replayed).toContainText("0 correct of 3 scored, 3 abstained");
  await pressEnter(page.getByRole("button", { name: "Reset personal.units" }));
  await pressEnter(page.getByRole("button", { name: "Confirm reset" }));
  await expect(page.getByText("Saved personal units")).toBeVisible();
  // The choices made before the reset are still stored. A replay leaves them out.
  await pressEnter(page.getByRole("button", { name: "Replay rule" }));
  await expect(replayed).toContainText("0 correct of 0 scored, 0 abstained");
  await page.getByRole("checkbox", { name: "Enable learning" }).uncheck();
  await expect(
    page.getByRole("checkbox", { name: "Enable learning" }),
  ).not.toBeChecked();
  await expect(
    page.getByRole("button", { name: "Export learning" }),
  ).toBeEnabled();
  await pressEnter(page.getByRole("button", { name: "Export learning" }));
  await expect(page.getByRole("link", { name: "Download JSON" })).toBeVisible();
  await page.reload();
  await pressEnter(page.getByRole("button", { name: "Load library" }));
  await expect(
    page.getByRole("button", { name: "Learning preferences" }),
  ).toBeEnabled();
  await pressEnter(page.getByRole("button", { name: "Learning preferences" }));
  await page.getByLabel("Capability").selectOption("display.personal_units");
  await expect(
    page.getByRole("checkbox", { name: "Enable learning" }),
  ).not.toBeChecked();
  await expect(page.getByText("Saved personal units")).toBeVisible();
};
for (const [screen, viewport] of Object.entries(SCREENS))
  test.describe(screen, () => {
    test.use({ viewport });
    test(
      "learning controls retain explicit units after a keyboard reset",
      resetLearning,
    );
  });
