import { expect, type Page } from "@playwright/test";
import { BUTTER, button, call, line, seed } from "./dinners";
import { SCREENS, test, openLibrary, openCooks } from "./fixtures";
import { pressEnter } from "./keyboard";
import { deeper, openChoices, recipeLoaded, saveChoices } from "./loaded";
import { inStock, openShopping, said, tick } from "./shopping";

// Release journeys that cross features. Each feature's own journeys are in its own file.

const press = (page: Page, name: string) => pressEnter(button(page, name));
async function openRecipe(page: Page, title: string) {
  await page.reload();
  await openLibrary(page, pressEnter);
  await press(page, title);
  await recipeLoaded(page);
}
const steps = (page: Page) =>
  page.getByRole("article").locator("ol").first().getByRole("listitem");

for (const [screen, viewport] of Object.entries(SCREENS))
  test.describe(screen, () => {
    test.use({ viewport });

    test("a chosen alternative is bought once, and a retried receipt leaves a later count", async ({
      signedInPage: page,
    }) => {
      const dusting = line("dust", "20 g wheat flour, to dust", "20", [
        "Wheat flour",
        "food:flour",
      ]);
      await seed(page, {
        title: "Shortbread",
        ingredients: [
          line("rub", "60 g butter", "60", BUTTER),
          line(
            "fat",
            "100 g olive oil or butter",
            "100",
            ["Olive oil", "food:olive-oil"],
            BUTTER,
          ),
          {
            ...dusting,
            interpretation: {
              requirements: [
                {
                  ...dusting.interpretation.requirements[0],
                  optional: true,
                },
              ],
            },
          },
        ],
        steps: [{ text: "Mix and bake." }],
      });
      const recount = (version: number, amount: string) =>
        call(page, "POST", "/stock/change", {
          food_id: "food:butter",
          action: "recalibrate",
          version,
          amount,
          unit: "g",
          reason: "Physical count",
        });
      const balances = async () =>
        (
          await call<{ changes: Array<{ after_value: string }> }>(
            page,
            "GET",
            "/stock/history/food:butter",
          )
        ).changes.map(({ after_value }) => after_value);
      await recount(0, "0");

      await openRecipe(page, "Shortbread");
      const section = await openChoices(page, pressEnter);
      await pressEnter(section.getByRole("button", { name: /^Olive oil / }));
      await section.getByRole("radio", { name: /^butter/i }).check();
      await pressEnter(section.getByRole("button", { name: /^Wheat flour / }));
      await section.getByLabel("Leave out Wheat flour").check();
      await saveChoices(section, pressEnter);
      await pressEnter(deeper(section, /More$/));
      await press(page, "Add to shopping list");
      await openShopping(page, pressEnter);
      const butter = tick(page, "160 g butter");
      await expect(butter).toBeVisible();
      const list = page.locator("main");
      await expect(list).not.toContainText(/olive oil/i);
      await expect(list).not.toContainText(/wheat flour/i);

      await butter.check();
      // The purchase is saved, but its reply is lost.
      const sent: string[] = [];
      let answers = false;
      await page.route(/\/shopping-list\/receive$/, async (route) => {
        sent.push(route.request().postDataJSON().operation_id);
        if (answers) return route.fallback();
        expect((await route.fetch()).ok()).toBe(true);
        await route.abort("failed");
      });
      await pressEnter(inStock(page));
      await expect(
        page.getByText("This is not saved yet. It is sent again by itself."),
      ).toBeVisible();
      expect(await balances()).toEqual(["160", "0"]);
      await recount(2, "90");
      answers = true;
      await expect(said(page, "Bought 1 thing")).toBeVisible();
      expect(new Set(sent).size).toBe(1);
      expect(sent.length).toBeGreaterThan(1);
      expect(await balances()).toEqual(["90", "160", "0"]);
    });

    test("restoring and editing recipes leaves a pinned cook session and the original alone", async ({
      signedInPage: page,
    }) => {
      await seed(page, {
        title: "Stew",
        ingredients: [{ text: "Beans" }],
        steps: [{ text: "Simmer for an hour." }],
      });
      const rewrite = async (step: string) => {
        await press(page, "Edit recipe");
        await page.getByRole("textbox", { name: "Step 1" }).fill(step);
        await press(page, "Save recipe");
        await expect(steps(page)).toHaveText([step]);
      };
      await openRecipe(page, "Stew");
      await rewrite("Bake for an hour.");
      await expect(page.getByText("Revision 2")).toBeVisible();

      await saveChoices(await openChoices(page, pressEnter), pressEnter);
      await pressEnter(page.getByRole("button", { name: "Cook", exact: true }));
      await pressEnter(page.getByRole("link", { name: "Checks and schedule" }));
      const pinned = page.getByRole("checkbox", {
        name: "Step 1 of Dish 1: Stew: Bake for an hour.",
      });
      await pinned.check();
      const cooking = async () => {
        const { cook_sessions } = await call<{
          cook_sessions: Array<{ id: string }>;
        }>(page, "GET", "/cook-sessions");
        expect(cook_sessions).toHaveLength(1);
        const session = await call<{ version: number; read_at?: string }>(
          page,
          "GET",
          "/cook-sessions/" + cook_sessions[0].id,
        );
        delete session.read_at;
        return session;
      };
      await expect.poll(async () => (await cooking()).version).toBe(2);
      const before = await cooking();

      await openRecipe(page, "Stew");
      await press(page, "History and lifecycle");
      await page
        .getByLabel("Compare from")
        .selectOption({ label: "Revision 1" });
      await press(page, "Compare revisions");
      const comparison = page.getByLabel("Comparison");
      await expect(comparison).toContainText("Simmer for an hour.");
      await expect(comparison).toContainText("Bake for an hour.");
      await page
        .getByLabel("Revision to use")
        .selectOption({ label: "Revision 1" });
      await press(page, "Restore selected revision");
      await expect(page.getByText("Revision 3")).toBeVisible();
      // The cook goes on beside it, and its step is done.
      await expect(steps(page)).toHaveText(["Simmer for an hour. ✓ Done"]);

      await press(page, "History and lifecycle");
      await page.getByLabel("Variant title").fill("Quick stew");
      await press(page, "Create variant");
      await expect(
        page.getByRole("heading", { name: "Quick stew" }),
      ).toBeVisible();
      await rewrite("Pressure cook for ten minutes.");

      await openRecipe(page, "Stew");
      await expect(page.getByText("Revision 3")).toBeVisible();
      await expect(steps(page)).toHaveText(["Simmer for an hour. ✓ Done"]);
      await page.reload();
      await openCooks(page, pressEnter);
      await pressEnter(button(page, /^Resume Stew/));
      await expect(pinned).toBeChecked();
      expect(await cooking()).toEqual(before);
    });
  });
