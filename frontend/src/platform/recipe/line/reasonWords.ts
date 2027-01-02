import type { Line } from "../../api";
import { plainName } from "../../recipes/words";
import type { Reason } from "../marks";
import { listed } from "../shoppingWords";

const quoted = (parts: string[]) => listed(parts.map((words) => `“${words}”`));
const capital = (words: string) =>
  words.charAt(0).toLocaleUpperCase() + words.slice(1);

/** The foods that a line names and nobody chose, in its own words. */
const notChosen = (line: Line | null) =>
  (line?.interpretation?.requirements ?? []).flatMap(({ choices }) =>
    choices.filter(({ food_id }) => !food_id).map(({ food }) => food),
  );

/**
 * Why something is “Not sure”, for a cook. `line` is the line it stands beside, or null for a whole
 * linked recipe, and `unread` what the sheet says of a line that was not read well.
 */
export function reasonWords(
  { cause, food, text, remarks }: Reason,
  line: Line | null,
  unread = "",
): string {
  const name = food ? plainName(food.name) : "";
  const of = name || "what this line asks for";
  switch (cause) {
    case "never_checked":
      return `Nobody has said yet whether there is ${of}.`;
    case "needs_count":
      return `What was recorded of ${of} is out of date.`;
    case "untracked":
      return `${capital(food?.name ?? of)} is not tracked, so nobody knows whether there is any.`;
    case "not_converted":
      return `There is ${of}, but its amount cannot be compared with the one in this line.`;
    case "other_kind":
      return `There is ${of}, but it is recorded in another form or package than this line asks for.`;
    case "too_close":
      return `There is about as much ${of} as this line takes.`;
    case "unread_line":
      return unread || "Stockpot could not read all of this line.";
    case "remark":
      return `Stockpot does not know what ${quoted(remarks)} ${remarks.length > 1 ? "ask" : "asks"} for.`;
    case "no_food": {
      const names = notChosen(line);
      return `No food is chosen for ${names.length ? listed([...new Set(names)]) : "a part of this line"}.`;
    }
    case "typed":
      return `${capital(text)} was typed for this line, and stock does not know it.`;
    case "waits_for_amount":
      return `The amount ${name ? `of ${name}` : "in this line"} waits for you to confirm it.`;
    case "maybe_made":
      return `You may have ${of}, but it is not counted, so nobody knows whether this is needed.`;
    case "linked_recipe":
      return `What ${text} takes could not be worked out.`;
    case "asks_for_nothing":
      return `${capital(text)} asks for no ingredients, so nobody knows what it takes.`;
    case "not_worked_out":
      return "The amounts cannot be worked out for these servings.";
    case "cannot_tell":
      return `Stockpot cannot tell whether there is enough ${name || "for this line"}.`;
  }
}
