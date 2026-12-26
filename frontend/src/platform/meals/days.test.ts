import { afterEach, expect, test, vi } from "vitest";
import {
  addDays,
  dayName,
  dayOf,
  daysFrom,
  daysOn,
  firstFree,
  isDay,
  isWeek,
  nearDay,
  onDay,
} from "./days";

const TODAY = "2026-12-23";
afterEach(() => vi.unstubAllEnvs());

test("the clock changes", () => {
  vi.stubEnv("TZ", "America/New_York");
  const week = daysOn("2026-10-30");
  expect(week).toEqual([
    ...["2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02"],
    ...["2026-11-03", "2026-11-04", "2026-11-05"],
  ]);
  expect(firstFree("2026-10-30", new Set(daysOn("2026-10-30", 13)))).toBe(
    "2026-11-12",
  );
  expect(daysFrom("2026-10-30", "2026-11-12")).toBe(13);
  expect(addDays("2026-03-08", 1)).toBe("2026-03-09");
});

test("the day of the device", () => {
  vi.stubEnv("TZ", "America/New_York");
  expect(dayOf(new Date("2026-12-24T03:00:00Z"))).toBe(TODAY);
});

test("the next day without a dinner", () => {
  expect(firstFree(TODAY, new Set())).toBe("2026-12-24");
  expect(firstFree(TODAY, new Set(["2026-12-24"]))).toBe("2026-12-25");
  expect(firstFree(TODAY, new Set(daysOn(TODAY, 14)))).toBeNull();
});

test("the names of days", () => {
  expect(nearDay("2026-12-24", TODAY)).toBe("Thu");
  expect(nearDay("2026-12-30", TODAY)).toBe("Wed 30");
  expect(dayName("2026-12-29", TODAY)).toBe("Tuesday");
  expect(dayName("2026-12-30", TODAY)).toBe("Wednesday, December 30");
  expect(onDay(TODAY, TODAY)).toBe("today");
});

test("days that do not exist", () => {
  for (const day of ["2026-02-30", "20261224", "x", "", "1999-12-31", null])
    expect(isDay(day)).toBe(false);
  expect(isDay("2028-02-29")).toBe(true);
  // Its last days would be in the year 3000.
  expect(isWeek("2999-12-28")).toBe(false);
});
