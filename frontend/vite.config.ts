import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { configDefaults } from "vitest/config";
import react from "@vitejs/plugin-react";

// Each test file still gets its own modules and window, but a worker loads jsdom only once.
// Node 20 crashes in this pool, so it keeps the default one.
const fastPool = Number(process.versions.node.split(".")[0]) >= 24;

const here = fileURLToPath(new URL(".", import.meta.url));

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
    ...(fastPool
      ? { pool: "vmThreads", environment: "./src/test/vmEnvironment.ts" }
      : { environment: "jsdom" }),
    // Only a process of its own can have another time zone than the machine.
    poolMatchGlobs: [
      [here + "src/platform/meals/{days,startBy}.test.ts", "forks"],
    ],
    // More than 8 only wait for the longest file, and more than the CPUs time tests out.
    maxWorkers: Math.min(8, Math.max(1, availableParallelism() - 1)),
    minWorkers: 1,
    // A worker keeps memory from each file it ran. Above this a new one takes over, which costs no time
    // and a third less memory. By default a worker could take an equal share of the whole machine.
    poolOptions: { vmThreads: { memoryLimit: "450MB" } },
    globals: true,
    // The default of 5 s fails long forms on a busy runner. `findBy` and `waitFor` keep their second.
    testTimeout: 15_000,
    setupFiles: ["./src/setupTests.ts"],
    // Styles are left out, except for the test that reads them as text.
    css: { include: /\.css\?raw$/ },
    // A developer's own .env must not change results. Tests that need the flag stub it.
    env: { VITE_ENABLE_REGISTER: "" },
    // Playwright owns `e2e/` — keep its specs out of the Vitest run.
    exclude: [...configDefaults.exclude, "e2e/**", "platform-e2e/**"],
  },
});
