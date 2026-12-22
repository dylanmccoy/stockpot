import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("review a conversion before saving and retain provenance after reload", async ({
  page,
  request,
}) => {
  const title = "My soup " + Math.random().toString(36).slice(2, 10);
  const registered = await request.post("/api/auth/register", {
    data: {
      username: `convert_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      password: "correct-horse-battery",
      code: E2E_REGISTRATION_CODE,
    },
  });
  expect(registered.status()).toBe(201);
  const { token } = (await registered.json()) as { token: string };
  await page.goto("/login");
  await page.evaluate(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  await page.goto("/conversions/new");
  await page.getByLabel("Source text").fill("Soup");
  await page
    .getByLabel("Source URL", { exact: true })
    .fill("https://example.org/soup");
  await page.getByLabel("Attribution", { exact: true }).fill("A cook");
  await page.getByRole("button", { name: "Create review draft" }).click();
  await expect(
    page.getByRole("heading", { name: "Review conversion" }),
  ).toBeVisible();
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page
    .getByLabel("Import structured response JSON")
    .fill('{"title":"Other soup","ingredients":["1 egg"]}');
  await page.getByRole("button", { name: "Import or retry" }).click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(title);
  const headers = { authorization: `Bearer ${token}` };
  const recipesBefore = (await (
    await request.get("/api/recipes", { headers })
  ).json()) as Array<{ title: string }>;
  expect(recipesBefore.map((recipe) => recipe.title)).not.toContain(title);
  await page.getByRole("button", { name: "Approve recipe" }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  const recipesAfter = (await (
    await request.get("/api/recipes", { headers })
  ).json()) as Array<{ title: string }>;
  expect(recipesAfter.filter((recipe) => recipe.title === title)).toHaveLength(
    1,
  );
  await page.reload();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await page.getByRole("link", { name: "Conversion provenance" }).click();
  await expect(page.getByText("Attribution · A cook")).toBeVisible();
  await expect(
    page.getByText("Source URL · https://example.org/soup"),
  ).toBeVisible();
});
