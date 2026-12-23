import { expect } from "@playwright/test";
import { test } from "./fixtures";

test("a committed recipe with a lost response is recovered after reload", async ({
  page,
  request,
}) => {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p29r_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).click();
  await page.getByRole("button", { name: "New recipe" }).click();
  await page.getByLabel("Title").fill("Recovered soup");
  const operations: string[] = [];
  await page.route(
    "**/api/recipes",
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      operations.push(route.request().postDataJSON().operation_id);
      const committed = await route.fetch();
      expect(committed.status()).toBe(201);
      await route.abort("failed");
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).click();
  await page.getByRole("button", { name: "New recipe" }).click();
  await expect(page.getByLabel("Title")).toHaveValue("Recovered soup");
  page.on("request", (r) => {
    if (r.url().endsWith("/api/recipes") && r.method() === "POST")
      operations.push(r.postDataJSON().operation_id);
  });
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(
    page.getByRole("heading", { name: "Recovered soup" }),
  ).toBeVisible();
  expect(new Set(operations).size).toBe(1);
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const result = await request.get("/api/recipes", {
    headers: { Authorization: "Bearer " + token },
  });
  expect(
    (await result.json()).recipes.filter(
      (r: { title: string }) => r.title === "Recovered soup",
    ),
  ).toHaveLength(1);
});

test("lines saved by a request whose reply was lost are not saved twice", async ({
  signedInPage: page,
}) => {
  await page.getByRole("button", { name: "New recipe" }).click();
  await page.getByLabel("Title").fill("Broth");
  await page.getByRole("button", { name: "Save recipe" }).click();
  await page.getByRole("button", { name: "Edit recipe" }).click();
  await page.getByRole("button", { name: "Add ingredient" }).click();
  await page.getByLabel("Ingredient 1").fill("Salt");
  await page.getByRole("button", { name: "Add step" }).click();
  await page.getByLabel("Step 1").fill("Stir");
  type Doc = Record<"ingredients" | "steps", Array<{ id: string }>>;
  let first: Doc | undefined;
  await page.route(
    "**/api/recipes/*",
    async (route) => {
      const committed = await route.fetch();
      first = ((await committed.json()) as { document: Doc }).document;
      await route.abort("failed");
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "Save recipe" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "Add ingredient" }).click();
  await page.getByLabel("Ingredient 2").fill("Pepper");
  await page.getByRole("button", { name: "Move up" }).nth(1).click();
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).click();
  await page.getByRole("button", { name: "Broth" }).click();
  await page.getByRole("button", { name: "Edit recipe" }).click();
  await page
    .getByRole("button", { name: "Keep my draft against this revision" })
    .click();
  const saving = page.waitForResponse((r) => r.request().method() === "PUT");
  await page.getByRole("button", { name: "Save recipe" }).click();
  const saved = ((await (await saving).json()) as { document: Doc }).document;
  expect(saved.ingredients).toMatchObject([
    { text: "Pepper" },
    { text: "Salt", id: first!.ingredients[0].id },
  ]);
  expect(saved.steps).toMatchObject([{ text: "Stir", id: first!.steps[0].id }]);
});
