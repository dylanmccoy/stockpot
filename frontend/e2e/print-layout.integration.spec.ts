import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("print tables repeat headers and fit the sheet width", async ({
  page,
  request,
}) => {
  const tag = Math.random().toString(36).slice(2, 10);
  const credentials = {
    username: `print_${tag}`,
    password: "correct-horse-battery",
  };
  await request.post("/api/auth/register", {
    data: { ...credentials, code: E2E_REGISTRATION_CODE },
  });
  const { token } = await (
    await request.post("/api/auth/login", { data: credentials })
  ).json();
  const created = await request.post("/api/recipes", {
    headers: { authorization: `Bearer ${token}` },
    data: {
      title: `Print ${tag}`,
      ingredients: [
        { item: "flour", quantity: 200, unit: "g" },
        { item: "milk", quantity: 300, unit: "ml" },
      ],
      steps: [
        {
          text: "Whisk dry.",
          action: {
            label: "Whisk dry",
            ingredient_positions: [0],
            output_name: "Dry",
          },
        },
        {
          text: "Whisk wet.",
          action: {
            label: "Whisk wet",
            ingredient_positions: [1],
            output_name: "Wet",
          },
        },
        {
          text: "Combine.",
          action: { label: "Combine", input_step_positions: [0, 1] },
        },
      ],
    },
  });
  expect(created.status()).toBe(201);
  const recipe = await created.json();
  await page.addInitScript(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/recipes/${recipe.id}`);
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  await page.emulateMedia({ media: "print" });
  await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
  const sheet = page.locator("[data-print-sheet]");
  await sheet.waitFor({ state: "attached" });
  const measured = await sheet.evaluate((root) => {
    const table = root.querySelector("table")!;
    const head = table.querySelector("thead")!;
    return {
      headerDisplay: getComputedStyle(head).display,
      tableRight: table.getBoundingClientRect().right,
      sheetRight: root.getBoundingClientRect().right,
    };
  });
  expect(measured.headerDisplay).toBe("table-header-group");
  expect(measured.tableRight).toBeLessThanOrEqual(measured.sheetRight + 1);
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
});
