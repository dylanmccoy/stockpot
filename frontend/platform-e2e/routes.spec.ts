import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";

const NOTHING = "**/nothing";
const TENTH = /health\?n=9$/;
/** Each way in which the last route of a page goes while requests are on their way. */
const WAYS: Array<
  [string, { url: string | RegExp; times?: number }, (page: Page) => unknown]
> = [
  ["unroute", { url: NOTHING }, (page) => page.unroute(NOTHING)],
  ["unrouteAll", { url: NOTHING }, (page) => page.unrouteAll()],
  ["its last use", { url: TENTH, times: 1 }, () => undefined],
];
for (const [way, { url, times }, remove] of WAYS)
  test(way + " of the last route loses no request", async ({ page }) => {
    await page.goto("/platform.html");
    let lost: string[] = [];
    for (let round = 0; round < 12; round++) {
      await page.route(url, (route) => route.fallback(), { times });
      const [, answers] = await Promise.all([
        page.waitForRequest(TENTH).then(() => remove(page)),
        page.evaluate(async () => {
          const asked: Array<Promise<string>> = [];
          for (let i = 0; i < 40; i++) {
            const signal = AbortSignal.timeout(10_000);
            asked.push(
              fetch("/api/health?n=" + i, { signal }).then(
                () => "answered",
                (e: Error) => e.name,
              ),
            );
            // A few at a time, so that some are on their way whenever the route goes.
            if (i % 5 === 4) await new Promise((next) => setTimeout(next));
          }
          return Promise.all(asked);
        }),
      ]);
      lost = answers.filter((answer) => answer !== "answered");
      // Each round with a loss waits 10 seconds, and one is enough.
      if (lost.length) break;
    }
    expect(lost).toEqual([]);
  });
