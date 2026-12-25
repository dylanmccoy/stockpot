import { expect, type Page, type PlaywrightTestArgs } from "@playwright/test";
import { SCREENS, register, test, settings } from "./fixtures";
import { pressEnter } from "./keyboard";

async function openLearned(page: Page) {
  await pressEnter(settings(page));
  await pressEnter(
    page.getByRole("link", { name: "Open what the app learned" }),
  );
  await page
    .getByLabel("Kind of choice")
    .selectOption("display.personal_units");
}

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
  await openLearned(page);
  await expect(page.getByText(/Saved personal units/)).toBeVisible();
  await pressEnter(page.getByRole("button", { name: "Replay rule" }));
  const replayed = page.getByLabel("Replay comparison");
  await expect(replayed).toContainText("0 correct of 3 scored, 3 abstained");
  await pressEnter(page.getByRole("button", { name: "Reset All foods" }));
  await pressEnter(
    page.getByRole("dialog").getByRole("button", { name: "Reset" }),
  );
  // The units are set in Settings, so they stay.
  await expect(
    page.getByText("What the app learned about All foods is forgotten."),
  ).toBeVisible();
  await expect(page.getByText(/Saved personal units/)).toBeVisible();
  // The choices made before the reset are still stored. A replay leaves them out.
  await pressEnter(page.getByRole("button", { name: "Replay rule" }));
  await expect(replayed).toContainText("0 correct of 0 scored, 0 abstained");
  // It changes once the server confirms, so `uncheck` would look too early.
  await page.getByRole("checkbox", { name: "Learn from what we do" }).click();
  await expect(
    page.getByRole("checkbox", { name: "Learn from what we do" }),
  ).not.toBeChecked();
  await expect(
    page.getByRole("button", { name: "Export learning" }),
  ).toBeEnabled();
  await pressEnter(page.getByRole("button", { name: "Export learning" }));
  await expect(page.getByRole("link", { name: "Download JSON" })).toBeVisible();
  await page.reload();
  await openLearned(page);
  await expect(
    page.getByRole("checkbox", { name: "Learn from what we do" }),
  ).not.toBeChecked();
  await expect(page.getByText(/Saved personal units/)).toBeVisible();
};
for (const [screen, viewport] of Object.entries(SCREENS))
  test.describe(screen, () => {
    test.use({ viewport });
    test(
      "learning controls retain explicit units after a keyboard reset",
      resetLearning,
    );
  });
