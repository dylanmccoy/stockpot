import { expect, test } from "@playwright/test";
import { pressEnter } from "./keyboard";
import { openLibrary, place } from "./fixtures";
import {
  fillExact,
  historyLine,
  openFood,
  openPart,
  saveChange,
} from "./pantry";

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
  await expect(place(page, "Stock")).toBeEnabled();
  await openFood(page, "Butter", pressEnter);
  await fillExact(page, "Counted", "600", "Physical count", pressEnter);
  await pressEnter(saveChange(page));
  await expect(
    page.getByText("Butter was set to 600 g.", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await openLibrary(page, pressEnter);
  await expect(place(page, "Stock")).toBeEnabled();
  await openFood(page, "Butter", pressEnter);
  await openPart(page, "History", pressEnter);
  await expect(historyLine(page, "Physical count")).toBeVisible();
  await fillExact(page, "Removed", "100", "Used for dinner", pressEnter);
  await pressEnter(saveChange(page));
  await expect(
    page.getByText("Butter was set to 500 g.", { exact: true }),
  ).toBeVisible();
  await fillExact(page, "Counted", "500", "Later physical check", pressEnter);
  await pressEnter(saveChange(page));
  await expect(historyLine(page, "Later physical check")).toBeVisible();
  await pressEnter(
    historyLine(page, "Used for dinner").getByRole("button", { name: /^Undo/ }),
  );
  await expect(
    page.getByText(
      /^Butter was not undone, because its stock was changed, counted/,
    ),
  ).toBeVisible();
  const token = await page.evaluate(() =>
    sessionStorage.getItem("platform-token"),
  );
  const result = await request.get("/api/stock/history/food:butter", {
    headers: { Authorization: "Bearer " + token },
  });
  expect((await result.json()).changes[0].after_value).toBe("500");
});
