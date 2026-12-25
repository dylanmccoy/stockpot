import type { Document, Reply } from "../api";

/** One cook that nobody finished or dropped, as every read lists it, newest first. */
export type Cook = Reply<"ListedCook">;
/** One dish of a cook, or one linked batch of it, with the step it is at. */
export type CookPart = Reply<"CookPart">;
export type CookTimer = Reply<"ReadTimer">;
/** One cook with the recipes as they were when it started. */
export type ReadCook = Reply<"ReadCook">;

/** The cook's own page. */
export const pageOf = ({ id }: Pick<Cook, "id">) =>
  "/cooking/" + encodeURIComponent(id);

/** The part of it that says when to start each dish. */
export const scheduleOf = (cook: Pick<Cook, "id">) =>
  pageOf(cook) + "#schedule";

/** Where it is finished: how it was, what ran out and what leaves stock. */
export const finishOf = (cook: Pick<Cook, "id">) => pageOf(cook) + "/finish";

const isOf = (recipeId: string) => (part: CookPart) =>
  part.recipe_id === recipeId && !part.batch_id && !part.recorded;

/**
 * The cook that the page of a recipe follows: the newest one that still makes it. Start looks for the
 * same one, so a page and a press never disagree. A forgotten one is only asked about in the bar.
 */
export const cookOf = (cooks: Cook[], recipeId: string) =>
  cooks.find((cook) => !cook.forgotten && cook.parts.some(isOf(recipeId))) ??
  null;

/** The dish of a cook that the page of a recipe follows. With two pots of it that is the first. */
export const partOf = (cook: Cook, recipeId: string) =>
  cook.parts.find(isOf(recipeId)) ?? null;

type NamedPart = Pick<CookPart, "batch_id" | "dish_id" | "title">;
/** “Soup, 1 of 2” for the first pot of two, and “Red sauce for Pasta” for a linked batch. */
export function partName(parts: NamedPart[], part: NamedPart): string {
  const name = ({ batch_id, dish_id, title }: NamedPart) => {
    const dish = parts.find((p) => p.dish_id === dish_id && !p.batch_id);
    return batch_id && dish ? `${title} for ${dish.title}` : title;
  };
  const alike = parts.filter((each) => name(each) === name(part));
  return alike.length > 1
    ? `${name(part)}, ${alike.indexOf(part) + 1} of ${alike.length}`
    : name(part);
}

/** What is not in a cook record yet, with the dishes of `recipeId` first. */
export const partsToCook = (cook: Cook, recipeId?: string) => {
  const left = cook.parts.filter((part) => !part.recorded);
  const own = left.filter((part) => recipeId && isOf(recipeId)(part));
  return [...own, ...left.filter((part) => !own.includes(part))];
};

/** Whether a timer has ended by the server's clock, in milliseconds. A paused one has not. */
export const hasEnded = (timer: CookTimer, now: number) =>
  timer.status === "overdue" ||
  (timer.deadline_at !== null && Date.parse(timer.deadline_at) <= now);

/** The seconds that a timer still has. Less than 0 once it has ended. */
export const secondsLeft = (timer: CookTimer, now: number) =>
  timer.deadline_at === null
    ? timer.remaining_seconds!
    : Math.ceil((Date.parse(timer.deadline_at) - now) / 1000);

/** The server takes no longer name of a timer. */
const LABEL_LIMIT = 100;
/**
 * What a timer for a written time is called: “Cook onion” when the diagram has just that action in
 * the step and the step has one time, and otherwise “Step 4 · 8 minutes”. A cook of several parts
 * adds its part.
 */
export function timerName({
  engineering,
  stepId,
  number,
  words,
  times,
  part,
}: {
  engineering: Document["engineering"];
  stepId: string;
  number: number;
  /** The time as the step writes it. */
  words: string;
  /** How many times the step writes. */
  times: number;
  /** Which part of the cook, if it has several. */
  part?: string;
}) {
  const actions = (engineering?.actions ?? []).filter(
    (action) => action.step_id === stepId,
  );
  const own =
    actions.length === 1 && times === 1
      ? actions[0].label
      : `Step ${number} · ${words}`;
  return (part ? `${own} · ${part}` : own).slice(0, LABEL_LIMIT).trim();
}
