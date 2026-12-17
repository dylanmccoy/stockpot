import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

// Stub the hosted HTTP boundary in the browser. Backend provider transport and
// consent validation are covered with a controlled server in test_hosted_conversion.py.
test("hosted requests require consent and remain reviewable after retry", async ({
  page,
  request,
}) => {
  const registered = await request.post("/api/auth/register", {
    data: {
      username: "hosted_" + Math.random().toString(36).slice(2, 12),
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
  const submissions: unknown[] = [];
  await page.route("**/api/conversion-drafts/hosted-ai/providers", (route) =>
    route.fulfill({
      json: [
        {
          name: "cloud",
          endpoint: "https://provider.example/v1/chat/completions",
          model: "cook",
        },
      ],
    }),
  );
  await page.route("**/api/conversion-drafts/*/hosted-ai/preview?*", (route) =>
    route.fulfill({
      json: {
        endpoint: "https://provider.example/v1/chat/completions",
        payload: {
          model: "cook",
          messages: [{ role: "user", content: "Soup" }],
        },
        token: "preview",
      },
    }),
  );
  await page.route("**/api/conversion-drafts/*/hosted-ai", async (route) => {
    const body = route.request().postDataJSON() as {
      revision: number;
      consent: boolean;
    };
    submissions.push(body);
    if (submissions.length === 1) {
      await route.fulfill({
        status: 502,
        json: { detail: "Hosted provider unavailable." },
      });
      return;
    }
    const url = route
      .request()
      .url()
      .replace(/\/hosted-ai$/, "/import");
    const response = await page.request.post(url, {
      headers: { authorization: "Bearer " + token },
      data: {
        revision: body.revision,
        response: {
          title: "Soup",
          ingredients: ["1 onion"],
          steps: ["Chop onion."],
        },
      },
    });
    await route.fulfill({ response });
  });
  await page.goto("/conversions/new");
  await page.getByLabel("Source text").fill("Soup");
  await page.getByRole("button", { name: "Create review draft" }).click();
  await page.getByLabel("Title", { exact: true }).fill("My soup");
  await page.getByRole("button", { name: "Use a hosted provider" }).click();
  await page.getByLabel("Hosted provider").selectOption("cloud");
  await expect(page.getByLabel("Payload to send")).toHaveValue(/Soup/);
  await page.getByRole("button", { name: "Cancel hosted request" }).click();
  expect(submissions).toEqual([]);
  await page.getByRole("button", { name: "Use a hosted provider" }).click();
  await page.getByLabel("Hosted provider").selectOption("cloud");
  await page
    .getByLabel("I consent to send this payload to this destination")
    .check();
  await page.getByRole("button", { name: "Request hosted draft" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Hosted provider unavailable",
  );
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "My soup",
  );
  await page
    .getByLabel("I consent to send this payload to this destination")
    .check();
  await page.getByRole("button", { name: "Request hosted draft" }).click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue(
    "My soup",
  );
  await page.getByRole("button", { name: "Approve recipe" }).click();
  await expect(page.getByRole("heading", { name: "My soup" })).toBeVisible();
  expect(submissions).toHaveLength(2);
  expect(
    submissions.every((item) => (item as { consent: boolean }).consent),
  ).toBe(true);
});
