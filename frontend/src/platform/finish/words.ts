import type { Reply } from "../api";
import { DISH_TYPES } from "../dish/words";
import { sentence } from "../recipes/words";
import { whyRefused } from "../usePanelRequest";

export type CookRecord = Reply<"MealCookRecord">;
export type Face = Reply<"SavedDishAnswer">["rating"] & number;
export const FACES: Record<Face, string> = {
  5: "Clean plates",
  3: "It was fine",
  1: "Not again",
};

/** “Basil”, “Basil and garlic” or “Basil, garlic and cumin”. */
export const listOf = (names: string[]) =>
  names.length < 2
    ? names.join("")
    : names.slice(0, -1).join(", ") + " and " + names[names.length - 1];

// Words that name what holds the food, which nobody asks about.
const HOLDERS = ["plate", "jar", "bowl"];
const KNOWN = DISH_TYPES.filter((type) => !HOLDERS.includes(type));
const MANY = KNOWN.filter((type) => /[^s]s$/.test(type));
const pluralOf = (word: string) =>
  /(ch|sh|s|x)$/.test(word)
    ? word + "es"
    : /[^aeiou]y$/.test(word)
      ? word.slice(0, -1) + "ies"
      : word + "s";
const PLURALS = new Set([...MANY, ...KNOWN.map(pluralOf)]);

/** The known dish that a title ends in, such as “curry”, or "". */
export function dishIn(title: string) {
  const words = title.trim().toLowerCase().split(/\s+/);
  for (const count of [2, 1]) {
    if (words.length < count) continue;
    const said = words.slice(-count).join(" ");
    const type = said.replace(/[ -]/g, "_");
    if (KNOWN.includes(type) || PLURALS.has(type)) return said;
  }
  return "";
}

/** The question on top of the page. `others` are the titles of what else is on the stove. */
export function questionOf(titles: string[], others: string[]) {
  if (titles.length > 1) return "How was the meal?";
  const [title] = titles;
  const dish = dishIn(title);
  if (!dish || others.some((other) => dishIn(other) === dish))
    return `How was ${title}?`;
  const many = PLURALS.has(dish.replace(/[ -]/g, "_"));
  return `How ${many ? "were" : "was"} the ${dish}?`;
}

const LIMITED = "Current stock limited deduction";
const WHY: Record<string, string> = {
  "Current stock is estimated; approval required":
    "It is an estimate that nobody accepted",
  "Recorded without deduction": "Not taken from stock",
};
/**
 * The server's reason for an amount. Records keep the words from when they were made. With `none`
 * the line takes nothing, and a food that nobody counted has a 0 too, so no words say that it is gone.
 */
export const whyWords = (reason: string, none: boolean) =>
  reason === LIMITED
    ? none
      ? "Nothing counted in stock for this"
      : "That is all there was"
    : (WHY[reason] ?? reason);
/** The same where stock is all that limits a line. */
export const shortWords = (none: boolean) => whyWords(LIMITED, none);

/** Why a request failed. Without a reply the browser has only words of its own. */
export const failedWords = (e: unknown) =>
  sentence(whyRefused(e)?.message ?? "The server gave no answer");

/** Why leftovers were not planned, for a cook of the past. Done says it as the server does. */
export const NOT_PLANNED: Record<
  NonNullable<Reply<"PlannedLeftovers">["problem"]>,
  string
> = {
  day_full: "That day was full, so they were not planned",
  meal_deleted: "That meal was deleted, so they were not planned",
  recipe_archived: "That recipe was archived, so they were not planned",
};

const DAY_MS = 86_400_000;
const utc = (day: string) => Date.parse(day + "T00:00:00Z");
/** The day where this device is, such as 2026-12-25. */
export function dayOf(time: number) {
  const at = new Date(time);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}
export const nextDay = (day: string) =>
  new Date(utc(day) + DAY_MS).toISOString().slice(0, 10);
const written = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(
    utc(day),
  );
const dateWords = (day: string, today: string) =>
  written(day, {
    ...{ day: "numeric", month: "long" },
    ...(Math.abs(utc(day) - utc(today)) > 300 * DAY_MS && { year: "numeric" }),
  });

type Place = { planned_on: string; slot: string };
/** “Saturday lunch”, or “dinner on 3 January” when that is more than 6 days away. */
export function placeWords({ planned_on, slot }: Place, today: string) {
  const days = Math.abs(utc(planned_on) - utc(today)) / DAY_MS;
  return days <= 6
    ? written(planned_on, { weekday: "long" }) + " " + slot
    : `${slot} on ${dateWords(planned_on, today)}`;
}

/** The same for where leftovers went, with the date once that day has passed: “lunch on 26 December”. */
export const wentTo = (place: Place, today: string) =>
  place.planned_on < today
    ? `${place.slot} on ${dateWords(place.planned_on, today)}`
    : placeWords(place, today);

/** “Friday 25 December”, for a cook of the past. */
export const cookedOn = (at: string, today: string) => {
  const day = dayOf(Date.parse(at));
  return written(day, { weekday: "long" }) + " " + dateWords(day, today);
};

export const portionsWords = (count: number) =>
  `${count} portion${count === 1 ? "" : "s"}`;

/** What Done came to, from what the server recorded. `open` has the dishes that are still to do. */
export function savedWords(
  record: CookRecord,
  names: Record<string, string>,
  open: string[],
  today: string,
) {
  const done = record.scopes.map(({ scope_id }) => names[scope_id]);
  const found = [open.length ? `Saved for ${listOf(done)}` : "Saved"];
  if (open.length)
    found.push(`${listOf(open)} ${open.length > 1 ? "are" : "is"} still open`);
  const [added, there] = [true, false].map((isNew) =>
    (record.ran_out ?? [])
      .filter((each) => !!each.shopping_item_id === isNew)
      .map(({ food }) => food),
  );
  if (added.length) found.push(listOf(added) + " added to Shopping");
  if (there.length)
    found.push(
      `${listOf(there)} ${there.length > 1 ? "are" : "is"} already on the list`,
    );
  const rests = record.leftovers ?? [];
  for (const rest of rests)
    if (rest.planned_meal_id) {
      const of =
        rests.length > 1 && rest.scope_id ? " of " + names[rest.scope_id] : "";
      found.push(
        `${portionsWords(rest.portions)}${of} ${rest.portions === 1 ? "goes" : "go"} to ${wentTo(rest, today)}`,
      );
    } else if (rest.reason && !found.includes(rest.reason))
      found.push(rest.reason);
  return found.join(". ");
}
