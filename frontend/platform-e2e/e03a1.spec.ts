import { expect, test, type Locator, type Page } from "@playwright/test";
import { pressEnter } from "./keyboard";
import { openLibrary, devMode, signOut } from "./fixtures";

async function register(page: Page) {
  await page.goto("/platform.html");
  await page
    .getByLabel("Username")
    .fill("e03a1_" + Date.now() + "_" + Math.floor(Math.random() * 1000));
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await expect(page.getByRole("button", { name: "New recipe" })).toBeEnabled();
  await devMode(page);
}

async function addAction(
  page: Page,
  index: number,
  step: string,
  label: string,
) {
  await pressEnter(page.getByRole("button", { name: "Add action" }));
  await page.getByLabel("Prose step").nth(index).selectOption({ label: step });
  await page.getByLabel("label", { exact: true }).nth(index).fill(label);
  await page.getByLabel("Add input").nth(index).selectOption("0");
}

test("a cook reviews, resumes and approves a conversion on a phone by keyboard", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await register(page);
  await pressEnter(page.getByRole("button", { name: "New recipe" }));
  await page.getByLabel("Title").fill("Butter sauce");
  await pressEnter(page.getByRole("button", { name: "Add ingredient" }));
  await page.getByLabel("Ingredient 1", { exact: true }).fill("100 g butter");
  for (const [n, text] of [
    "Melt 60 g butter.",
    "Stir in the rest.",
  ].entries()) {
    await pressEnter(page.getByRole("button", { name: "Add step" }));
    await page.getByLabel("Step " + (n + 1), { exact: true }).fill(text);
  }
  await pressEnter(page.getByRole("button", { name: "Save recipe" }));
  await expect(page.getByText("Revision 1")).toBeVisible();

  await pressEnter(
    page.getByRole("button", { name: "Convert to engineering" }),
  );
  await pressEnter(
    page.getByRole("button", { name: "Start conversion draft" }),
  );
  await expect(page.getByRole("region", { name: "Source" })).toContainText(
    "Melt 60 g butter.",
  );
  await pressEnter(page.getByRole("button", { name: "Add total" }));
  await page
    .getByRole("combobox", { name: "Ingredient", exact: true })
    .selectOption({ label: "100 g butter" });
  await page.getByLabel("quantity", { exact: true }).fill("100");
  await addAction(page, 0, "Melt 60 g butter.", "Melt");
  await page.getByLabel("Quantity", { exact: true }).nth(0).fill("60");
  await addAction(page, 1, "Stir in the rest.", "Stir");
  await page.getByLabel("Remainder").nth(1).check();
  await pressEnter(page.getByRole("button", { name: "Save draft" }));
  await expect(page.getByText("Draft saved.")).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Before approval" }),
  ).toContainText("Tick Complete graph");

  await page.getByLabel("label", { exact: true }).nth(1).fill("Stir gently");
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Butter sauce" }));
  await expect(page.getByLabel("Engineering actions")).toHaveCount(0);
  await pressEnter(
    page.getByRole("button", { name: "Convert to engineering" }),
  );
  await expect(page.getByLabel("label", { exact: true }).nth(1)).toHaveValue(
    "Stir gently",
  );
  await page.getByLabel("Complete graph").press("Space");
  await pressEnter(page.getByRole("button", { name: "Save draft" }));
  await expect(
    page.getByRole("region", { name: "Resolved amounts" }),
  ).toContainText("remainder 40 g");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("conversion-phone.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({
    path: testInfo.outputPath("conversion-desktop.png"),
    fullPage: true,
  });

  await pressEnter(
    page.getByRole("button", { name: "Approve and save recipe" }),
  );
  await expect(page.getByText("Revision 2")).toBeVisible();
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Butter sauce" }));
  await page.getByRole("tab", { name: "Recipe" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByLabel("Engineering actions")).toContainText(
    "100 g butter (remainder)",
  );

  // Removing a line in the recipe editor says that the diagram used it, and can be taken back.
  await pressEnter(page.getByRole("button", { name: "Edit recipe" }));
  await pressEnter(page.getByRole("button", { name: /^Details of / }).first());
  await pressEnter(page.getByRole("button", { name: /^Remove: / }));
  await expect(
    page.getByText(/^Removed: .* The diagram used it and is unfinished now\.$/),
  ).toBeVisible();
  await pressEnter(page.getByRole("button", { name: "Undo" }));
  await expect(page.getByText("The diagram used it")).toHaveCount(0);
});

/** Reach a control with Tab alone and confirm the focus ring can be seen. */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeEnabled();
  for (let i = 0; i < 200; i++) {
    if (await target.evaluate((element) => element === document.activeElement))
      break;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
  expect(
    await target.evaluate((element) => {
      const style = getComputedStyle(element);
      return (
        element.matches(":focus-visible") &&
        (style.outlineStyle !== "none" || style.boxShadow !== "none")
      );
    }),
  ).toBe(true);
}

for (const input of ["keyboard", "touch"] as const) {
  test.describe(input, () => {
    test.use({
      viewport: { width: 390, height: 844 },
      hasTouch: input === "touch",
    });

    test(`a cook marks the passage that states a spelled amount by ${input}`, async ({
      page,
    }, testInfo) => {
      const press = async (target: Locator, key = "Enter") => {
        if (input === "touch") return target.tap();
        await tabTo(page, target);
        await page.keyboard.press(key);
      };
      const choose = async (target: Locator, index: number) => {
        if (input === "touch") {
          await target.tap();
          await target.selectOption({ index });
          return;
        }
        await tabTo(page, target);
        for (let i = 0; i < index; i++) await page.keyboard.press("ArrowDown");
      };

      await register(page);
      await pressEnter(page.getByRole("button", { name: "New recipe" }));
      await page.getByLabel("Title").fill("Spelled butter");
      await pressEnter(page.getByRole("button", { name: "Add ingredient" }));
      await page
        .getByLabel("Ingredient 1", { exact: true })
        .fill("200 g butter");
      for (const [n, text] of [
        "Twenty grams of butter goes in the pan.",
        "Stir in the rest.",
      ].entries()) {
        await pressEnter(page.getByRole("button", { name: "Add step" }));
        await page.getByLabel("Step " + (n + 1), { exact: true }).fill(text);
      }
      await pressEnter(page.getByRole("button", { name: "Save recipe" }));
      await pressEnter(
        page.getByRole("button", { name: "Convert to engineering" }),
      );
      await pressEnter(
        page.getByRole("button", { name: "Start conversion draft" }),
      );
      await pressEnter(page.getByRole("button", { name: "Add total" }));
      await page
        .getByRole("combobox", { name: "Ingredient", exact: true })
        .selectOption({ label: "200 g butter" });
      await page.getByLabel("quantity", { exact: true }).fill("200");
      await addAction(
        page,
        0,
        "Twenty grams of butter goes in the pan.",
        "Melt",
      );
      await page.getByLabel("Quantity", { exact: true }).nth(0).fill("20");
      await addAction(page, 1, "Stir in the rest.", "Stir");
      await page.getByLabel("Remainder").nth(1).check();
      await page.getByLabel("Complete graph").check();
      await press(page.getByRole("button", { name: "Save draft" }));
      await expect(
        page.getByRole("region", { name: "Before approval" }),
      ).toContainText("20 is not stated");
      await expect(
        page.getByRole("button", { name: "Approve and save recipe" }),
      ).toBeDisabled();

      await choose(page.getByLabel("Amount of"), 1);
      await choose(page.getByLabel("Source line"), 1);
      await expect(page.getByLabel("Passage")).toHaveValue(
        "Twenty grams of butter goes in the pan.",
      );
      await press(page.getByRole("button", { name: "Mark passage" }));
      await press(page.getByRole("button", { name: "Save draft" }));
      await expect(
        page.getByRole("region", { name: "Resolved amounts" }),
      ).toContainText("remainder 180 g");

      await page.reload();
      await openLibrary(page, pressEnter);
      await pressEnter(page.getByRole("button", { name: "Spelled butter" }));
      await pressEnter(
        page.getByRole("button", { name: "Convert to engineering" }),
      );
      await expect(page.getByRole("region", { name: "Source" })).toContainText(
        "Marked for ingredient 1, 200 g butter: “Twenty grams of butter goes in the pan.”",
      );
      await expect(page.getByText("Draft · saved version 3")).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`passage-${input}.png`),
        fullPage: true,
      });
      await press(
        page.getByRole("button", { name: "Approve and save recipe" }),
      );
      await expect(page.getByText("Revision 2")).toBeVisible();
    });
  });
}

test("signing out clears an unsaved conversion draft", async ({ page }) => {
  await register(page);
  await pressEnter(page.getByRole("button", { name: "New recipe" }));
  await page.getByLabel("Title").fill("Plain butter");
  await pressEnter(page.getByRole("button", { name: "Add ingredient" }));
  await page.getByLabel("Ingredient 1", { exact: true }).fill("100 g butter");
  await pressEnter(page.getByRole("button", { name: "Add step" }));
  await page.getByLabel("Step 1", { exact: true }).fill("Melt the butter.");
  await pressEnter(page.getByRole("button", { name: "Save recipe" }));
  await pressEnter(
    page.getByRole("button", { name: "Convert to engineering" }),
  );
  await pressEnter(
    page.getByRole("button", { name: "Start conversion draft" }),
  );
  await addAction(page, 0, "Melt the butter.", "Unsaved label");
  const stored = () =>
    page.evaluate(() => Object.values({ ...sessionStorage }).join());
  await expect.poll(stored).toContain("Unsaved label");
  await signOut(page, pressEnter);
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(await stored()).not.toContain("Unsaved label");
});
