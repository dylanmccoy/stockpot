import { expect, test } from "@playwright/test";

const CORE_YAML = `version: 1
title: Herb omelet fixture
ingredient_groups:
  - id: g1
    title: Base
  - id: g2
    title: Finish
ingredients:
  - id: i1
    group: g1
    original: "2 large eggs, beaten"
  - id: i2
    group: g1
    original: "1 pinch flaky salt"
  - id: i3
    group: g2
    original: "1 pinch flaky salt"
  - id: i4
    group: g2
    original: "1 splash cream — eyeball it"
    unresolved: true
instruction_groups:
  - id: m1
    title: Cook
steps:
  - id: s1
    group: m1
    text: "Whisk eggs and salt."
  - id: s2
    group: m1
    text: "Cook gently."
    optional: true
`;

test("import, validate, persist across reload, export, no-op save, cancel, and mobile check", async ({
  page,
}) => {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill(`p08_${Date.now()}`);
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await expect(
    page.getByRole("button", { name: "Import YAML / JSON" }),
  ).toBeVisible();

  // Import invalid YAML first -> shows path + hint, preserves input
  await page.getByRole("button", { name: "Import YAML / JSON" }).click();
  const badYaml = "version: 2\ntitle: Bad version\n";
  await page.getByLabel("Recipe YAML document").fill(badYaml);
  await page.getByRole("button", { name: "Validate preview" }).click();
  await expect(page.getByRole("alert")).toContainText("version");
  await expect(page.getByRole("alert")).toContainText("Hint:");
  await expect(page.getByLabel("Recipe YAML document")).toHaveValue(badYaml);
  await expect(
    page.getByRole("button", { name: "Approve import" }),
  ).toBeDisabled();

  // Replace with valid core fixture -> preview -> approve
  await page.getByLabel("Recipe YAML document").fill(CORE_YAML);
  await page.getByRole("button", { name: "Validate preview" }).click();
  await expect(page.getByRole("status")).toContainText("Herb omelet fixture");
  await expect(page.getByRole("status")).toContainText("9 remapped");
  await expect(page.getByRole("status")).toContainText("Unresolved lines: 1");
  await page.getByRole("button", { name: "Approve import" }).click();

  await expect(
    page.getByRole("heading", { name: "Herb omelet fixture" }),
  ).toBeVisible();
  await expect(page.getByText("Revision 1")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Base" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Finish" })).toBeVisible();
  await expect(page.getByText("1 pinch flaky salt")).toHaveCount(2);
  await expect(
    page.getByText("unresolved — excluded from calculations"),
  ).toBeVisible();

  // Persistence after reload
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).click();
  await page.getByRole("button", { name: "Herb omelet fixture" }).click();
  await expect(page.getByText("Revision 1")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Base" })).toBeVisible();
  await expect(page.getByText("1 pinch flaky salt")).toHaveCount(2);

  // Export YAML and JSON views
  await page.getByRole("button", { name: "Export YAML" }).click();
  await expect(page.getByLabel("Exported YAML")).toContainText(
    "Herb omelet fixture",
  );
  await page.getByRole("button", { name: "Close" }).click();

  await page.getByRole("button", { name: "Export JSON" }).click();
  await expect(page.getByLabel("Exported JSON")).toContainText(
    '"version": 1',
  );
  await page.getByRole("button", { name: "Close" }).click();

  // Unchanged YAML save creates NO revision
  await page.getByRole("button", { name: "Edit YAML / JSON" }).click();
  await page.getByRole("button", { name: "Validate preview" }).click();
  await expect(page.getByRole("status")).toContainText(
    "will not create a new revision",
  );
  await page.getByRole("button", { name: "Approve save" }).click();
  await expect(page.getByText("Revision 1")).toBeVisible();

  // Cancel editor creates NO revision
  await page.getByRole("button", { name: "Edit YAML / JSON" }).click();
  const editor = page.getByLabel("Recipe YAML document");
  const currentText = await editor.inputValue();
  await editor.fill(currentText.replace("Herb omelet fixture", "Discarded"));
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(
    page.getByRole("heading", { name: "Herb omelet fixture" }),
  ).toBeVisible();
  await expect(page.getByText("Revision 1")).toBeVisible();

  // Keyboard & mobile viewport check
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Edit YAML / JSON" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Recipe YAML document")).toBeVisible();
  const box = await page.getByLabel("Recipe YAML document").boundingBox();
  expect(box && box.width <= 390).toBeTruthy();
  await page.getByRole("button", { name: "Cancel" }).click();
});
