import {
  expect,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { onEachDevice, tap, test, openLibrary } from "./fixtures";
import { pressEnter } from "./keyboard";
import { expectRevision, fromMenu } from "./loaded";

const STEPS = [
  "Melt 60 g butter.",
  "Stir in the rest.",
  "Rest the sauce 5 minutes.",
];
// The local worker and the panel's poll each take a few seconds.
const SOON = { timeout: 20_000 };

async function saveRecipe(page: Page, title: string, steps: string[]) {
  await pressEnter(page.getByRole("button", { name: "New recipe" }));
  await page.getByLabel("Title").fill(title);
  await pressEnter(page.getByRole("button", { name: "Add ingredient" }));
  await page.getByLabel("Ingredient 1", { exact: true }).fill("100 g butter");
  for (const [n, text] of steps.entries()) {
    await pressEnter(page.getByRole("button", { name: "Add step" }));
    await page.getByLabel("Step " + (n + 1), { exact: true }).fill(text);
  }
  await pressEnter(page.getByRole("button", { name: "Save recipe" }));
  await expectRevision(page, 1);
}

async function reopen(page: Page, title: string, act = pressEnter) {
  await page.reload();
  await openLibrary(page, act);
  await act(page.getByRole("button", { name: title }));
  await fromMenu(page, "Convert to engineering", act);
}

const fits = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );
const label = (page: Page, index: number) =>
  page.getByLabel("label", { exact: true }).nth(index);
const shot = (page: Page, testInfo: TestInfo, name: string) =>
  page.screenshot({ path: testInfo.outputPath(name + ".png"), fullPage: true });

test("a cook requests a local conversion, keeps a correction and approves", async ({
  signedInPage: page,
}, testInfo) => {
  await saveRecipe(page, "Local butter sauce", STEPS);
  await fromMenu(page, "Convert to engineering", pressEnter);
  await pressEnter(
    page.getByRole("button", { name: "Start conversion draft" }),
  );
  const panel = page.getByRole("region", { name: "Local conversion" });
  await expect(panel).toContainText("Destination: http://127.0.0.1:");
  await expect(
    panel.getByRole("list", { name: "Steps to send" }),
  ).toContainText("Melt 60 g butter.");
  await pressEnter(
    panel.getByRole("button", { name: "Test connection to the local queue" }),
  );
  await expect(panel).toContainText(
    "The queue is paused. A request waits there",
  );

  await pressEnter(
    panel.getByRole("button", { name: "Request a local conversion" }),
  );
  await expect(
    page.getByText("The local answer updated this draft."),
  ).toBeVisible(SOON);
  await expect(label(page, 2)).toHaveValue("Rest");
  await expect(panel).toContainText("Executed model: unknown");
  await expect(panel).toContainText(
    "Queue delay: 12 s. Compute time: unknown.",
  );

  await label(page, 2).fill("Stand");
  await pressEnter(page.getByRole("button", { name: "Save draft" }));
  await expect(page.getByText("Draft saved.")).toBeVisible();
  await pressEnter(
    panel.getByRole("button", { name: "Request a local conversion" }),
  );
  const conflicts = page.getByRole("region", { name: "Conflicts" });
  await expect(conflicts).toContainText("Conflict · Rest longer", SOON);
  await expect(conflicts).toContainText("Your version: Stand");
  await expect(label(page, 2)).toHaveValue("Stand");

  await reopen(page, "Local butter sauce");
  await expect(panel).toContainText(
    "The local answer was applied to the draft.",
  );
  await expect(conflicts).toContainText("Conflict · Rest longer");
  await expect(label(page, 2)).toHaveValue("Stand");
  await panel.getByText("Where the local answer came from").click();
  await expect(panel).toContainText("Prompt version");

  await page.getByLabel("Complete graph").check();
  await pressEnter(page.getByRole("button", { name: "Save draft" }));
  await expect(
    page.getByRole("region", { name: "Before approval" }),
  ).toContainText("Resolve the conflict");
  await expect(
    page.getByRole("button", { name: "Approve and save recipe" }),
  ).toBeDisabled();
  await shot(page, testInfo, "local-conflict-desktop");
  await pressEnter(
    conflicts.getByRole("button", { name: "Keep mine for Rest longer" }),
  );
  await pressEnter(page.getByRole("button", { name: "Save draft" }));
  await expect(
    page.getByRole("region", { name: "Resolved amounts" }),
  ).toContainText("remainder 40 g");
  await pressEnter(
    page.getByRole("button", { name: "Approve and save recipe" }),
  );
  await expectRevision(page, 2);
});

/** Reach a control with Tab alone and confirm the focus ring can be seen. */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeEnabled(SOON);
  for (let i = 0; i < 300; i++) {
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

    test(`a cook cancels, asks again and settles a disagreement by ${input}`, async ({
      signedInPage: page,
    }, testInfo) => {
      const press = async (target: Locator) => {
        await expect(target).toBeEnabled(SOON);
        if (input === "touch") return target.tap();
        await tabTo(page, target);
        await page.keyboard.press("Enter");
      };
      const title = "Held sauce by " + input;
      await saveRecipe(page, title, [
        ...STEPS.slice(0, 2),
        "Rest the sauce 5 minutes. HOLD ONCE",
      ]);
      await fromMenu(page, "Convert to engineering", pressEnter);
      await pressEnter(
        page.getByRole("button", { name: "Start conversion draft" }),
      );
      const panel = page.getByRole("region", { name: "Local conversion" });
      const ask = panel.getByRole("button", {
        name: "Request a local conversion",
      });

      await press(ask);
      await expect(panel).toContainText("Waiting in the local queue.", SOON);
      await expect(ask).toBeDisabled();
      await expect(panel).toContainText(
        "Request unavailable: A request is already running.",
      );
      await expect(panel).toContainText(
        "Saving a change now means this answer will not be used.",
      );
      await shot(page, testInfo, `local-waiting-${input}`);
      await press(
        panel.getByRole("button", { name: "Cancel the local request" }),
      );
      await expect(panel).toContainText(
        "Request cancelled. Nothing from it was used.",
        SOON,
      );
      await expect(page.getByLabel("label", { exact: true })).toHaveCount(0);

      await press(ask);
      await expect(
        page.getByText("The local answer updated this draft."),
      ).toBeVisible(SOON);
      await label(page, 2).fill("Stand");
      await press(page.getByRole("button", { name: "Save draft" }));
      await expect(page.getByText("Draft saved.")).toBeVisible();
      await press(ask);
      const conflicts = page.getByRole("region", { name: "Conflicts" });
      await expect(conflicts).toContainText(
        "Generated version: Rest longer",
        SOON,
      );
      expect(await fits(page)).toBe(true);
      await shot(page, testInfo, `local-conflict-${input}`);
      await press(
        conflicts.getByRole("button", {
          name: "Use generated for Rest longer",
        }),
      );
      await press(page.getByRole("button", { name: "Save draft" }));
      await expect(page.getByText("Draft saved.")).toBeVisible();

      await reopen(page, title);
      await expect(conflicts).toContainText("Marked repaired.");
      await expect(label(page, 2)).toHaveValue("Rest longer");
      await expect(panel).toContainText(
        "The local answer was applied to the draft.",
      );
      expect(await fits(page)).toBe(true);
    });
  });
}

onEachDevice(() =>
  test("a saved correction outlives a late answer to a cancelled request, by touch", async ({
    signedInPage: page,
  }) => {
    const title = "Cancelled sauce";
    await saveRecipe(page, title, [...STEPS.slice(0, 2), "Rest it. LATE"]);
    await fromMenu(page, "Convert to engineering", tap);
    await tap(page.getByRole("button", { name: "Start conversion draft" }));
    await tap(page.getByRole("button", { name: "Add action" }));
    await label(page, 0).fill("My own melting");
    await tap(page.getByRole("button", { name: "Save draft" }));
    await expect(page.getByText("Draft saved.")).toBeVisible();
    const panel = page.getByRole("region", { name: "Local conversion" });
    await tap(
      panel.getByRole("button", { name: "Request a local conversion" }),
    );
    await expect(panel).toContainText("Running at the local queue.", SOON);
    await tap(panel.getByRole("button", { name: "Cancel the local request" }));
    await expect(panel).toContainText(
      "The queue did not confirm that it stopped. Nothing from it will be used.",
      SOON,
    );
    const kept = async () => {
      await expect(page.getByLabel("label", { exact: true })).toHaveCount(1);
      await expect(label(page, 0)).toHaveValue("My own melting");
    };
    await kept();
    await reopen(page, title, tap);
    await kept();
    expect(await fits(page)).toBe(true);
  }),
);
