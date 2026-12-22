import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("link a saved sauce twice and open its scaled method", async ({
  page,
  request,
}) => {
  const tag = Math.random().toString(36).slice(2, 10);
  const auth = await request.post("/api/auth/register", {
    data: {
      username: `links_${tag}`,
      password: "correct-horse-battery",
      code: E2E_REGISTRATION_CODE,
    },
  });
  expect(auth.status()).toBe(201);
  const { token } = await auth.json();
  const headers = { authorization: `Bearer ${token}` };
  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  const sauce = await (
    await request.post("/api/recipes", {
      headers,
      data: {
        title: `Sauce ${tag}`,
        yield_quantity: 400,
        yield_unit: "g",
        ingredients: [{ item: `Tomato ${tag}`, quantity: 200, unit: "g" }],
        steps: ["Simmer sauce"],
      },
    })
  ).json();
  const parent = await (
    await request.post("/api/recipes", {
      headers,
      data: { title: `Pasta ${tag}` },
    })
  ).json();
  await page.goto(`/recipes/${parent.id}/edit`);
  await page.getByRole("button", { name: "Add linked recipe" }).click();
  await page.getByLabel("Saved recipe").selectOption(String(sauce.id));
  await page.getByLabel("Required amount").fill("200");
  await page.getByLabel("Required unit").fill("g");
  await page.getByRole("button", { name: "Add linked recipe" }).click();
  const second = page.getByRole("group", { name: "Linked use 2" });
  await second.getByLabel("Saved recipe").selectOption(String(sauce.id));
  await second.getByLabel("Required amount").fill("200");
  await second.getByLabel("Required unit").fill("g");
  await second.getByLabel("Batch name").fill("Batch 1");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText(/Batch 1.*400 g required/)).toBeVisible();
  await page.reload();
  await page.getByText(/Batch 1.*400 g required/).click();
  await page.getByRole("link", { name: "Open linked method" }).click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === `/recipes/${sauce.id}` &&
      url.searchParams.get("multiplier") === "1",
  );
  await expect(page.getByText("Simmer sauce")).toBeVisible();
});
