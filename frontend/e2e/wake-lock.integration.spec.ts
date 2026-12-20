import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("active cooking requests a screen wake lock and survives denial", async ({
  page,
  request,
}) => {
  const tag = Math.random().toString(36).slice(2, 10);
  const credentials = {
    username: `wake_${tag}`,
    password: "correct-horse-battery",
  };
  const registered = await request.post("/api/auth/register", {
    data: { ...credentials, code: E2E_REGISTRATION_CODE },
  });
  expect(registered.status()).toBe(201);
  const { token } = await (
    await request.post("/api/auth/login", { data: credentials })
  ).json();
  const created = await request.post("/api/recipes", {
    headers: { authorization: `Bearer ${token}` },
    data: {
      title: `Wake ${tag}`,
      ingredients: ["200 g flour"],
      steps: [
        { text: "Mix", action: { label: "Mix", ingredient_positions: [0] } },
        "Rest",
      ],
    },
  });
  expect(created.status()).toBe(201);
  const recipe = await created.json();

  // Simulate a device that refuses the screen wake lock.
  await page.addInitScript(() => {
    (window as unknown as { __wakeRequests: number }).__wakeRequests = 0;
    Object.defineProperty(navigator, "wakeLock", {
      configurable: true,
      value: {
        request: async () => {
          (window as unknown as { __wakeRequests: number }).__wakeRequests += 1;
          throw new DOMException("denied", "NotAllowedError");
        },
      },
    });
  });
  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  await page.goto(`/recipes/${recipe.id}`);
  await page.getByRole("link", { name: "Start self-paced cooking" }).click();
  await page.getByRole("button", { name: "Start cooking" }).click();
  await expect(
    page.getByRole("heading", { name: recipe.title, level: 1 }),
  ).toBeVisible();

  await expect(
    page.getByText("Screen wake lock is unavailable on this device."),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => (window as unknown as { __wakeRequests: number }).__wakeRequests,
    ),
  ).toBeGreaterThan(0);
  // Denial must not block cooking controls.
  await expect(page.getByLabel("Track optional checks")).toBeVisible();
});
