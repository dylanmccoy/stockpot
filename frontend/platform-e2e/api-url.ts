// Backend origin for direct API calls. Follows PLATFORM_TEST_API_PORT, the same
// variable the platform config and browser server use, so the suite runs on any port.
export const apiUrl =
  "http://127.0.0.1:" + (process.env.PLATFORM_TEST_API_PORT || "8019");
