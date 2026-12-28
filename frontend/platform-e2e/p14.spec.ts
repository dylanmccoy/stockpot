import { expect, type Locator } from "@playwright/test";
import { devMode, test, openLibrary } from "./fixtures";
import { apiUrl } from "./api-url";
import { pressEnter } from "./keyboard";
import { deeper, expectRevision, fromMenu, openUnits } from "./loaded";

test("scoped evidence, package conversion and usable yield survive reload", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p14_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await devMode(page);
  await expect(page.getByRole("button", { name: "New recipe" })).toBeVisible();
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  const base = apiUrl + "/api";
  const created = await request.post(base + "/recipes", {
    headers,
    data: {
      operation_id: "p14-create",
      document: {
        title: "Drained chickpeas",
        convention: "metric",
        ingredients: [
          {
            text: "1 400 g can chickpeas, drained",
            interpretation: {
              requirements: [
                {
                  choices: [
                    {
                      food: "Chickpeas",
                      amount: { value: "1", unit: "can" },
                      package: { value: "400", unit: "g" },
                      yield: {
                        amount: { value: "240", unit: "g" },
                        state: "drained",
                      },
                    },
                  ],
                },
              ],
            },
          },
        ],
        steps: [],
      },
    },
  });
  expect(created.status()).toBe(201);
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Drained chickpeas" }));
  await openUnits(page, pressEnter);
  await deeper(page, "More settings").click();
  await page.getByLabel("Measurement basis").selectOption("usable");
  await pressEnter(page.getByRole("button", { name: "Update measurements" }));
  await expect(page.getByText("240 g", { exact: true })).toBeVisible();
  await pressEnter(deeper(page, "Food measurement evidence"));
  const form = page.getByRole("group", { name: "New evidence" });
  await form.getByLabel("Food", { exact: true }).fill("Flour");
  await form.getByLabel("State", { exact: true }).fill("sifted");
  await form.getByLabel("Only in plans that name it").check();
  await form.getByLabel("Name in the plan").fill("level");
  await form.getByLabel("Source", { exact: true }).fill("kitchen scale");
  await form
    .getByRole("group", { name: "From amount" })
    .getByLabel("How much", { exact: true })
    .fill("1");
  await form
    .getByRole("group", { name: "From amount" })
    .getByLabel("Unit", { exact: true })
    .fill("cup");
  await form
    .getByRole("group", { name: "To amount" })
    .getByLabel("How much", { exact: true })
    .fill("120");
  await form
    .getByRole("group", { name: "To amount" })
    .getByLabel("Unit", { exact: true })
    .fill("g");
  await pressEnter(form.getByRole("button", { name: "Save evidence" }));
  await expect(page.getByText("Evidence saved.")).toBeVisible();
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Drained chickpeas" }));
  await openUnits(page, pressEnter);
  await pressEnter(deeper(page, "Food measurement evidence"));
  await expect(
    page.getByRole("button", { name: "Correct evidence" }),
  ).toBeVisible();
});

test("edit an equivalent, save and reopen the converted amount", async ({
  page,
  request,
}) => {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p14edit_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await devMode(page);
  await expect(page.getByRole("button", { name: "New recipe" })).toBeVisible();
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const created = await request.post(apiUrl + "/api/recipes", {
    headers: { Authorization: "Bearer " + token },
    data: {
      operation_id: "p14-edit-create",
      document: {
        title: "Flour test",
        convention: "metric",
        ingredients: [
          {
            text: "1 cup flour",
            interpretation: {
              requirements: [
                {
                  choices: [
                    {
                      food: "Flour",
                      amount: { value: "1", unit: "cup" },
                      equivalents: [{ value: 120, unit: "g" }],
                    },
                  ],
                },
              ],
            },
          },
        ],
        steps: [],
      },
    },
  });
  expect(created.status()).toBe(201);
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Flour test" }));
  await fromMenu(page, "Edit recipe", pressEnter);
  await pressEnter(
    page.getByRole("button", { name: "Details of 1 cup flour" }),
  );
  await page
    .getByRole("group", { name: "Amount", exact: true })
    .getByLabel("How much", { exact: true })
    .fill("2");
  await expect(page.getByText(/The food or amount changed/)).toBeVisible();
  await page.getByText("Packages and other measures").click();
  await pressEnter(page.getByRole("button", { name: "Add another unit" }));
  await page
    .getByRole("group", { name: "Same amount in another unit 1" })
    .getByLabel("How much", { exact: true })
    .fill("240");
  await pressEnter(page.getByRole("button", { name: "Save recipe" }));
  await expectRevision(page, 2);
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Flour test" }));
  await openUnits(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Update measurements" }));
  await page.getByLabel(/Unit for Flour/).selectOption("g");
  await expect(page.getByText("240 g", { exact: true })).toBeVisible();
});

test.describe("household measurements", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  for (const input of ["keyboard", "touch"]) {
    test(`both measurement saves survive reload by ${input}`, async ({
      signedInPage: page,
      request,
    }) => {
      const token = await page.evaluate(() =>
        sessionStorage.getItem("platform-token"),
      );
      const headers = { Authorization: "Bearer " + token };
      const get = async (path: string) => {
        const response = await request.get(apiUrl + "/api" + path, { headers });
        expect(response.status()).toBe(200);
        return response.json();
      };
      const created = await request.post(apiUrl + "/api/recipes", {
        headers,
        data: {
          operation_id: "create",
          document: {
            title: "Sifted flour",
            convention: "metric",
            ingredients: [
              {
                text: "1 cup sifted flour",
                interpretation: {
                  requirements: [
                    {
                      choices: [
                        {
                          food: "Flour",
                          state: "sifted",
                          amount: { value: "1", unit: "cup" },
                        },
                      ],
                    },
                  ],
                },
              },
            ],
          },
        },
      });
      expect(created.status()).toBe(201);
      const recipe = await created.json();
      const stock = await request.post(apiUrl + "/api/stock/change", {
        headers,
        data: {
          operation_id: "stock",
          food_id: "food:butter",
          action: "recalibrate",
          version: 0,
          amount: "600",
          unit: "g",
          reason: "Fixture",
        },
      });
      expect(stock.status()).toBe(200);
      const balances = await get("/stock");
      const history = await get("/stock/history/food:butter");
      const activate = async (control: Locator) => {
        if (input === "touch") await control.tap();
        else await pressEnter(control);
      };
      const open = async () => {
        await page.reload();
        const press = (name: string) =>
          activate(page.getByRole("button", { name, exact: true }));
        await openLibrary(page, activate);
        await press("Sifted flour");
        await openUnits(page, activate);
        await activate(deeper(page, "Food measurement evidence"));
      };
      const save = async (last: Locator, name: string) => {
        const button = page.getByRole("button", { name });
        if (input === "keyboard") {
          await last.press("Tab");
          await expect(button).toBeFocused();
          await expect(button).toHaveCSS("outline-style", "solid");
        }
        await activate(button);
      };
      await open();
      const form = page.getByRole("group", { name: "New evidence" });
      await form.getByLabel("Food", { exact: true }).fill("Flour");
      await form.getByLabel("State", { exact: true }).fill("sifted");
      await form.getByLabel("Convention").selectOption("metric");
      await form.getByLabel("Only in plans that name it").check();
      await form.getByLabel("Name in the plan").fill("level");
      await form.getByLabel("Source", { exact: true }).fill("kitchen scale");
      for (const [name, number, unit] of [
        ["From amount", "1", "cup"],
        ["To amount", "120", "g"],
      ]) {
        const group = form.getByRole("group", { name });
        await group.getByLabel("How much", { exact: true }).fill(number);
        await group.getByLabel("Unit", { exact: true }).fill(unit);
      }
      await save(form.getByLabel("Certainty"), "Save evidence");
      await expect(page.getByText("Evidence saved.")).toBeVisible();
      await page.getByLabel("Accounting food", { exact: true }).fill("Flour");
      await page.getByLabel("Accounting state").fill("sifted");
      const unit = page.getByLabel("Accounting unit", { exact: true });
      await unit.fill("g");
      await save(unit, "Save accounting unit");
      await expect(page.getByText("Accounting unit saved.")).toBeVisible();

      await open();
      await expect(
        page.getByText(/1 cup = 120 g.*kitchen scale/),
      ).toBeVisible();
      await activate(deeper(page, "More settings"));
      await page.getByLabel("Evidence context").fill("level");
      const accounting = page.getByLabel("Use food accounting units");
      if (input === "touch") await accounting.tap();
      else await accounting.press("Space");
      await activate(page.getByRole("button", { name: "Update measurements" }));
      await expect(page.getByText("120 g", { exact: true })).toBeVisible();
      expect((await get("/measurements/accounting")).preferences).toEqual([
        {
          food_key: "name:flour",
          state: "sifted",
          basis: "consumption",
          unit: "g",
        },
      ]);
      const { unmatched_food_count: _onlyInReplies, ...kept } = recipe;
      expect(await get("/recipes/" + recipe.id)).toEqual({
        ...kept,
        scale: "1",
        step_details: [],
        last_rating: null,
        last_note: null,
        tags: [],
      });
      expect(await get("/stock")).toEqual(balances);
      expect(await get("/stock/history/food:butter")).toEqual(history);
    });
  }
});
