import { useEffect, useState } from "react";
import { useVisible } from "../pages/useOnline";

/**
 * A day is a plain date such as "2026-12-24", in the time zone of the device. It is counted on in
 * UTC, where every day has 24 hours, so a change of the clock skips or repeats none.
 */
const two = (part: number) => String(part).padStart(2, "0");
export const dayOf = (now: Date) =>
  [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join("-");
const noon = (day: string) => new Date(day + "T12:00:00Z");
export function addDays(day: string, count: number) {
  const date = noon(day);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}
/** How many days there are from one to another. */
export const daysFrom = (day: string, other: string) =>
  Math.round((noon(other).getTime() - noon(day).getTime()) / 86_400_000);

export const WEEK = 7;
/** This many days, the first one included. */
export const daysOn = (day: string, count = WEEK) =>
  Array.from({ length: count }, (_, i) => addDays(day, i));

/** The years that a plan can be in. */
const FIRST = "2000-01-01";
const LAST = "2999-12-31";
/** How far “Save for …” looks for a day without a dinner. */
export const AHEAD = 13;
/** The first day after today that is not `taken`, or null when none is left. */
export const firstFree = (today: string, taken: ReadonlySet<string>) =>
  daysOn(addDays(today, 1), AHEAD).find((day) => !taken.has(day)) ?? null;
export function isDay(text: string | null): text is string {
  if (!text || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = noon(text);
  return (
    !Number.isNaN(date.getTime()) &&
    // 30 February would become 1 or 2 March.
    date.toISOString().slice(0, 10) === text &&
    text >= FIRST &&
    text <= LAST
  );
}
/** Whether every day of a week can hold a plan. */
export const isWeek = (from: string | null): from is string =>
  isDay(from) && addDays(from, WEEK - 1) <= LAST;

const words = (options: Intl.DateTimeFormatOptions) => {
  const format = new Intl.DateTimeFormat("en-US", {
    ...options,
    timeZone: "UTC",
  });
  return (day: string) => format.format(noon(day));
};
const short = words({ weekday: "short" });
/** “Thursday”. */
export const weekday = words({ weekday: "long" });
const date = words({ month: "long", day: "numeric" });
/** “December 24”. */
export const dateText = date;

/** “Thu”, or “Wed 30” once another day has that name. */
export const nearDay = (day: string, today: string) => {
  const away = daysFrom(today, day);
  return away >= 0 && away < WEEK
    ? short(day)
    : `${short(day)} ${Number(day.slice(8))}`;
};
/** “today”, “Thursday” or “Wednesday, December 30”, for a sentence. */
export function dayName(day: string, today: string) {
  const away = daysFrom(today, day);
  if (away === 0) return "today";
  return away > 0 && away < WEEK
    ? weekday(day)
    : `${weekday(day)}, ${date(day)}`;
}
/** “on Thursday”, but “today” alone. */
export const onDay = (day: string, today: string) =>
  day === today ? "today" : "on " + dayName(day, today);

const MINUTE = 60_000;
/** The time now, to the minute. It goes on by itself, and at once when the page is seen again. */
export function useMinute() {
  const visible = useVisible();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!visible) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const time = new Date();
      setNow(time);
      timer = setTimeout(tick, MINUTE - (time.getTime() % MINUTE));
    };
    tick();
    return () => clearTimeout(timer);
  }, [visible]);
  return now;
}
