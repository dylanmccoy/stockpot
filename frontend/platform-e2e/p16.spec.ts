import { expect, test } from "@playwright/test";
import { pressEnter } from "./keyboard";

test("physical stock checks protect later counts across reload", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/platform.html");
  await page.getByLabel("Username").fill("p16_" + Date.now());
  await page.getByLabel("Password").fill("password123");
  await page.getByLabel("Registration code").fill("p01-fixture");
  await pressEnter(page.getByRole("button", { name: "Register" }));
  await expect(
    page.getByRole("button", { name: "Food stock", exact: true }),
  ).toBeEnabled();
  await pressEnter(
    page.getByRole("button", { name: "Food stock", exact: true }),
  );
  await pressEnter(
    page.getByRole("button", { name: "Browse tracking settings" }),
  );
  await pressEnter(
    page.getByRole("button", { name: /Butter · quantity/ }).first(),
  );
  await page.getByLabel("Quantity", { exact: true }).fill("600");
  await page.getByLabel("Reason").fill("Physical count");
  await pressEnter(page.getByRole("button", { name: "Save stock change" }));
  await expect(page.getByText("Stock change saved.")).toBeVisible();
  await page.reload();
  await pressEnter(page.getByRole("button", { name: "Load library" }));
  await expect(
    page.getByRole("button", { name: "Food stock", exact: true }),
  ).toBeEnabled();
  await pressEnter(
    page.getByRole("button", { name: "Food stock", exact: true }),
  );
  await pressEnter(
    page.getByRole("button", { name: "Browse tracking settings" }),
  );
  await pressEnter(
    page.getByRole("button", { name: /Butter · quantity/ }).first(),
  );
  await expect(page.getByText(/Physical count/)).toBeVisible();
  await page.getByLabel("Change type").selectOption("remove");
  await page.getByLabel("Quantity", { exact: true }).fill("100");
  await page.getByLabel("Reason").fill("Used for dinner");
  await pressEnter(page.getByRole("button", { name: "Save stock change" }));
  await expect(page.getByText("Stock change saved.")).toBeVisible();
  await page.getByLabel("Quantity", { exact: true }).fill("500");
  await page.getByLabel("Reason").fill("Later physical check");
  await pressEnter(page.getByRole("button", { name: "Save stock change" }));
  await expect(page.getByText("Later physical check")).toBeVisible();
  await page.getByLabel("Reason").fill("Undo earlier deduction");
  await pressEnter(
    page
      .getByRole("listitem")
      .filter({ hasText: "Used for dinner" })
      .getByRole("button", { name: "Reverse change" }),
  );
  await expect(page.getByRole("alert")).toContainText("later check");
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const result = await request.get("/api/stock/history/food:butter", {
    headers: { Authorization: "Bearer " + token },
  });
  expect((await result.json()).changes[0].after_value).toBe("500");
});
