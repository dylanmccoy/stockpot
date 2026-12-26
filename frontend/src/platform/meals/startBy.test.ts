import { afterEach, expect, test, vi } from "vitest";
import { startBy } from "./startBy";

const at = (time: string) => new Date("2026-12-23T" + time);
afterEach(() => vi.unstubAllEnvs());

test("when to start", () => {
  const line = { start: "5:45", dinner: "6:30" };
  expect(startBy(45, "18:30", at("12:00:00"))).toEqual(line);
  expect(startBy(null, "18:30", at("12:00:00"))).toBeNull();
  expect(startBy(45, null, at("12:00:00"))).toBeNull();
  // The day before.
  expect(startBy(1200, "18:30", at("00:00:00"))).toBeNull();
});

test("gone after that minute", () => {
  expect(startBy(45, "18:30", at("17:45:59"))).not.toBeNull();
  expect(startBy(45, "18:30", at("17:46:00"))).toBeNull();
});

test("the clock changes in between", () => {
  vi.stubEnv("TZ", "America/New_York");
  expect(startBy(1000, "18:30", new Date("2026-03-08T00:10:00"))).toEqual({
    ...{ start: "12:50", dinner: "6:30" },
  });
});

test("a device with 24 hours", () => {
  const Format = Intl.DateTimeFormat;
  vi.spyOn(Intl, "DateTimeFormat").mockImplementation(
    ((_: unknown, options: Intl.DateTimeFormatOptions) =>
      new Format("de-DE", options)) as typeof Format,
  );
  expect(startBy(45, "18:30", at("12:00:00"))).toEqual({
    ...{ start: "17:45", dinner: "18:30" },
  });
  vi.restoreAllMocks();
});
