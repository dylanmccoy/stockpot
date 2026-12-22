import { defineConfig } from "@playwright/test";
import "./playwright.headless";

const apiPort = process.env.PLATFORM_TEST_API_PORT || "8019";
const webPort = process.env.PLATFORM_TEST_WEB_PORT || "5179";
const apiUrl = "http://127.0.0.1:" + apiPort;
const webUrl = "http://127.0.0.1:" + webPort;

export default defineConfig({
  testDir: "./platform-e2e",
  use: {
    baseURL: webUrl,
    browserName: "chromium",
    // CI uploads these. No retries, so a flaky journey still fails and gets fixed.
    trace: process.env.CI ? "retain-on-failure" : "off",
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
        "node node_modules/vite/bin/vite.js --config vite.platform.config.ts --port " +
        webPort,
      url: webUrl + "/platform.html",
      env: { PLATFORM_API_TARGET: apiUrl },
      reuseExistingServer: false,
    },
  ],
});
