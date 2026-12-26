import { expect } from "@playwright/test";
import { call } from "./cooking";
import { devMode, SCREENS, test, openLibrary } from "./fixtures";
import { correctLine, openTools } from "./imports";
import { pressEnter } from "./keyboard";
import { fromMenu, recipeLoaded } from "./loaded";

test("review independent cards and conflicting evidence on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("cards_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await devMode(page);
  // A key press, unlike a click, does not wait for registration to re-enable this.
  await expect(
    page.getByRole("button", { name: "Import recipe" }),
  ).toBeEnabled();
  await pressEnter(page.getByRole("button", { name: "Import recipe" }));
  await page.getByLabel("Source format").selectOption("text/html");
  await page
    .getByLabel("Paste source")
    .fill(
      '<script type="application/ld+json">{"@type":"Recipe","name":"Bread","recipeIngredient":["Flour"],"recipeInstructions":["Bake at 375 degrees"]}</script>' +
        "<h1>Bread</h1><h2>Ingredients</h2><ul><li>Flour</li></ul><h2>Directions</h2><p>Bake at 350 degrees</p>" +
        "<h1>Soup</h1><h2>Ingredients</h2><ul><li>Water</li></ul><h2>Directions</h2><p>Simmer</p>",
    );
  await pressEnter(page.getByRole("button", { name: "Capture for review" }));
  await expect(
    page.getByRole("group", {
      name: /^The page gives this line in two ways/,
    }),
  ).toContainText("375");
  await expect(
    page.getByText("1 step you leave open gets the page’s words."),
  ).toBeVisible();
  await pressEnter(page.getByRole("button", { name: "Save recipe" }));
  // The other recipe of the page is still to do, so the page stays.
  await expect(page.getByText(/^This was saved before/)).toBeVisible();
  await pressEnter(page.getByRole("button", { name: "Soup", exact: true }));
  await expect(page.getByRole("heading", { name: "Soup" })).toBeVisible();
  await pressEnter(page.getByRole("button", { name: "Save recipe" }));
  await expect(page.getByText(/^This was saved before/)).toBeVisible();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Soup", exact: true }));
  await expect(page.getByText("Simmer")).toBeVisible();
});

const card = (title: string, groups: Record<string, string[]>, steps: string) =>
  `<h1>${title}</h1><h2>Ingredients</h2>${Object.entries(groups)
    .map(
      ([name, lines]) =>
        `<h3>${name}</h3><ul>${lines.map((line) => `<li>${line}</li>`).join("")}</ul>`,
    )
    .join("")}<h2>Directions</h2><ol>${steps}</ol>`;
const noisy =
  "<nav><a href='/'>Home</a> <a href='/shop'>Shop knives</a></nav><aside>Subscribe to our letter</aside>" +
  card("Garlic bread", { Bread: ["1 loaf"] }, "<li>Toast it</li>") +
  "<div>Advert: 20 g of protein in every bar</div>" +
  card(
    "Tomato soup",
    { Soup: ["1 kg tomatoes", "2 onions"], Topping: ["20 g basil"] },
    "<li>Fry the onions</li><li>Add the tomatoes</li><li>Simmer</li><li>Top with basil</li>",
  ) +
  "<h2>Comments</h2><p>My family loved it. I used 3 onions.</p><footer>All rights reserved</footer>";

// Also run with PLATFORM_TEST_PROVIDER=off, where the household has no local AI.
for (const [screen, viewport] of Object.entries(SCREENS))
  test.describe(screen, () => {
    test.use({ viewport });

    test("one corrected card of a noisy page is saved with its origin, groups and steps", async ({
      signedInPage: page,
    }) => {
      const press = (name: string, nth = 0) =>
        pressEnter(page.getByRole("button", { name, exact: true }).nth(nth));
      await press("Import recipe");
      await page.getByLabel("Source format").selectOption("text/html");
      await page.getByLabel("Paste source").fill(noisy);
      await page
        .getByLabel("Origin URL (optional)")
        .fill("https://example.com/soup-night");
      await press("Capture for review");
      const cards = page.getByRole("region", { name: "Recipes on this page" });
      await expect(cards.getByRole("listitem")).toHaveText([
        /Garlic bread, shown below/,
        "Tomato soup",
      ]);
      await openTools(page);
      if (process.env.PLATFORM_TEST_PROVIDER === "off")
        await expect(
          page.getByText("Local AI is not configured."),
        ).toBeVisible();

      await press("Tomato soup");
      await expect(
        page.getByRole("heading", { name: "Tomato soup" }),
      ).toBeVisible();
      await expect(
        page.getByRole("heading", { name: "Soup", exact: true }),
      ).toBeVisible();
      await correctLine(page, /^Edit 2 onions/, "3 onions");
      // The comment follows the last card, so it is offered as a step. The cook takes it out.
      const comment = page.getByRole("button", {
        name: /^Edit step 5 My family loved it/,
      });
      await expect(
        page.getByRole("heading", { name: "Comments" }),
      ).toBeVisible();
      await pressEnter(comment);
      await press("Remove");
      await expect(comment).toHaveCount(0);
      await press("Save recipe");
      await expect(page.getByText(/^This was saved before/)).toBeVisible();

      await page.reload();
      await openLibrary(page);
      expect(
        (
          await call<{ recipes: Array<{ title: string }> }>(
            page,
            "GET",
            "/recipes",
          )
        ).recipes.map(({ title }) => title),
      ).toEqual(["Tomato soup"]);
      await press("Tomato soup");
      await recipeLoaded(page);
      const recipe = page.getByRole("article");
      const under = (name: string) =>
        recipe
          .getByRole("heading", { name, exact: true })
          .locator("xpath=..")
          .getByRole("listitem");
      await expect(under("Soup")).toHaveText([/^1 kg tomatoes/, /^3 onions/]);
      await expect(under("Topping")).toHaveText([/^20 g basil/]);
      await expect(
        recipe
          .locator("ol")
          .filter({ hasText: "Fry the onions" })
          .getByRole("listitem"),
      ).toHaveText([
        "Fry the onions",
        "Add the tomatoes",
        "Simmer",
        "Top with basil",
      ]);
      await fromMenu(page, "Where it came from", pressEnter);
      await press("Open the import");
      await openTools(page);
      await expect(
        page.getByText("Origin · https://example.com/soup-night"),
      ).toBeVisible();
      await page.getByText("First reading").click();
      await expect(page.getByText("2 onions")).toBeVisible();
    });
  });
