import { expect } from "@playwright/test";
import { test } from "./fixtures";

test("no request is lost when the last route of a page goes", async ({
  page,
}) => {
  await page.goto("/platform.html");
  const lost: number[] = [];
  for (let round = 0; round < 12; round++) {
    await page.route("**/nothing", (route) => route.fallback());
    const asked = page.evaluate(async () => {
      const answers: Array<Promise<number>> = [];
      for (let i = 0; i < 40; i++) {
        const signal = AbortSignal.timeout(10_000);
        answers.push(
          fetch("/api/health?n=" + i, { signal }).then(
            () => 0,
            () => 1,
          ),
        );
        // A few at a time, so that some are on their way whenever the route goes.
        if (i % 5 === 4) await new Promise((next) => setTimeout(next));
      }
      return (await Promise.all(answers)).reduce((all, one) => all + one);
    });
    await page.waitForRequest(/health\?n=9$/);
    await page.unroute("**/nothing");
    lost.push(await asked);
  }
  expect(lost).toEqual(lost.map(() => 0));
});
