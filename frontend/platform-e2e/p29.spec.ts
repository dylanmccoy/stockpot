import { expect, test } from "@playwright/test";
import { pressEnter } from "./keyboard";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test("keyboard and touch conversion preserve checklist, drafts and account isolation", async ({
  page,
  request,
}) => {
  const alice = "p29a_" + Date.now();
  const bob = "p29b_" + Date.now();
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill(alice);
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await expect(page.getByRole("button", { name: "New recipe" })).toBeVisible();
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  const created = await request.post("/api/recipes", {
    headers,
    data: {
      operation_id: "recipe",
      document: {
        title: "P29 soup",
        ingredients: [
          {
            text: "1 cup milk",
            interpretation: {
              requirements: [
                {
                  choices: [
                    { food: "Milk", amount: { value: "1", unit: "cup" } },
                  ],
                },
              ],
            },
          },
        ],
        steps: [{ text: "Simmer." }],
      },
    },
  });
  expect(created.status()).toBe(201);
  await page.reload();
  await pressEnter(page.getByRole("button", { name: "Load library" }));
  await pressEnter(page.getByRole("button", { name: "P29 soup" }));
  await pressEnter(page.getByRole("button", { name: "Open cooking plan" }));
  const checklist = page.getByLabel("Cooking checklist");
  await checklist.getByRole("checkbox", { name: "1 cup milk" }).check();
  await checklist.getByRole("checkbox", { name: "Simmer." }).check();
  await pressEnter(page.getByRole("button", { name: /Convert quantity for/ }));
  await expect(page.getByLabel("Quick display units")).toBeFocused();
  expect(
    await page
      .getByLabel("Quick display units")
      .evaluate((el) => getComputedStyle(el).outlineStyle),
  ).not.toBe("none");
  await page.setViewportSize({ width: 780, height: 844 });
  await page.evaluate(() =>
    document.documentElement.style.setProperty("zoom", "2"),
  );
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    )
    .toBeTruthy();
  await page.getByLabel("Quick display units").selectOption("metric");
  await page.evaluate(() =>
    document.documentElement.style.removeProperty("zoom"),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    checklist.getByRole("checkbox", { name: "1 cup milk" }),
  ).toBeChecked();
  await expect(
    checklist.getByRole("checkbox", { name: "Simmer." }),
  ).toBeChecked();
  await pressEnter(page.getByRole("button", { name: "Save cooking plan" }));
  await expect(page.getByText("Cooking plan saved.")).toBeVisible();
  await page.reload();
  await pressEnter(page.getByRole("button", { name: "Load library" }));
  await pressEnter(page.getByRole("button", { name: "P29 soup" }));
  await pressEnter(page.getByRole("button", { name: "Open cooking plan" }));
  await expect(
    page
      .getByLabel("Cooking checklist")
      .getByRole("checkbox", { name: "Simmer." }),
  ).toBeChecked();
  await pressEnter(page.getByRole("button", { name: "Edit recipe" }));
  await page.getByLabel("Title").fill("Private unsaved soup");
  await page.context().setOffline(true);
  await expect(page.getByText(/Connection interrupted/)).toBeVisible();
  await expect(page.getByLabel("Title")).toHaveValue("Private unsaved soup");
  await page.context().setOffline(false);
  await page.reload();
  await pressEnter(page.getByRole("button", { name: "Load library" }));
  await pressEnter(page.getByRole("button", { name: "P29 soup" }));
  await pressEnter(page.getByRole("button", { name: "Edit recipe" }));
  await expect(page.getByLabel("Title")).toHaveValue("Private unsaved soup");
  await pressEnter(page.getByRole("button", { name: "Sign out" }));
  await page.getByLabel("Username").fill(bob);
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await expect(page.getByRole("button", { name: "New recipe" })).toBeVisible();
  expect(
    await page.evaluate(() =>
      Object.keys(sessionStorage).filter((k) =>
        k.startsWith("stockpot.private-draft."),
      ),
    ),
  ).toEqual([]);
  await expect(page.getByText("Private unsaved soup")).toHaveCount(0);
});

test("interrupted stock writes stay unconfirmed until a successful retry", async ({
  page,
  request,
}) => {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p29s_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await expect(
    page.getByRole("button", { name: "Food stock", exact: true }),
  ).toBeVisible();
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  await page.getByRole("button", { name: "Food stock", exact: true }).tap();
  await page.getByRole("button", { name: "Browse tracking settings" }).tap();
  await page
    .getByRole("button", { name: /Butter.*quantity/ })
    .first()
    .tap();
  await page.getByLabel("Quantity", { exact: true }).fill("100");
  await page.getByLabel("Reason").fill("Physical count");
  const operations: string[] = [];
  await page.route(
    "**/api/stock/change",
    async (route) => {
      operations.push(route.request().postDataJSON().operation_id);
      const committed = await route.fetch();
      expect(committed.ok()).toBeTruthy();
      await route.abort("failed");
    },
    { times: 1 },
  );
  page.on("request", (r) => {
    if (r.url().endsWith("/api/stock/change"))
      operations.push(r.postDataJSON().operation_id);
  });
  await page.getByRole("button", { name: "Save stock change" }).tap();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByText("Stock change saved.")).toHaveCount(0);
  await page.getByRole("button", { name: "Save stock change" }).tap();
  await expect(page.getByText("Stock change saved.")).toBeVisible();
  expect(new Set(operations).size).toBe(1);
  const history = await request.get("/api/stock/history/food:butter", {
    headers: { Authorization: "Bearer " + token },
  });
  expect((await history.json()).changes).toHaveLength(1);
});
