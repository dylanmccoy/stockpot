import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { pressEnter } from "./keyboard";
import { openRarer, devMode, openLibrary } from "./fixtures";
import { openLine } from "./loaded";

test("regional display and scaling preserve the saved recipe", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p11_" + randomUUID());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await devMode(page);
  // A key press, unlike a click, does not wait for registration to re-enable this.
  await expect(page.getByRole("button", { name: "New recipe" })).toBeEnabled();
  await pressEnter(page.getByRole("button", { name: "New recipe" }));
  await page.getByLabel("Title").fill("Regional milk");
  await openRarer(page);
  await page.getByLabel("Source measurement convention").selectOption("metric");
  await pressEnter(page.getByRole("button", { name: "Add ingredient" }));
  await page.getByLabel("Ingredient 1").fill("1 cup milk");
  await pressEnter(page.getByRole("button", { name: "Details of 1 cup milk" }));
  await pressEnter(page.getByRole("button", { name: "This is right" }));
  await pressEnter(page.getByRole("button", { name: "Add step" }));
  await page.getByLabel("Step 1").fill("Bake at 350 °F");
  await pressEnter(page.getByRole("button", { name: "Save recipe" }));
  await expect(page.getByText("Revision 1")).toBeVisible();
  await openLine(page, "1 cup milk", pressEnter);
  await expect(
    page.getByRole("button", { name: /Convert quantity for/ }),
  ).toBeEnabled();
  await pressEnter(page.getByRole("button", { name: /Convert quantity for/ }));
  await expect(page.getByLabel("Quick display units")).toBeFocused();
  await pressEnter(page.getByRole("button", { name: /Convert quantity for/ }));
  // Closing returns focus on the next frame. Let it run, or it can take the Enter below.
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await pressEnter(page.getByRole("button", { name: "Close" }));
  // The focus goes back once the sheet is gone, and would take the Enter below.
  const opener = page
    .getByRole("region", { name: "Ingredients" })
    .getByRole("button", { name: "1 cup milk" });
  await expect(opener).toBeFocused();
  await page.getByLabel("Display units").selectOption("metric");
  await page.getByLabel("Scale factor").fill("2");
  await pressEnter(page.getByRole("button", { name: "Update measurements" }));
  await expect(page.getByText("500 ml", { exact: true })).toBeVisible();
  await expect(page.getByText("Bake at 350 °F")).toBeVisible();
  await page
    .getByLabel("Override source convention")
    .selectOption("us_customary");
  await pressEnter(page.getByRole("button", { name: "Update measurements" }));
  await expect(page.getByText("Approximately 473.1765 ml")).toBeVisible();
  await page.getByLabel("Display units").selectOption("original");
  await page.getByLabel("Scale factor").fill("1");
  await pressEnter(page.getByRole("button", { name: "Update measurements" }));
  await expect(
    page.getByLabel("Measurement display").getByText("1 cup", { exact: true }),
  ).toBeVisible();
  await page
    .getByLabel("Unit for milk 1 cup (ingredient 1, choice 1)")
    .selectOption("ml");
  await expect(
    page.getByText("Approximately 236.5882 ml", { exact: true }),
  ).toBeVisible();
  await page.getByLabel("Display units").selectOption("personal");
  await page.getByLabel("Personal units for this view").selectOption("metric");
  await pressEnter(
    page.getByRole("button", { name: "Remember personal units" }),
  );
  await expect(page.getByText("Personal units saved.")).toBeVisible();
  await pressEnter(page.getByRole("button", { name: "Convert temperature" }));
  await expect(page.getByText("Approximately 176.6667 °C")).toBeVisible();
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Regional milk" }));
  await expect(page.getByText("Revision 1")).toBeVisible();
  await expect(page.getByText("Bake at 350 °F")).toBeVisible();
  await page.getByLabel("Display units").selectOption("personal");
  await expect(page.getByLabel("Personal units for this view")).toHaveValue(
    "metric",
  );
});
