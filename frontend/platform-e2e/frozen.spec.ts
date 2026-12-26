// Not the test of ./fixtures, which has a debugger of its own in CI.
import { expect, test } from "@playwright/test";
import { watchFrozen } from "./frozen";

test("a frozen page says where it is stuck, also after it has moved on", async ({
  page,
}) => {
  const whereFrozen = await watchFrozen(page);
  await page.goto("/platform.html");
  await page.getByLabel("Username").waitFor();
  expect(await whereFrozen()).toBeNull();
  await page.evaluate(() => {
    function neverEnds() {
      const end = Date.now() + 20_000;
      while (Date.now() < end);
    }
    setTimeout(neverEnds, 300); // After the trace has its picture of this step.
  });
  await expect.poll(whereFrozen, { timeout: 15_000 }).toContain("neverEnds");
});
