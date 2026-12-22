import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("recover a committed recording after losing its response and reloading", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const tag = Math.random().toString(36).slice(2, 10);
  const registered = await request.post("/api/auth/register", {
    data: {
      username: "retry_" + tag,
      password: "correct-horse-battery",
      code: E2E_REGISTRATION_CODE,
    },
  });
  expect(registered.status()).toBe(201);
  const token = (await registered.json()).token as string;
  const headers = { authorization: "Bearer " + token };
  const flour = "flour " + tag;
  const recipeResponse = await request.post("/api/recipes", {
    headers,
    data: {
      title: "Bread " + tag,
      ingredients: [{ item: flour, quantity: 100, unit: "g" }],
    },
  });
  expect(recipeResponse.status()).toBe(201);
  const recipe = await recipeResponse.json();
  await request.post("/api/inventory", {
    headers,
    data: { item: flour, quantity: 300, unit: "g" },
  });
  const sessionResponse = await request.post("/api/cooking-sessions", {
    headers,
    data: {
      title: "Retry dinner " + tag,
      dishes: [{ recipe_id: recipe.id, recipe_created_at: recipe.created_at }],
    },
  });
  expect(sessionResponse.status()).toBe(201);
  const session = await sessionResponse.json();
  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  let firstBody: unknown;
  await page.route("**/api/cooking-sessions/*/completion", async (route) => {
    if (route.request().method() !== "POST" || firstBody) {
      await route.continue();
      return;
    }
    firstBody = route.request().postDataJSON();
    const committed = await route.fetch();
    expect(committed.status()).toBe(201);
    await route.abort("failed");
  });
  await page.goto(`/cooking/${session.id}`);
  await page.getByRole("button", { name: "Mark as cooked" }).click();
  await page.getByRole("button", { name: "Confirm recording" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "Network request failed",
  );
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.reload();
  await expect(page.getByText("Session completed")).toBeVisible();
  const retry = page.waitForRequest(
    (r) => r.method() === "POST" && r.url().endsWith("/completion"),
  );
  await page.getByRole("button", { name: "Recover recording" }).click();
  expect((await retry).postDataJSON()).toEqual(firstBody);
  await expect(
    page.getByRole("button", { name: "Recover recording" }),
  ).toBeHidden();
  const inventory = await (
    await request.get("/api/inventory", { headers })
  ).json();
  expect(
    inventory.find((row: { item: string }) => row.item === flour).quantity_base,
  ).toBe(200);
  const history = await (
    await request.get("/api/cooking-sessions/history", { headers })
  ).json();
  expect(
    history.filter(
      (row: { title: string }) => row.title === "Retry dinner " + tag,
    ),
  ).toHaveLength(1);
});
