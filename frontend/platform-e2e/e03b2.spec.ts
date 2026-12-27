import { expect, type Page } from "@playwright/test";
import { onEachDevice, openMore, tap, test } from "./fixtures";
import { openTools, saveImport } from "./imports";
import { expectRevision, fromMenu, recipeLoaded } from "./loaded";

const accepted = [
  "Lemon cake",
  "Ingredients",
  "½ cup sugar",
  "[unreadable] cup milk",
  "Steps",
  "Add half of the sugar",
  "Bake 35 minutes",
].join("\n");
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const choice = (page: Page, name: string) => page.getByRole("radio", { name });

// `u08b.spec.ts` checks the page itself. This follows a reading into the conversion.
const disputed = async ({ signedInPage: page }: { signedInPage: Page }) => {
  test.skip(process.env.PLATFORM_TEST_PROVIDER === "off", "Needs the queue");
  await openMore(page, tap);
  await button(page, "Recipe from an image").tap();
  await page
    .getByLabel(/^Photo, screenshot/)
    .setInputFiles("platform-e2e/images/disputed-page.png");
  await button(page, "Upload image").tap();
  await button(page, "Read it for me").tap();
  await expect(button(page, "4 things to check")).toBeVisible();
  await choice(page, "Correct it for part 3").check();
  await page.getByLabel("Correct text for part 3").fill("½");
  await choice(page, "Mark as unreadable for part 5").check();
  await choice(page, "Keep this reading for part 9").check();
  await choice(page, "Correct it for part 12").check();
  await page.getByLabel("Correct text for part 12").fill("35 minutes");
  // Unsent decisions outlive a reload.
  await page.reload();
  await expect(page.getByLabel("Correct text for part 12")).toHaveValue(
    "35 minutes",
  );
  await button(page, "Use this text").tap();
  await button(page, "Change the text").tap();
  await expect(page.getByLabel("The text of the image")).toHaveValue(accepted);
  await button(page, "Cancel").tap();
  await saveImport(page, tap);
  await expect(
    page.getByRole("button", { name: "[unreadable] cup milk" }),
  ).toBeVisible();
  await recipeLoaded(page);

  // A conversion starts from what was decided, and keeps where it came from.
  await fromMenu(page, "Where it came from", tap);
  await button(page, "View source image").tap();
  await openTools(page, tap);
  await page.getByRole("link", { name: "Convert to engineering" }).tap();
  await button(page, "Start conversion draft").tap();
  const source = page.getByRole("region", { name: "Source" });
  await expect(source).toContainText("½ cup sugar");
  await expect(source).toContainText("[unreadable] cup milk");
  await expect(source).toContainText("Bake 35 minutes");
  await expect(page.getByLabel("Image provenance")).toBeVisible();

  // The approved diagram is of the corrected text.
  await button(page, "Add action").tap();
  await page.getByLabel("label", { exact: true }).first().fill("Mix");
  await page.getByLabel("Complete graph").tap();
  await button(page, "Save draft").tap();
  await expect(page.getByText("Draft saved.")).toBeVisible();
  await button(page, "Approve and save recipe").tap();
  await expectRevision(page, 2);
  for (const reading of ["½ cup sugar", "[unreadable] cup milk"])
    await expect(page.getByRole("button", { name: reading })).toBeVisible();
  await expect(page.locator("main")).toContainText("Bake 35 minutes");
  await tap(page.getByRole("tab", { name: "Diagram" }));
  await expect(page.getByLabel("Engineering actions")).toContainText("Mix");
};

onEachDevice(() =>
  test("correct a disputed page and approve by touch", disputed),
);
