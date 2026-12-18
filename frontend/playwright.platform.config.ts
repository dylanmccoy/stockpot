import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./platform-e2e",
  use: { baseURL: "http://127.0.0.1:5179", browserName: "chromium" },
  webServer: [
    {
      command:
        process.env.PLATFORM_TEST_API_COMMAND ||
        "uv run python -m tests.platform_browser_server",
      cwd: "../backend",
      url: "http://127.0.0.1:8019/docs",
      reuseExistingServer: false,
    },
    {
      command:
        "node node_modules/vite/bin/vite.js --config vite.platform.config.ts",
      url: "http://127.0.0.1:5179/platform.html",
      reuseExistingServer: false,
    },
  ],
});
