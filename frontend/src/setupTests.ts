import "@testing-library/jest-dom/vitest";
import { afterEach } from "vitest";
import { transferableAbortController } from "node:util";
import { cleanup, configure, getConfig } from "@testing-library/react";

// Node fetch requires its own AbortSignal when running under jsdom.
const nodeController = transferableAbortController();
globalThis.AbortController =
  nodeController.constructor as typeof AbortController;
globalThis.AbortSignal = nodeController.signal
  .constructor as typeof AbortSignal;

// jsdom never comes back from `matches(":modal")`, which every menu asks about its parents.
// A file that runs in Node has no `Element`.
if (typeof Element !== "undefined") {
  const { matches } = Element.prototype;
  Element.prototype.matches = function (selectors: string) {
    return selectors !== ":modal" && matches.call(this, selectors);
  };
}

// React 19 leaves the event loop between a render, its effects and the render that
// they ask for. Testing Library waits one turn after a found element or a user action,
// so on a busy machine a test could see the page before its effects.
const nextTurn = setImmediate; // Kept from fake timers.
const { asyncWrapper } = getConfig();
configure({
  asyncWrapper: (work) =>
    asyncWrapper(async () => {
      const result = await work();
      for (let i = 0; i < 20; i++) await new Promise((r) => nextTurn(r));
      return result;
    }),
});

// The app asks with `fetch` only, and no test may reach the network. One that needs an answer replaces this.
globalThis.fetch = (input) =>
  Promise.reject(
    new TypeError(
      `This test gives no answer for ${input instanceof Request ? input.url : input}`,
    ),
  );

afterEach(() => {
  cleanup();
  try {
    localStorage.clear();
  } catch {
    /* storage unavailable in this environment */
  }
});
