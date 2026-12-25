import { dayOf } from "./days";

const MINUTE = 60_000;
/** As the device writes a time, without AM or PM: dinner is in the evening. */
const clock = (time: Date) =>
  new Intl.DateTimeFormat(undefined, { timeStyle: "short" })
    .formatToParts(time)
    .filter(({ type }) => type !== "dayPeriod")
    .map(({ value }) => value)
    .join("")
    .trim();

/**
 * When to begin a dish of so many minutes for dinner today, or null when it says nothing: without a
 * time, once that minute has passed, and for one that had to begin yesterday.
 */
export function startBy(
  minutes: number | null,
  dinnerAt: string | null,
  now: Date,
) {
  if (minutes === null || !dinnerAt) return null;
  const [hour, minute] = dinnerAt.split(":").map(Number);
  const dinner = new Date(now);
  dinner.setHours(hour, minute, 0, 0);
  const start = new Date(dinner.getTime() - minutes * MINUTE);
  const passed = start.getTime() < now.getTime() - (now.getTime() % MINUTE);
  if (passed || dayOf(start) !== dayOf(now)) return null;
  return { start: clock(start), dinner: clock(dinner) };
}
