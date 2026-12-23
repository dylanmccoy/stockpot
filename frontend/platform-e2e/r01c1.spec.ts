import { expect, type Page } from "@playwright/test";
import { button, call, make } from "./cooking";
import { SCREENS, test } from "./fixtures";
import { pressEnter } from "./keyboard";
import { recipeLoaded } from "./loaded";

// Release journeys that cross features. Each feature's own journeys are in its own file.

const press = (page: Page, name: string) =>
  pressEnter(page.getByRole("button", { name, exact: true }));
async function openRecipe(page: Page, title: string) {
  await page.reload();
  await press(page, "Load library");
  await press(page, title);
  await recipeLoaded(page);
}
const need = (food: string, food_id: string, value: string) => ({
  food,
  food_id,
  amount: { value, unit: "g" },
});
const steps = (page: Page) =>
  page.getByRole("article").locator("ol").first().getByRole("listitem");

for (const [screen, viewport] of Object.entries(SCREENS))
  test.describe(screen, () => {
    test.use({ viewport });

    test("a chosen alternative is bought once, and a retried receipt leaves a later count", async ({
      signedInPage: page,
    }) => {
      const butter = need("Butter", "food:butter", "100");
      await make(page, {
        title: "Shortbread",
        ingredients: [
          {
            text: "60 g butter",
            interpretation: {
              requirements: [
                { choices: [need("Butter", "food:butter", "60")] },
              ],
            },
          },
          {
            text: "100 g olive oil or butter",
            interpretation: {
              requirements: [
                {
                  choices: [need("Olive oil", "food:olive-oil", "100"), butter],
                },
              ],
            },
          },
          {
            text: "20 g wheat flour, to dust (optional)",
            interpretation: {
              requirements: [
                {
                  optional: true,
                  choices: [need("Wheat flour", "food:flour", "20")],
                },
              ],
            },
          },
        ],
        steps: [{ text: "Mix and bake." }],
      });
      const count = (version: number, amount: string) =>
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
      await count(0, "0");

      await openRecipe(page, "Shortbread");
      await press(page, "Open cooking plan");
      await page
        .getByLabel("Choice for requirement 2")
        .selectOption({ label: "Butter" });
      await page.getByLabel("Include optional Wheat flour").uncheck();
      await press(page, "Save cooking plan");
      await expect(page.getByText("Cooking plan saved.")).toBeVisible();
      await press(page, "Create or open grocery list");
      const list = page.getByLabel("Grocery list");
      await expect(list.getByText(/^Shortfall/)).toHaveText("Shortfall 160 g");
      await expect(list).not.toContainText("Olive oil");
      await expect(list).not.toContainText("Wheat flour");

      await list.getByLabel("Mark for purchase").check();
      await press(page, "Save grocery list");
      await expect(list.getByText("Grocery list saved.")).toBeVisible();
      // The purchase is saved, but its reply is lost.
      const sent: string[] = [];
      await page.route(/\/groceries\/.*receive/, async (route) => {
        sent.push(route.request().postDataJSON().operation_id);
        if (sent.length > 1) return route.fallback();
        expect((await route.fetch()).ok()).toBe(true);
        await route.abort("failed");
      });
      await press(page, "Receive checked purchases");
      await expect(page.getByRole("alert")).toBeVisible();
      expect(await balances()).toEqual(["160", "0"]);
      await count(2, "90");
      await press(page, "Receive checked purchases");
      await expect(list.getByText(/^Purchases received/)).toBeVisible();
      expect(sent[1]).toBe(sent[0]);
      expect(await balances()).toEqual(["90", "160", "0"]);
    });

    test("restoring and editing recipes leaves a pinned cook session and the original alone", async ({
      signedInPage: page,
    }) => {
      await make(page, {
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

      await press(page, "Open cooking plan");
      await press(page, "Save cooking plan");
      await expect(page.getByText("Cooking plan saved.")).toBeVisible();
      await press(page, "Review before cooking");
      await press(page, "Start cooking");
      const pinned = page.getByRole("checkbox", {
        name: "Step 1 of Dish 1: Stew: Bake for an hour.",
      });
      await pinned.press("Space");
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
      await expect(steps(page)).toHaveText(["Simmer for an hour."]);

      await press(page, "History and lifecycle");
      await page.getByLabel("Variant title").fill("Quick stew");
      await press(page, "Create variant");
      await expect(
        page.getByRole("heading", { name: "Quick stew" }),
      ).toBeVisible();
      await rewrite("Pressure cook for ten minutes.");

      await openRecipe(page, "Stew");
      await expect(page.getByText("Revision 3")).toBeVisible();
      await expect(steps(page)).toHaveText(["Simmer for an hour."]);
      await page.reload();
      await press(page, "Resume cooking");
      await pressEnter(button(page, /^Resume Stew/));
      await expect(pinned).toBeChecked();
      expect(await cooking()).toEqual(before);
    });
  });
