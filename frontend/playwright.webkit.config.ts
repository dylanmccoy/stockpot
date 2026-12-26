import { webkit, type Browser } from "@playwright/test";
import base from "./playwright.platform.config";

// The platform suite in WebKit, the engine of Safari. CI does not run it. See docs/platform/testing.md.

/** Takes away what this build of WebKit has and an iPhone may lack. */
function asOnAnIPhone() {
  delete (window as { CloseWatcher?: unknown }).CloseWatcher;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync("* { overflow-anchor: none !important }");
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}
const engine = webkit as typeof webkit & { patched?: true };
if (!engine.patched) {
  engine.patched = true;
  const launch = engine.launch.bind(engine);
  const prepared = (browser: Browser) => {
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (options) => {
      const context = await newContext(options);
      await context.addInitScript(asOnAnIPhone);
      return context;
    };
    return browser;
  };
  engine.launch = async (options) => prepared(await launch(options));
}

/** What Playwright cannot do in WebKit, and no fault of the app. */
const NOT_HERE = [
  // Pinches with two fingers, through the debugger of Chromium.
  /u05b\.spec\.ts on a phone everything by touch at 390 px/,
  // Reads the clipboard, which needs a permission that WebKit does not know.
  /e03a2\.spec\.ts .*by (touch|keyboard): copy a prompt and paste an answer/,
];

export default {
  ...base,
  grepInvert: NOT_HERE,
  // With four, its processes died and took the machine along.
  workers: 1,
  outputDir: "test-results/webkit",
  use: {
    ...base.use,
    browserName: "webkit" as const,
    trace: "off" as const,
    // A build of your own, if Playwright's is not installed.
    launchOptions: { executablePath: process.env.PLATFORM_TEST_WEBKIT },
  },
};
