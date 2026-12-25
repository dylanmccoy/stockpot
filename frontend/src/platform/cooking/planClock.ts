import type { Schedule } from "../cookSessionApi";

const HOUR = 3_600_000;

/** “New York” for America/New_York. */
export const placeOf = (zone: string) =>
  zone.slice(zone.lastIndexOf("/") + 1).replace(/_/g, " ");

/** The zone the schedule was saved with, or UTC in a browser that does not know it. */
function zoneOf(name: string) {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: name });
    return name;
  } catch {
    return "UTC";
  }
}

/**
 * Writes the instants of one schedule as clock times in its own zone, whatever this device's is.
 * A time on another day than the target, or than the start without one, has its date too. When the
 * clocks change around the schedule, each time says which of the two it is.
 */
export function clockOf(schedule: Schedule) {
  const timeZone = zoneOf(schedule.time_zone);
  const format = (at: Date, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(undefined, { timeZone, ...options }).format(at);
  const offset = (at: number, zone: string | undefined = timeZone) =>
    new Intl.DateTimeFormat("en", {
      timeZone: zone,
      timeZoneName: "longOffset",
    })
      .formatToParts(at)
      .find((part) => part.type === "timeZoneName")?.value;
  const base = new Date(schedule.ready_by_at ?? schedule.from_at);
  const instants = [
    base.toISOString(),
    schedule.start_at,
    schedule.finish_at,
    schedule.latest_start_at,
    schedule.earliest_finish_at,
    ...schedule.tasks.flatMap((task) => [task.start_at, task.finish_at]),
  ].flatMap((at) => (at ? [Date.parse(at)] : []));
  // An hour to each side, because a time that repeats is unclear even on its own.
  const [first, last] = [
    Math.min(...instants) - HOUR,
    Math.max(...instants) + HOUR,
  ];
  const changes = offset(first) !== offset(last);
  const full = { dateStyle: "full" } as const;
  const day = format(base, full);
  const time = (raw: string) => {
    const at = new Date(Math.round(Date.parse(raw) / 1000) * 1000);
    return format(at, {
      hour: "numeric",
      minute: "2-digit",
      ...(at.getUTCSeconds() && { second: "2-digit" }),
      ...(changes && { timeZoneName: "short" }),
      ...(format(at, full) !== day && {
        weekday: "short",
        month: "short",
        day: "numeric",
        ...(format(at, { year: "numeric" }) !==
          format(base, { year: "numeric" }) && { year: "numeric" }),
      }),
    });
  };
  /** Without the seconds, for a moment that nobody has to meet. */
  const minute = (raw: string) =>
    time(raw.replace(/:\d\d(\.\d+)?(?=[Z+-])/, ":00"));
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
  /** The place whose time this is, if the clocks of this device show another one. */
  const place =
    timeZone !== schedule.time_zone
      ? `UTC, because this browser does not know the time in ${placeOf(schedule.time_zone)}`
      : instants.some((at) => offset(at) !== offset(at, own))
        ? placeOf(timeZone)
        : null;
  return { time, minute, day, place };
}
export type PlanClock = ReturnType<typeof clockOf>;
