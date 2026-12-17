import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("local conversion previews, reviews and persists only after approval", async ({
  page,
  request,
}) => {
  const response = await request.post("/api/auth/register", {
    data: {
      username: "local_" + Math.random().toString(36).slice(2, 12),
      password: "correct-horse-battery",
      code: E2E_REGISTRATION_CODE,
    },
  });
  expect(response.status()).toBe(201);
  const { token, user } = (await response.json()) as {
    token: string;
    user: { id: number };
  };
  await page.goto("/login");
  await page.evaluate(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  await page.goto("/conversions/new");
  await page.getByLabel("Source text").fill("Soup with onion");
  await page.getByRole("button", { name: "Create review draft" }).click();
  await page.getByRole("button", { name: "Use a local provider" }).click();
  await page.getByLabel("Local provider").selectOption("kitchen");
  await expect(page.getByLabel("Material to send")).toHaveValue(
    /Soup with onion/,
  );
  await page.getByRole("button", { name: "Test local provider" }).click();
  await expect(page.getByText("Local provider is available.")).toBeVisible();
  await page.getByRole("button", { name: "Request local draft" }).click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Local soup",
  );
  await expect(page.getByText("Confirm the onion amount.")).toBeVisible();
  const headers = { authorization: "Bearer " + token };
  const recipes = async () =>
    (await (await request.get("/api/recipes", { headers })).json()) as Array<{
      created_by: { id: number };
      title: string;
    }>;
  expect(
    (await recipes()).filter((recipe) => recipe.created_by.id === user.id),
  ).toHaveLength(0);
  await page.reload();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Local soup",
  );
  await page.getByText("Confirm the onion amount.").click();
  await page.getByRole("button", { name: "Approve recipe" }).click();
  await expect(page.getByRole("heading", { name: "Local soup" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Local soup" })).toBeVisible();
  expect(
    (await recipes()).filter(
      (recipe) =>
        recipe.created_by.id === user.id && recipe.title === "Local soup",
    ),
  ).toHaveLength(1);
});
