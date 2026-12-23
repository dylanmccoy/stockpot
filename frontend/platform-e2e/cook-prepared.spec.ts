import { expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { call, make, type Seeded } from "./cooking";
import { register, test } from "./fixtures";
import { pressEnter } from "./keyboard";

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
  await pressEnter(page.getByRole("button", { name: "Load library" }));
  await pressEnter(
    page.getByRole("button", { name: "Food stock", exact: true }),
  );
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
  await pressEnter(page.getByRole("button", { name: "Load library" }));
  await pressEnter(page.getByRole("button", { name: "Dinner", exact: true }));
  await expect(page.getByText("Linked method").first()).toBeVisible();
  await pressEnter(page.getByRole("button", { name: "Open cooking plan" }));
  await expect(
    page.getByRole("region", { name: "Prepared stock" }),
  ).toContainText("250 g recorded · 120 g planned here · 130 g left");
  await expect(
    page.getByRole("region", { name: "Linked recipes", exact: true }),
  ).toContainText("Portions from prepared stock are taken when you record");
  await pressEnter(page.getByRole("button", { name: "Save cooking plan" }));
  await expect(page.getByText("Cooking plan saved.")).toBeVisible();

  await pressEnter(page.getByRole("button", { name: "Mark as cooked" }));
  const review = page.getByRole("group", { name: "Review cooking effects" });
  const sauce = review.getByRole("group", {
    name: "Red sauce · Prepared portion of Sauce",
  });
  await expect(sauce.getByLabel("Actual requested amount (g)")).toHaveValue(
    "120",
  );
  await expect(
    review
      .getByRole("region", { name: "Portions that take nothing from stock" })
      .getByRole("listitem"),
  ).toHaveText(
    "Broth · 200 g · Not taken from stock. Planned to use it from the Broth batch, whose ingredients are not taken either.",
  );
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await review.screenshot({ path: "shots/cook-prepared-phone.png" });
  await page.setViewportSize({ width: 1280, height: 900 });
  await review.screenshot({ path: "shots/cook-prepared-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });

  await pressEnter(page.getByRole("button", { name: "Save cook record" }));
  await expect(
    page.getByText(
      /^Red sauce · Prepared portion of Sauce · Requested 120 · Actual 120 g · Deducted/,
    ),
  ).toContainText("250 → 130 g");

  await openSauce(page);
  await expect(page.getByText(/130 g/).first()).toBeVisible();
  await expect(page.getByText(/Cook [0-9a-f-]{36}/)).toBeVisible();
  await page.screenshot({ path: "shots/cook-prepared-stock-phone.png" });
});
