import { expect, test } from "@playwright/test";
import { pressEnter } from "./keyboard";

test("learning controls retain explicit units after a keyboard reset on a phone", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p25_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await expect(page.getByRole("button", { name: "New recipe" })).toBeVisible();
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
  await expect(page.getByLabel("Replay comparison")).toBeVisible();
  await pressEnter(page.getByRole("button", { name: "Reset personal.units" }));
  await pressEnter(page.getByRole("button", { name: "Confirm reset" }));
  await expect(page.getByText("Saved personal units")).toBeVisible();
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
});
