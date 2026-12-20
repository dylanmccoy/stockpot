import { expect, test, type Page } from "@playwright/test";
import { apiUrl } from "./api-url";

function pancakes() {
  return {
    title: "Pancakes",
    ingredients: [
      { id: "temp:wet", text: "200 ml milk" },
      { id: "temp:dry", text: "150 g flour" },
    ],
    steps: [
      { id: "temp:s-wet", text: "Whisk the milk." },
      { id: "temp:s-dry", text: "Sift the flour." },
      { id: "temp:s-mix", text: "Combine both." },
      { id: "temp:s-cook", text: "Cook on the griddle." },
    ],
    engineering: {
      complete: true,
      totals: [
        { ingredient_id: "temp:wet", quantity: "200", unit: "ml" },
        { ingredient_id: "temp:dry", quantity: "150", unit: "g" },
      ],
      actions: [
        {
          id: "wet-a",
          step_id: "temp:s-wet",
          label: "Whisk milk",
          prerequisites: [],
          active_minutes: "2",
          inputs: [
            { source: "ingredient", source_id: "temp:wet", remainder: true },
          ],
          outputs: [{ id: "wet-out", label: "Milk" }],
        },
        {
          id: "dry-a",
          step_id: "temp:s-dry",
          label: "Sift flour",
          prerequisites: [],
          active_minutes: "1",
          inputs: [
            { source: "ingredient", source_id: "temp:dry", remainder: true },
          ],
          outputs: [{ id: "dry-out", label: "Flour" }],
        },
        {
          id: "mix",
          step_id: "temp:s-mix",
          label: "Combine",
          prerequisites: ["wet-a", "dry-a"],
          active_minutes: "1",
          inputs: [
            { source: "output", source_id: "wet-out" },
            { source: "output", source_id: "dry-out" },
          ],
          outputs: [{ id: "batter", label: "Batter" }],
        },
        {
          id: "cook",
          step_id: "temp:s-cook",
          label: "Cook pancakes",
          prerequisites: ["mix"],
          active_minutes: "3",
          passive_minutes: "2",
          temperature: "180 C",
          equipment: "griddle",
          inputs: [{ source: "output", source_id: "batter" }],
          outputs: [],
        },
      ],
    },
  };
}

async function signUp(page: Page, name: string) {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill(name);
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).press("Enter");
  await expect(page.getByRole("button", { name: "New recipe" })).toBeEnabled();
  return page.evaluate(() => sessionStorage.getItem("platform-token"));
}

test("engineering table follows the saved scale and switches without changing the recipe", async ({
  page,
  request,
  browser,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const token = await signUp(page, "e02a1_" + Date.now());
  const headers = { Authorization: "Bearer " + token };
  const created = await request.post(apiUrl + "/api/recipes", {
    headers,
    data: { operation_id: "e02a1-pancakes", document: pancakes() },
  });
  expect(created.status()).toBe(201);
  const recipe = await created.json();
  const plain = await request.post(apiUrl + "/api/recipes", {
    headers,
    data: {
      operation_id: "e02a1-soup",
      document: {
        title: "Plain soup",
        ingredients: [{ text: "1 onion" }],
        steps: [{ text: "Chop the onion." }],
      },
    },
  });
  expect(plain.status()).toBe(201);

  await page.reload();
  await page.getByRole("button", { name: "Load library" }).press("Enter");
  await page.getByRole("button", { name: "Plain soup" }).press("Enter");
  await expect(page.getByText("Chop the onion.")).toBeVisible();
  await expect(page.getByRole("group", { name: "Recipe format" })).toHaveCount(
    0,
  );

  await page.reload();
  await page.getByRole("button", { name: "Load library" }).press("Enter");
  await page.getByRole("button", { name: "Pancakes" }).press("Enter");
  await expect(
    page.getByRole("group", { name: "Recipe format" }),
  ).toBeVisible();
  // The switch is disabled until the saved preference loads; wait so the press is not lost.
  await expect(page.getByRole("button", { name: "Engineering" })).toBeEnabled();
  await page.getByRole("button", { name: "Engineering" }).press("Enter");
  await expect(
    page.getByRole("region", { name: "Scrollable engineering table" }),
  ).toBeVisible();
  await expect(
    page.getByText("Joins Sift flour from another row"),
  ).toBeVisible();
  await expect(
    page.getByText("150 g flour · 150 g (remainder)").first(),
  ).toBeVisible();

  await page.getByRole("button", { name: "Open cooking plan" }).press("Enter");
  await page.getByLabel("Cooking scale", { exact: true }).fill("2");
  await page.getByRole("button", { name: "Save cooking plan" }).press("Enter");
  await expect(page.getByText("Cooking plan saved.")).toBeVisible();
  await expect(
    page.getByText("150 g flour · 300 g (remainder)").first(),
  ).toBeVisible();
  await expect(page.getByText("Amounts for scale 2.")).toBeVisible();
  // No page-level overflow at phone width: the long table scrolls inside its own region.
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);

  await page.getByRole("button", { name: "Traditional" }).press("Enter");
  await expect(page.getByText("Chop the onion.")).toHaveCount(0);
  await expect(
    page
      .getByRole("heading", { name: "Steps" })
      .locator("xpath=following-sibling::ol[1]")
      .getByText("Sift the flour.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Engineering" }).press("Enter");
  await expect(
    page.getByText("150 g flour · 300 g (remainder)").first(),
  ).toBeVisible();

  await page.reload();
  await page.getByRole("button", { name: "Load library" }).press("Enter");
  await page.getByRole("button", { name: "Pancakes" }).press("Enter");
  await expect(
    page.getByRole("button", { name: "Engineering" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByText("150 g flour · 300 g (remainder)").first(),
  ).toBeVisible();

  const unchanged = await request.get(apiUrl + "/api/recipes/" + recipe.id, {
    headers,
  });
  expect((await unchanged.json()).revision_id).toBe(recipe.revision_id);

  const other = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const otherPage = await other.newPage();
  const otherToken = await signUp(otherPage, "e02a1b_" + Date.now());
  const otherHeaders = { Authorization: "Bearer " + otherToken };
  const otherCreated = await request.post(apiUrl + "/api/recipes", {
    headers: otherHeaders,
    data: { operation_id: "e02a1-other", document: pancakes() },
  });
  expect(otherCreated.status()).toBe(201);
  await otherPage.reload();
  await otherPage.getByRole("button", { name: "Load library" }).press("Enter");
  await otherPage.getByRole("button", { name: "Pancakes" }).press("Enter");
  await expect(
    otherPage.getByRole("button", { name: "Traditional" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    otherPage.getByRole("button", { name: "Engineering" }),
  ).toHaveAttribute("aria-pressed", "false");
  await other.close();
});
