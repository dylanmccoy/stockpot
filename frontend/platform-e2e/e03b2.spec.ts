import { expect, type Page } from "@playwright/test";
import { openMore, test } from "./fixtures";
import { openTools, saveImport } from "./imports";
import { fromMenu, recipeLoaded } from "./loaded";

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
test("correct a disputed page and approve", async ({ signedInPage: page }) => {
  test.skip(process.env.PLATFORM_TEST_PROVIDER === "off", "Needs the queue");
  await openMore(page);
  await button(page, "Recipe from an image").click();
  await page
    .getByLabel(/^Photo, screenshot/)
    .setInputFiles("platform-e2e/images/disputed-page.png");
  await button(page, "Upload image").click();
  await button(page, "Read it for me").click();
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
  await button(page, "Use this text").click();
  await button(page, "Change the text").click();
  await expect(page.getByLabel("The text of the image")).toHaveValue(accepted);
  await button(page, "Cancel").click();
  await saveImport(page);
  await expect(
    page.getByRole("button", { name: "[unreadable] cup milk" }),
  ).toBeVisible();
  await recipeLoaded(page);

  // A conversion starts from what was decided, and keeps where it came from.
  await fromMenu(page, "Where it came from");
  await button(page, "View source image").click();
  await openTools(page);
  await page.getByRole("link", { name: "Convert to engineering" }).click();
  await button(page, "Start conversion draft").click();
  const source = page.getByRole("region", { name: "Source" });
  await expect(source).toContainText("½ cup sugar");
  await expect(source).toContainText("[unreadable] cup milk");
  await expect(source).toContainText("Bake 35 minutes");
  await expect(page.getByLabel("Image provenance")).toBeVisible();
});
