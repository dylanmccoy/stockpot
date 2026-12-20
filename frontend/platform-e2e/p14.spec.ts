import { expect, test } from "@playwright/test";
import { apiUrl } from "./api-url";

test("scoped evidence, package conversion and usable yield survive reload", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p14_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).press("Enter");
  await expect(page.getByRole("button", { name: "New recipe" })).toBeVisible();
  const token = await page.evaluate(() => sessionStorage.getItem("platform-token"));
  const headers = { Authorization: "Bearer " + token };
  const base = apiUrl + "/api";
  const created = await request.post(base + "/recipes", { headers, data: {
    operation_id: "p14-create", document: { title: "Drained chickpeas", convention: "metric",
      ingredients: [{ text: "1 400 g can chickpeas, drained", interpretation: { requirements: [{ choices: [{
        food: "Chickpeas", amount: { value: "1", unit: "can" }, package: { value: "400", unit: "g" },
        yield: { amount: { value: "240", unit: "g" }, state: "drained" }
      }] }] } }], steps: [] }
  } });
  expect(created.status()).toBe(201);
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).press("Enter");
  await page.getByRole("button", { name: "Drained chickpeas" }).press("Enter");
  await page.getByLabel("Measurement basis").selectOption("usable");
  await page.getByRole("button", { name: "Update measurements" }).press("Enter");
  await expect(page.getByText("240 g", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Food measurement evidence" }).press("Enter");
  const form = page.getByRole("group", { name: "New evidence" });
  await form.getByLabel("Food", { exact: true }).fill("Flour");
  await form.getByLabel("State", { exact: true }).fill("sifted");
  await form.getByLabel("Context", { exact: true }).fill("level");
  await form.getByLabel("Source", { exact: true }).fill("kitchen scale");
  await form.getByRole("group", { name: "From amount" }).getByLabel("value", { exact: true }).fill("1");
  await form.getByRole("group", { name: "From amount" }).getByLabel("Unit", { exact: true }).fill("cup");
  await form.getByRole("group", { name: "To amount" }).getByLabel("value", { exact: true }).fill("120");
  await form.getByRole("group", { name: "To amount" }).getByLabel("Unit", { exact: true }).fill("g");
  await form.getByRole("button", { name: "Save evidence" }).press("Enter");
  await expect(page.getByText("Evidence saved.")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).press("Enter");
  await page.getByRole("button", { name: "Drained chickpeas" }).press("Enter");
  await page.getByRole("button", { name: "Food measurement evidence" }).press("Enter");
  await expect(page.getByRole("button", { name: "Correct evidence" })).toBeVisible();
});


test("edit an equivalent, save and reopen the converted amount", async ({ page, request }) => {
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p14edit_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).press("Enter");
  await expect(page.getByRole("button", { name: "New recipe" })).toBeVisible();
  const token = await page.evaluate(() => sessionStorage.getItem("platform-token"));
  const created = await request.post(apiUrl + "/api/recipes", {
    headers: { Authorization: "Bearer " + token }, data: { operation_id: "p14-edit-create",
      document: { title: "Flour test", convention: "metric", ingredients: [{ text: "1 cup flour",
        interpretation: { requirements: [{ choices: [{ food: "Flour", amount: { value: "1", unit: "cup" },
          equivalents: [{ value: 120, unit: "g" }] }] }] } }], steps: [] } },
  });
  expect(created.status()).toBe(201);
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).press("Enter");
  await page.getByRole("button", { name: "Flour test" }).press("Enter");
  await page.getByRole("button", { name: "Edit recipe" }).press("Enter");
  await page.getByRole("button", { name: "Review interpretation" }).press("Enter");
  await page.getByRole("group", { name: "Amount", exact: true }).getByLabel("value", { exact: true }).fill("2");
  await expect(page.getByText(/Food or amount changed/)).toBeVisible();
  await page.getByRole("button", { name: "Add equivalent" }).press("Enter");
  await page.getByRole("group", { name: "Equivalent 1" }).getByLabel("value", { exact: true }).fill("240");
  await page.getByRole("button", { name: "Apply interpretation" }).press("Enter");
  await page.getByRole("button", { name: "Save recipe" }).press("Enter");
  await expect(page.getByText("Revision 2")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).press("Enter");
  await page.getByRole("button", { name: "Flour test" }).press("Enter");
  await page.getByRole("button", { name: "Update measurements" }).press("Enter");
  await page.getByLabel(/Unit for Flour/).selectOption("g");
  await expect(page.getByText("240 g", { exact: true })).toBeVisible();
});
