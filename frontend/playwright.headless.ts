/**
 * Side-effect import for every Playwright config: hide the desktop display from
 * headless Chromium.
 *
 * Chromium's GPU process loads Vulkan, whose Mesa device-select layer connects
 * to `DISPLAY` / `WAYLAND_DISPLAY` even when headless. A WSLg compositor that
 * accepts the connection but never replies blocks that process, so pages draw
 * no frames and every click times out on "waiting for element to be visible,
 * enabled and stable". Headless runs need no display, so drop the variables.
 *
 * Workers load the config too but inherit the main process's environment and
 * not its arguments, so only the main process decides.
 */
const isWorker = process.env.TEST_WORKER_INDEX !== undefined;
const needsDisplay =
  !!process.env.PWDEBUG ||
  process.argv.some((arg) => /^--(headed|debug|ui)\b/.test(arg));

if (!isWorker && !needsDisplay) {
  delete process.env.DISPLAY;
  delete process.env.WAYLAND_DISPLAY;
}

export {};
