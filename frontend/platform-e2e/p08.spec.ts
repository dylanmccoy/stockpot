import { expect, test } from "@playwright/test";
import { pressEnter } from "./keyboard";
import { openLibrary, devMode } from "./fixtures";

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
  await devMode(page);
  await page.getByText("⋯ Advanced import").click();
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
  await expect(
    page.getByRole("button", { name: "1 pinch flaky salt" }),
  ).toHaveCount(2);
  await expect(page.getByText(/^Not sure about .*flaky salt/)).toBeVisible();

  // Persistence after reload
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: "Herb omelet fixture" }).click();
  await expect(page.getByText("Revision 1")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Base" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "1 pinch flaky salt" }),
  ).toHaveCount(2);

  // Export YAML and JSON views
  await page.getByText("⋯ More recipe actions").click();
  await page.getByRole("button", { name: "Export YAML" }).click();
  await expect(page.getByLabel("Exported YAML")).toContainText(
    "Herb omelet fixture",
  );
  await page.getByRole("button", { name: "Close" }).click();

  await page.getByText("⋯ More recipe actions").click();
  await page.getByRole("button", { name: "Export JSON" }).click();
  await expect(page.getByLabel("Exported JSON")).toContainText('"version": 1');
  await page.getByRole("button", { name: "Close" }).click();

  // Unchanged YAML save creates NO revision
  await page.getByText("⋯ More recipe actions").click();
  await page.getByRole("button", { name: "Edit YAML / JSON" }).click();
  await page.getByRole("button", { name: "Validate preview" }).click();
  await expect(page.getByRole("status")).toContainText(
    "will not create a new revision",
  );
  await page.getByRole("button", { name: "Approve save" }).click();
  await expect(page.getByText("Revision 1")).toBeVisible();

  // Cancel editor creates NO revision
  await page.getByText("⋯ More recipe actions").click();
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
  await page.getByText("⋯ More recipe actions").click();
  await pressEnter(page.getByRole("button", { name: "Edit YAML / JSON" }));
  await expect(page.getByLabel("Recipe YAML document")).toBeVisible();
  const box = await page.getByLabel("Recipe YAML document").boundingBox();
  expect(box && box.width <= 390).toBeTruthy();
  await page.getByRole("button", { name: "Cancel" }).click();
});

test("add Sauce group in one edit, keep P02 import evidence, and round-trip ordinary editor", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill(`p08_sauce_${Date.now()}`);
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await devMode(page);

  // Start from P02 paste import so the recipe has source_import_id
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page.getByLabel("Source format").selectOption("text/html");
  await page
    .getByLabel("Paste source")
    .fill(
      "<html><h1>Simple Soup</h1><h2>Ingredients</h2><ul><li>1 tsp salt</li><li>1 tsp salt</li></ul><h2>Directions</h2><ol><li>Simmer.</li><li>Serve.</li></ol></html>",
    );
  await page.getByRole("button", { name: "Capture for review" }).click();
  await page.getByRole("button", { name: "Approve and save recipe" }).click();
  await expect(page.getByText("Status · approved")).toBeVisible();
  await page.getByRole("button", { name: "Back to library" }).click();
  await page.getByRole("button", { name: "Simple Soup" }).click();
  await expect(
    page.getByRole("button", { name: "View import evidence" }),
  ).toBeVisible();

  // Verify malformed explicit YAML scalar tag preserves input in preview
  await page.getByText("⋯ More recipe actions").click();
  await page.getByRole("button", { name: "Edit YAML / JSON" }).click();
  const yamlEditor = page.getByLabel("Recipe YAML document");
  const badScalarYaml = "version: 1\ntitle: !!int abc\n";
  await yamlEditor.fill(badScalarYaml);
  await page.getByRole("button", { name: "Validate preview" }).click();
  await expect(page.getByRole("alert")).toContainText("line 2, col 8");
  await expect(page.getByRole("alert")).toContainText("Hint:");
  await expect(yamlEditor).toHaveValue(badScalarYaml);

  // Add Sauce with temp:sauce and assign salt in one edit
  await page.getByLabel("Format").selectOption("json");
  const jsonEditor = page.getByLabel("Recipe JSON document");
  await jsonEditor.fill(
    JSON.stringify(
      {
        version: 1,
        title: "Simple Soup",
        ingredient_groups: [{ id: "temp:sauce", title: "Sauce" }],
        ingredients: [
          { group: "temp:sauce", original: "1 tsp salt" },
          { group: "temp:sauce", original: "1 tsp salt" },
          { original: "1 splash oil — eyeball", unresolved: true },
        ],
        instruction_groups: [{ id: "temp:cook", title: "Cook" }],
        steps: [
          { group: "temp:cook", text: "Simmer." },
          { group: "temp:cook", text: "Serve.", optional: true },
        ],
      },
      null,
      2,
    ),
  );
  await page.getByRole("button", { name: "Validate preview" }).click();
  await expect(page.getByRole("status")).toContainText(
    "Ingredient groups: 0 kept, 1 added, 0 removed",
  );
  await page.getByRole("button", { name: "Approve save" }).click();

  // Immediate save retains P02 source evidence button and grouped content
  await expect(
    page.getByRole("button", { name: "View import evidence" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sauce" })).toBeVisible();
  await expect(page.getByRole("button", { name: "1 tsp salt" })).toHaveCount(2);
  await expect(page.getByText(/^Not sure about .*1 splash oil/)).toBeVisible();

  // Reload retains source evidence button and group
  await page.reload();
  await openLibrary(page);
  await page.getByRole("button", { name: "Simple Soup" }).click();
  await expect(
    page.getByRole("button", { name: "View import evidence" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sauce" })).toBeVisible();

  // Ordinary editor round-trip preserves headings, duplicates, unresolved, optional, and source evidence
  await page.getByRole("button", { name: "Edit recipe" }).click();
  await page.getByLabel("Title").fill("Simple Soup Updated");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(
    page.getByRole("heading", { name: "Simple Soup Updated" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "View import evidence" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sauce" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Cook" })).toBeVisible();
  await expect(page.getByRole("button", { name: "1 tsp salt" })).toHaveCount(2);
  await expect(page.getByText(/^Not sure about .*1 splash oil/)).toBeVisible();
  await expect(page.getByText("Optional", { exact: true })).toBeVisible();
});
