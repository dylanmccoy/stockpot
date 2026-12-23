import { expect, test } from "@playwright/test";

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
      (r: { document: { title: string } }) =>
        r.document.title === "Recovered soup",
    ),
  ).toHaveLength(1);
});
