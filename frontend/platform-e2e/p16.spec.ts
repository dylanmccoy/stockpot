import { expect, test } from "@playwright/test";

test("physical stock checks protect later counts across reload", async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p16_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await page.getByRole("button", { name: "Register" }).press("Enter");
  await expect(page.getByRole("button", { name: "Food stock", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Food stock", exact: true }).press("Enter");
  await page.getByRole("button", { name: "Browse tracking settings" }).press("Enter");
  await page.getByRole("button", { name: /Butter · quantity/ }).first().press("Enter");
  await page.getByLabel("Quantity", { exact: true }).fill("600");
  await page.getByLabel("Reason").fill("Physical count");
  await page.getByRole("button", { name: "Save stock change" }).press("Enter");
  await expect(page.getByText("Stock change saved.")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Load library" }).press("Enter");
  await expect(page.getByRole("button", { name: "Food stock", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Food stock", exact: true }).press("Enter");
  await page.getByRole("button", { name: "Browse tracking settings" }).press("Enter");
  await page.getByRole("button", { name: /Butter · quantity/ }).first().press("Enter");
  await expect(page.getByText(/Physical count/)).toBeVisible();
  await page.getByLabel("Change type").selectOption("remove");
  await page.getByLabel("Quantity", { exact: true }).fill("100");
  await page.getByLabel("Reason").fill("Used for dinner");
  await page.getByRole("button", { name: "Save stock change" }).press("Enter");
  await expect(page.getByText("Stock change saved.")).toBeVisible();
  await page.getByLabel("Quantity", { exact: true }).fill("500");
  await page.getByLabel("Reason").fill("Later physical check");
  await page.getByRole("button", { name: "Save stock change" }).press("Enter");
  await expect(page.getByText("Later physical check")).toBeVisible();
  await page.getByLabel("Reason").fill("Undo earlier deduction");
  await page.getByRole("listitem").filter({ hasText: "Used for dinner" })
    .getByRole("button", { name: "Reverse change" }).press("Enter");
  await expect(page.getByRole("alert")).toContainText("later check");
  const token = await page.evaluate(() => sessionStorage.getItem("platform-token"));
  const result = await request.get("/api/stock/history/food:butter", {
    headers: { Authorization: "Bearer " + token },
  });
  expect((await result.json())[0].after_value).toBe("500");
});
