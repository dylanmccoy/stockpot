import "@testing-library/jest-dom/vitest";
import { afterAll, afterEach, beforeAll } from "vitest";
import { transferableAbortController } from "node:util";
import { cleanup } from "@testing-library/react";
import { server } from "./test/server";
import { resetFormatPreferences } from "./test/handlers";

// Node fetch requires its own AbortSignal when running under jsdom.
const nodeController = transferableAbortController();
globalThis.AbortController =
  nodeController.constructor as typeof AbortController;
globalThis.AbortSignal = nodeController.signal
  .constructor as typeof AbortSignal;

// Start the MSW server once for the whole suite. `onUnhandledRequest: "error"`
// makes any un-mocked request a hard failure, so no test can hit the network.
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));

afterEach(() => {
  server.resetHandlers();
  resetFormatPreferences();
  cleanup();
  try {
    localStorage.clear();
  } catch {
    /* storage unavailable in this environment */
  }
});

afterAll(() => server.close());
