import { minutesOf } from "../cookSessionApi";

/** 7:00, or 1:07:00 from an hour on. */
export function clockTime(seconds: number) {
  const two = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours
    ? `${hours}:${two(minutes)}:${two(seconds % 60)}`
    : `${minutes}:${two(seconds % 60)}`;
}

/** 1 hour 2 minutes, leaving out what is zero. */
export function inWords(seconds: number) {
  const count = (value: number, unit: string) =>
    value ? [`${value} ${unit}${value === 1 ? "" : "s"}`] : [];
  const found = [
    ...count(Math.floor(seconds / 3600), "hour"),
    ...count(Math.floor((seconds % 3600) / 60), "minute"),
    ...count(seconds % 60, "second"),
  ];
  return found.join(" ") || "0 seconds";
}

/** Exact minutes, such as 5 or 5/2, as 5 minutes or 2 minutes 30 seconds. */
export function duration(minutes: string) {
  const seconds = Math.round(minutesOf(minutes) * 60);
  return seconds ? inWords(seconds) : "0 minutes";
}

/** How long ago a timer ended, as short as a cook reads it: “just now”, “40 s ago”, “2 min ago”. */
export function agoInWords(seconds: number) {
  if (seconds < 1) return "just now";
  if (seconds < 60) return `${seconds} s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min ago`;
}

/**
 * When dinner is, or null when nobody can tell. 0 minutes means that nothing with a time is left,
 * and there may still be steps to do.
 */
export function dinnerIn(minutes: number | null) {
  if (minutes === null) return null;
  if (!minutes) return "Dinner is about ready";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return (
    "Dinner in about " +
    [hours && `${hours} h`, rest && `${rest} min`].filter(Boolean).join(" ")
  );
}
