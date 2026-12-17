import { expect, test } from "@playwright/test";
import { E2E_REGISTRATION_CODE } from "./integration.env";

test("print sheets preserve scale, references and multipage instructions", async ({
  page,
  request,
}, testInfo) => {
  const registration = await request.post("/api/auth/register", {
    data: {
      username:
        "print_" +
        Date.now().toString(36) +
        Math.random().toString(36).slice(2, 7),
      password: "correct-horse-battery",
      code: E2E_REGISTRATION_CODE,
    },
  });
  expect(registration.status()).toBe(201);
  const { token } = (await registration.json()) as { token: string };
  const response = await request.post("/api/recipes", {
    headers: { authorization: "Bearer " + token },
    data: {
      title: "Printed kitchen sheet",
      ingredients: Array.from({ length: 12 }, (_, i) => ({
        item: "Ingredient " + (i + 1),
        quantity: 100,
        unit: "g",
      })),
      steps: Array.from({ length: 12 }, (_, i) => ({
        text: "Complete instruction " + (i + 1),
        action: {
          label: "Prepare " + (i + 1),
          ingredient_positions: [i],
          output_name: "Result " + (i + 1),
        },
      })),
      notes: "Serve warm",
    },
  });
  expect(response.status()).toBe(201);
  const { id } = (await response.json()) as { id: number };
  await page.addInitScript(() => {
    window.print = () => {
      document.body.dataset.printCalled = "yes";
      window.dispatchEvent(new Event("beforeprint"));
    };
  });
  await page.goto("/login");
  await page.evaluate(
    (value) => localStorage.setItem("recipe.token", value),
    token,
  );
  await page.goto("/recipes/" + id);
  await page.getByRole("button", { name: "2", exact: true }).click();
  await page.getByRole("button", { name: "Print or save PDF" }).click();
  await expect(page.locator("body")).toHaveAttribute(
    "data-print-called",
    "yes",
  );
  await page.emulateMedia({ media: "print" });
  const sheet = page.locator("[data-print-sheet]");
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText("Ingredient 12");
  await expect(sheet).toContainText("200 g");
  await expect(sheet).toContainText("Complete instruction 12");
  await expect(
    page.getByRole("button", { name: "Print or save PDF" }),
  ).toBeHidden();
  await page.emulateMedia({ media: "screen" });
  await page.getByRole("button", { name: "Engineering", exact: true }).click();
  await page.emulateMedia({ media: "print" });
  await expect(
    page.getByRole("heading", { name: "Engineering table" }),
  ).toBeVisible();
  await expect(sheet).toContainText("Complete instruction 12");
  const pdf = await page.pdf({
    path: testInfo.outputPath("engineering-sheet.pdf"),
    preferCSSPageSize: true,
  });
  expect(
    (pdf.toString("latin1").match(new RegExp("/Type\\s*/Page\\b", "g")) ?? [])
      .length,
  ).toBeGreaterThan(1);
});
