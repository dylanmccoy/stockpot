import { expect, test } from "@playwright/test";
import { apiUrl } from "./api-url";
import { pressEnter } from "./keyboard";
import { deeper, openChoices, saveChoices } from "./loaded";
import { devMode, openLibrary } from "./fixtures";

test("personal cooking choices scale and reopen without changing the recipe", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p15_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await devMode(page);
  await expect(page.getByRole("button", { name: "New recipe" })).toBeVisible();
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const headers = { Authorization: "Bearer " + token };
  const response = await request.post(apiUrl + "/api/recipes", {
    headers,
    data: {
      operation_id: "p15-create",
      document: {
        title: "Omelette",
        ingredients: [
          {
            text: "1 egg",
            interpretation: {
              requirements: [
                {
                  choices: [
                    { food: "egg", amount: { value: "1", unit: "unit" } },
                  ],
                },
              ],
            },
          },
          {
            text: "oregano",
            interpretation: {
              requirements: [
                {
                  choices: [
                    {
                      food: "fresh oregano",
                      amount: { value: "1", unit: "tsp" },
                    },
                    {
                      food: "dried oregano",
                      amount: { value: "1/2", unit: "tsp" },
                    },
                  ],
                },
              ],
            },
          },
          {
            text: "parsley",
            interpretation: {
              requirements: [
                {
                  optional: true,
                  choices: [{ food: "parsley", amount: { kind: "to_taste" } }],
                },
              ],
            },
          },
        ],
        steps: [{ text: "Add fresh oregano and parsley." }],
      },
    },
  });
  expect(response.status()).toBe(201);
  const original = await response.json();
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Omelette" }));
  const section = await openChoices(page, pressEnter);
  const row = (food: string) =>
    section.getByRole("button", { name: new RegExp("^" + food + " ") });
  const multiplier = section.getByLabel("Exact multiplier");
  const leftOut = section.getByLabel("Leave out parsley");
  await expect(
    section.getByText("Nothing is saved, so Cook follows the recipe."),
  ).toBeVisible();
  await pressEnter(row("fresh oregano"));
  await section.getByRole("radio", { name: /^dried oregano/ }).check();
  await pressEnter(row("parsley"));
  await leftOut.check();
  await pressEnter(deeper(section, /More$/));
  await multiplier.fill("3/2");
  await pressEnter(
    section.getByRole("button", { name: "Use this multiplier" }),
  );
  await saveChoices(section, pressEnter);
  await pressEnter(row("egg"));
  await pressEnter(deeper(section, "Stock details"));
  await expect(
    section.getByText("Buy 2 whole eggs", { exact: false }),
  ).toBeVisible();
  await pressEnter(deeper(section, "How this is worked out"));
  const planned = section.getByRole("region", { name: "Planned steps" });
  await expect(planned.getByRole("listitem")).toContainText(
    "Add fresh oregano and parsley.",
  );
  await expect(planned.getByText(/^Use dried oregano/)).toBeVisible();
  await page.reload();
  await openLibrary(page, pressEnter);
  await pressEnter(page.getByRole("button", { name: "Omelette" }));
  await openChoices(page, pressEnter);
  await expect(
    section.getByText(/^(Not saved yet|Nothing is saved)/),
  ).toHaveCount(0);
  await expect(multiplier).toHaveValue("3/2");
  await pressEnter(row("parsley"));
  await expect(leftOut).toBeChecked();
  const unchanged = await request.get(apiUrl + "/api/recipes/" + original.id, {
    headers,
  });
  expect((await unchanged.json()).revision_id).toBe(original.revision_id);

  // Archived on another device: the choices give the reason and stay usable.
  const archived = await request.post(
    apiUrl + "/api/recipes/" + original.id + "/archive",
    {
      headers,
      data: {
        operation_id: "p15-archive",
        base_revision: original.revision_id,
      },
    },
  );
  expect(archived.ok()).toBe(true);
  const save = section.getByRole("button", { name: "Save", exact: true });
  const conflict = section.getByText(
    "Your choices were changed on another device",
  );
  // A choice is worked out by itself, and Save is the one press that is left.
  await leftOut.uncheck();
  await expect(
    section.getByRole("alert").filter({ hasText: "Unarchive" }),
  ).toBeVisible();
  await pressEnter(save);
  await expect(save).toHaveAccessibleDescription(/Unarchive/);
  await expect(conflict).toHaveCount(0);
  await expect(save).toBeEnabled();
});
