import { defineConfig } from "@playwright/test";
import "./playwright.headless";

const apiPort = process.env.PLATFORM_TEST_API_PORT || "8019";
const webPort = process.env.PLATFORM_TEST_WEB_PORT || "5179";
const apiUrl = "http://127.0.0.1:" + apiPort;
const webUrl = "http://127.0.0.1:" + webPort;

// One bundle, because the development server sends each page about a hundred separate
// modules. It keeps React's development checks. One folder per port lets two runs overlap.
const vite = "node node_modules/vite/bin/vite.js";
const bundle =
  "--config vite.platform.config.ts --mode development --outDir node_modules/.cache/platform-e2e-" +
  webPort;

export default defineConfig({
  testDir: "./platform-e2e",
  fullyParallel: true,
  // Twice the default. A journey stopped at 30 s on a busy runner had nothing wrong with it.
  // What a test waits for still has five seconds to appear.
  timeout: 60_000,
  // Playwright uses half the cores. The CI runner has four and nothing else to do.
  // More only slow each other down: they share one server.
  workers: process.env.CI ? 4 : 6,
  use: {
    baseURL: webUrl,
    browserName: "chromium",
    // Without a GPU, Chromium can lose the end of drawing a part of the page that lies below the
    // screen. A page that then scrolls waits for it forever (F02-G2). With this it never draws those
    // parts in the background. Remove it once https://issues.chromium.org/issues/590693531 is fixed
    // in the Chromium of Playwright.
    launchOptions: { args: ["--disable-best-effort-tasks"] },
    // Without a limit, a press inside `toPass` waits until the test ends for a button that has
    // just gone, and nothing is tried again.
    actionTimeout: 15_000,
    // CI uploads these. No retries, so a flaky journey still fails and gets fixed.
    // A trace shows the page before and after each step. The film between them is left out, because
    // filming every test cost much of the time of the suite. The picture is of the end.
    trace: process.env.CI
      ? { mode: "retain-on-failure", screenshots: false }
      : "off",
    screenshot: process.env.CI ? "only-on-failure" : "off",
  },
  webServer: [
    {
      command:
        process.env.PLATFORM_TEST_API_COMMAND ||
        "uv run python -m tests.platform_browser_server",
      cwd: "../backend",
      // Let the API stop its worker and remove the disposable database on test failure too.
      gracefulShutdown: { signal: "SIGINT", timeout: 20_000 },
      url: apiUrl + "/docs",
      reuseExistingServer: false,
    },
    {
      command:
        `${vite} build ${bundle} --minify esbuild --logLevel warn && ` +
        `exec ${vite} preview ${bundle} --port ${webPort}`,
      url: webUrl + "/platform.html",
      env: {
        NODE_ENV: "development",
        PLATFORM_API_TARGET: apiUrl,
        VITE_PLATFORM_POLL_MS: "50",
      },
      reuseExistingServer: false,
    },
  ],
});
