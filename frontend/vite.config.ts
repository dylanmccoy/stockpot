import { defineConfig } from "vite";
import { configDefaults } from "vitest/config";
import react from "@vitejs/plugin-react";

// Dev server proxies /api to the FastAPI backend so the frontend can use
// same-origin fetches. `VITE_API_PROXY_TARGET` overrides the target so the
// `integration` Playwright config can point a throwaway dev server at its own
// isolated backend instead of the default :8000.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": process.env.VITE_API_PROXY_TARGET || "http://localhost:8000",
    },
  },
  test: {
    // Each file still gets its own modules and window, but a worker loads jsdom only once.
    pool: "vmThreads",
    // More only wait for the longest file.
    maxWorkers: 8,
    minWorkers: 1,
    environment: "./src/test/vmEnvironment.ts",
    globals: true,
    setupFiles: ["./src/setupTests.ts"],
    css: false,
    // A developer's own .env must not change results. Tests that need the flag stub it.
    env: { VITE_ENABLE_REGISTER: "" },
    // Playwright owns `e2e/` — keep its specs out of the Vitest run.
    exclude: [...configDefaults.exclude, "e2e/**", "platform-e2e/**"],
  },
});
