import { expect } from "@playwright/test";
import { inWebKit, test } from "./fixtures";

for (const how of ["reload", "goto"] as const)
  test(`a ${how} that the app cancels by going back is done again`, async ({
    page,
  }) => {
    await page.goto("/platform.html");
    await page.getByLabel("Username").fill("typed before");
    let asked = 0;
    await page.route("**/platform.html*", async (route) => {
      asked++;
      await new Promise((done) => setTimeout(done, 500)); // The step back comes while the page is on its way.
      await route.continue().catch(() => null); // The cancelled one is gone.
    });
    await page.evaluate(() => {
      history.pushState(null, "", "#one");
      history.pushState(null, "", "#two");
      setTimeout(() => history.back(), 150);
    });
    if (how === "reload") await page.reload();
    else await page.goto("/platform.html?again");
    // WebKit does not cancel it, so there the first one arrives.
    expect(asked).toBe(inWebKit(page) ? 1 : 2);
    await expect(page.getByLabel("Username")).toHaveValue("");
  });
