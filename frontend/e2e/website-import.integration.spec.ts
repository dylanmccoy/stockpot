import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("unsafe website import offers manual review without saving or contacting a provider", async ({
  page,
  request,
}) => {
  const registered = await request.post("/api/auth/register", {
    data: {
      username: `website_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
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
  const providerRequests: string[] = [];
  page.on("request", (req) => {
    if (/\/(hosted-ai|local-ai)(\/|$)/.test(new URL(req.url()).pathname)) {
      providerRequests.push(req.url());
    }
  });
  await page.goto("/conversions/new");
  await page.getByLabel("Public recipe URL").fill("http://127.0.0.1/private");
  await page.getByRole("button", { name: "Preview website recipe" }).click();
  await expect(page.getByRole("alert")).toContainText("Paste the source");
  await expect(page.getByLabel("Source URL")).toHaveValue(
    "http://127.0.0.1/private",
  );
  await page.getByLabel("Source text").fill("Toast");
  await page.getByLabel("Attribution").fill("A cook");
  await page.getByRole("button", { name: "Create review draft" }).click();
  await expect(
    page.getByRole("heading", { name: "Review conversion" }),
  ).toBeVisible();
  await page.getByLabel("Title", { exact: true }).fill("Corrected toast");
  const headers = { authorization: `Bearer ${token}` };
  expect(await (await request.get("/api/recipes", { headers })).json()).toEqual(
    [],
  );
  await page.getByRole("button", { name: "Approve recipe" }).click();
  await expect(
    page.getByRole("heading", { name: "Corrected toast" }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Corrected toast" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Conversion provenance" }).click();
  await expect(page.getByText("Attribution · A cook")).toBeVisible();
  expect(providerRequests).toEqual([]);
});
