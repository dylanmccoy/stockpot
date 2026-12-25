import { expect, test } from "@playwright/test";
import { pressEnter } from "./keyboard";
import { openRarer, devMode, openLibrary } from "./fixtures";

test("refresh proposal keeps a household edit and applies only the source step change", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("refresh_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await devMode(page);
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page
    .getByLabel("Public recipe URL")
    .fill("https://recipes.example/cake?version=1");
  await pressEnter(page.getByRole("button", { name: "Fetch URL for review" }));
  await expect(page.getByLabel("Reviewed title")).toHaveValue("Cake");
  await pressEnter(
    page.getByRole("button", { name: "Approve and save recipe" }),
  );
  await expect(page.getByText("Status · approved")).toBeVisible();
  await page.getByRole("button", { name: "Back to library" }).click();
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Cake", exact: true }));

  await page.getByRole("button", { name: "Edit recipe" }).click();
  await page.getByLabel("Ingredient 1").fill("Sea salt");
  await openRarer(page);
  await page.getByLabel("Revision reason").fill("Household salt");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByRole("button", { name: "Sea salt" })).toBeVisible();

  const checked = page.waitForResponse(
    (r) =>
      /\/api\/recipes\/[^/]+\/refresh$/.test(r.url()) &&
      r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Check source" }).click();
  expect((await checked).status()).toBe(200);
  const review = page.getByRole("form", { name: "Source changes" });
  await expect(review).toContainText("Simmer gently");
  await expect(review.getByRole("row", { name: /Ingredients/ })).toContainText(
    "Kept household",
  );
  await expect(
    page.getByRole("status").filter({ hasText: "Source changed" }),
  ).toBeVisible();
  await pressEnter(
    review.getByRole("button", { name: "Apply selected changes" }),
  );
  await expect(
    page.getByText("Applied source changes as a new revision."),
  ).toBeVisible();

  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Cake", exact: true }));
  await expect(page.getByRole("button", { name: "Sea salt" })).toBeVisible();
  await expect(page.getByText("Simmer gently")).toBeVisible();
});

test("competing ingredient edit is resolved by keyboard on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("conflict_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await devMode(page);
  await page.getByRole("button", { name: "Import recipe" }).click();
  await page
    .getByLabel("Public recipe URL")
    .fill("https://recipes.example/conflict?version=1");
  await pressEnter(page.getByRole("button", { name: "Fetch URL for review" }));
  await expect(page.getByLabel("Reviewed title")).toHaveValue("Cake");
  await pressEnter(
    page.getByRole("button", { name: "Approve and save recipe" }),
  );
  await expect(page.getByText("Status · approved")).toBeVisible();
  await page.getByRole("button", { name: "Back to library" }).click();
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Cake", exact: true }));

  await page.getByRole("button", { name: "Edit recipe" }).click();
  await page.getByLabel("Ingredient 1").fill("Sea salt");
  await openRarer(page);
  await page.getByLabel("Revision reason").fill("Household salt");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByRole("button", { name: "Sea salt" })).toBeVisible();

  // The saved text shows before the form is enabled again, and a key press does not wait for that.
  const check = page.getByRole("button", { name: "Check source" });
  await expect(check).toBeEnabled();
  await pressEnter(check);
  const review = page.getByRole("form", { name: "Source changes" });
  await expect(review).toContainText("Kosher salt");
  const apply = review.getByRole("button", { name: "Apply selected changes" });
  await expect(apply).toBeDisabled();
  await expect(page.getByText("Choose a value for: Ingredients")).toBeVisible();

  // Reload keeps the open proposal and its unresolved choice.
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Cake", exact: true }));
  await expect(
    page.getByRole("form", { name: "Source changes" }),
  ).toContainText("Kosher salt");
  await expect(page.getByText("Choose a value for: Ingredients")).toBeVisible();

  // Keyboard only: focus the household choice for ingredients, select it with Space, then move on.
  // The proposal reads before the controls of the page appear, and a hidden one takes no focus.
  await expect(review.getByLabel("Keep household").first()).toBeVisible();
  await review.getByLabel("Keep household").first().focus();
  await page.keyboard.press("Space");
  await expect(review.getByLabel("Keep household").first()).toBeChecked();
  await expect(page.getByText("Choose a value for: Ingredients")).toHaveCount(
    0,
  );
  await expect(apply).toBeEnabled();
  await pressEnter(apply);

  await expect(
    page.getByText("Applied source changes as a new revision."),
  ).toBeVisible();
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Cake", exact: true }));
  await expect(page.getByRole("button", { name: "Sea salt" })).toBeVisible();
  await expect(page.getByText("Kosher salt")).toHaveCount(0);
  await expect(page.getByText("Simmer gently")).toBeVisible();
});
