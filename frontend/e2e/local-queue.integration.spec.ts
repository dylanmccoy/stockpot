import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("paused local request survives reload and is retrieved explicitly", async ({
  page,
  request,
}) => {
  test.setTimeout(120000);
  const response = await request.post("/api/auth/register", {
    data: {
      username: "queue_" + Math.random().toString(36).slice(2, 12),
      password: "correct-horse-battery",
      code: E2E_REGISTRATION_CODE,
    },
  });
  expect(response.status()).toBe(201);
  const { token } = (await response.json()) as { token: string };
  await page.goto("/login");
  await page.evaluate(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  await page.goto("/conversions/new");
  await page.getByLabel("Source text").fill("Soup with onion");
  await page
    .getByRole("button", { name: "Create review draft" })
    .press("Enter");
  await page
    .getByRole("button", { name: "Use a local provider" })
    .press("Enter");
  await page.getByLabel("Local provider").selectOption("kitchen-queue");
  await expect(
    page.getByText(/stores prompts and results on the host PC/),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Test local provider" })
    .press("Enter");
  await expect(
    page.getByRole("button", { name: "Queue local draft" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Queue local draft" }).press("Enter");
  await expect(page.getByText(/Local request.*paused/)).toBeVisible();
  await page.reload();
  await page
    .getByRole("button", { name: "Use a local provider" })
    .press("Enter");
  await expect(page.getByText(/Local request.*paused/)).toBeVisible();
  const port = Number(process.env.RECIPE_E2E_BACKEND_PORT ?? 8971) + 1000;
  expect(
    (await request.post("http://127.0.0.1:" + port + "/test/complete")).ok(),
  ).toBeTruthy();
  await page.getByRole("button", { name: "Retry queue status" }).count();
  await expect(
    page.getByRole("button", { name: "Retrieve draft for review" }),
  ).toBeVisible({ timeout: 25000 });
  await page
    .getByRole("button", { name: "Retrieve draft for review" })
    .press("Enter");
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "Queued soup",
  );
  await page.getByRole("button", { name: "Approve recipe" }).press("Enter");
  await expect(
    page.getByRole("heading", { name: "Queued soup" }),
  ).toBeVisible();
});
