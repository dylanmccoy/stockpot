import "@testing-library/jest-dom/vitest";
import { afterAll, afterEach, beforeAll } from "vitest";
import { cleanup } from "@testing-library/react";
import { server } from "./test/server";
import { resetFormatPreferences } from "./test/handlers";

// Start the MSW server once for the whole suite. `onUnhandledRequest: "error"`
// makes any un-mocked request a hard failure, so no test can hit the network.
let nativeFetch: typeof globalThis.fetch | undefined;

beforeAll(() => {
  server.listen({ onUnhandledRequest: "error" });
  nativeFetch = globalThis.fetch;
  // jsdom's AbortSignal is not an instance of Node's AbortSignal, so Node's
  // fetch rejects it with TypeError before MSW can handle the request.
  globalThis.fetch = (input, init) => {
    const signal = init?.signal;
    if (!signal) return nativeFetch!(input, init);
    if (signal.aborted) {
      return Promise.reject(
        new DOMException("The operation was aborted.", "AbortError"),
      );
    }
    const rest = { ...init };
    delete rest.signal;
    return new Promise((resolve, reject) => {
      const onAbort = () =>
        reject(new DOMException("The operation was aborted.", "AbortError"));
      signal.addEventListener("abort", onAbort, { once: true });
      nativeFetch!(input, rest).then(
        (res) => {
          signal.removeEventListener("abort", onAbort);
          resolve(res);
        },
        (err) => {
          signal.removeEventListener("abort", onAbort);
          reject(err);
        },
      );
    });
  };
});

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

afterAll(() => {
  if (nativeFetch) globalThis.fetch = nativeFetch;
  server.close();
});
