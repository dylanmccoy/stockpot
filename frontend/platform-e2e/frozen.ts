import type { Page } from "@playwright/test";

const after = (ms: number) =>
  new Promise<null>((done) => setTimeout(done, ms, null));

/**
 * Says where a page that no longer answers is stuck, or null if it does answer (F02-G2).
 *
 * Call it while the page still works. A debugger that comes later gets no answer either.
 */
export async function watchFrozen(page: Page) {
  const debug = await page.context().newCDPSession(page);
  await debug.send("Debugger.enable");
  return async () => {
    // A page that has closed or moved on is not frozen.
    const answered = page.evaluate(() => true).catch(() => true);
    if (await Promise.race([answered, after(2000)])) return null;
    const paused = new Promise<string>((done) =>
      debug.once("Debugger.paused", ({ callFrames }) =>
        done(
          callFrames
            .map(
              ({ functionName, url, location }) =>
                `${functionName || "(no name)"} ${url}:${location.lineNumber + 1}:${(location.columnNumber ?? 0) + 1}`,
            )
            .join("\n"),
        ),
      ),
    );
    debug.send("Debugger.pause").catch(() => null);
    const stack = await Promise.race([paused, after(3000)]);
    debug.send("Debugger.resume").catch(() => null);
    return stack
      ? "The page is busy in this script:\n" + stack
      : "The page does not answer and runs no script, so the browser itself has stalled.";
  };
}
