import { expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { call, make, type Seeded } from "./cooking";
import { register, test, openLibrary, place } from "./fixtures";
import { pressEnter } from "./keyboard";
import { recipeLoaded } from "./loaded";
import { expectNoSideways } from "./looks";

const linkTo = (child: Seeded, label: string, amount: string) => ({
  label,
  recipe_id: child.id,
  revision_id: child.revision_id,
  output_id: child.document.outputs![0].id,
  amount,
  unit: "g",
});

/** A dinner with 120 g of a sauce that stock can hold, and 200 g of a broth made for it. */
async function kitchen(page: Page) {
  const food = await call<{ id: string }>(page, "POST", "/catalog/foods", {
    name: "Red sauce",
    form: "",
  });
  const mode = { scope: "food", target: food.id, mode: "quantity" };
  const preview = await page.request.fetch("/api/stock/settings/preview", {
    method: "POST",
    data: mode,
    headers: {
      Authorization:
        "Bearer " +
        (await page.evaluate(() => sessionStorage.getItem("platform-token"))),
    },
  });
  await call(page, "POST", "/stock/settings", {
    ...mode,
    operation_id: randomUUID(),
    preview_digest: (await preview.json()).preview_digest,
  });
  const made = (title: string, food_id?: string) =>
    make(page, {
      title,
      ingredients: [{ text: "Tomatoes" }],
      outputs: [{ label: title, food_id, yield: { amount: "400", unit: "g" } }],
    });
  const sauce = await made("Sauce", food.id);
  const broth = await made("Broth");
  await make(page, {
    title: "Dinner",
    ingredients: [{ text: "Salt to taste" }],
    components: [linkTo(sauce, "Sauce", "120"), linkTo(broth, "Broth", "200")],
  });
}

async function openSauce(page: Page) {
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(place(page, "Stock"));
  await pressEnter(
    page.getByRole("button", { name: "Browse tracking settings" }),
  );
  await pressEnter(
    page.getByRole("button", { name: /Red sauce · quantity/ }).first(),
  );
}

test("a recorded cook takes its prepared sauce out of stock", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await register(page);
  await kitchen(page);
  await openSauce(page);
  await page.getByLabel("Quantity", { exact: true }).fill("250");
  await page.getByLabel("Reason").fill("Counted the sauce");
  await pressEnter(page.getByRole("button", { name: "Save stock change" }));
  await expect(page.getByText("Stock change saved.")).toBeVisible();

  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Dinner", exact: true }));
  await recipeLoaded(page);
  await pressEnter(page.getByRole("button", { name: "Open cooking plan" }));
  await expect(
    page.getByRole("region", { name: "Prepared stock" }),
  ).toContainText("250 g recorded · 120 g planned here · 130 g left");
  await expect(
    page.getByRole("region", { name: "Linked recipes", exact: true }),
  ).toContainText("Portions from prepared stock are taken when you record");
  await pressEnter(page.getByRole("button", { name: "Save cooking plan" }));
  await expect(page.getByText("Cooking plan saved.")).toBeVisible();

  await pressEnter(page.getByRole("button", { name: "Review before cooking" }));
  await pressEnter(page.getByRole("button", { name: "Start cooking" }));
  await pressEnter(page.getByRole("link", { name: "Finish", exact: true }));
  await pressEnter(
    page.locator("summary").filter({ hasText: "1 amount leaves stock" }),
  );
  const stock = page.getByRole("region", { name: "Stock for Dinner" });
  await expect(stock).toContainText("Red sauce 120 g");
  await expect(stock).toContainText(/Broth 200 g comes from .*Broth/);
  await expectNoSideways(page);
  await pressEnter(page.getByRole("button", { name: "Done", exact: true }));
  await expect(page).toHaveURL("/meals");

  await openSauce(page);
  await expect(page.getByText(/130 g/).first()).toBeVisible();
  await expect(page.getByText(/Cook [0-9a-f-]{36}/)).toBeVisible();
  await page.screenshot({ path: "shots/cook-prepared-stock-phone.png" });
});
