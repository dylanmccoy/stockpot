import type { Body } from "../api";
import { isImage } from "../images/image";
import {
  wordsOf,
  type Answer,
  type Doubt,
  type Import,
  type StillOpen,
} from "./draft";

export const things = (count: number, one: string, more = one + "s") =>
  `${count} ${count === 1 ? one : more}`;

export const nameOf = (title: string) =>
  title.trim() || "Recipe without a name";

/** The page it came from, when that is one a browser can open. */
export function addressOf({ source }: Import) {
  try {
    const url = new URL(source.origin ?? "");
    return /^https?:$/.test(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

/** Where a recipe comes from, such as “from example.com”. */
export function cameFrom(item: Import) {
  const { method, media_type } = item.source;
  if (isImage(item)) return "from an image";
  const address = addressOf(item);
  if (address) return "from " + address.hostname.replace(/^www\./, "");
  if (method === "upload") return "from a saved page";
  return media_type === "text/plain"
    ? "from a pasted text"
    : "from a pasted page";
}

/** How many foods stand on one line. The server names their lines only when it can split it. */
function manyFoods(text: string, split: string[] | null | undefined) {
  if (split) return split.length > 2;
  const joins = text.match(/\s(?:and|&)\s/gi)?.length ?? 0;
  const commas = /\beach\b/i.test(text) ? text.split(",").length - 1 : 0;
  return joins + commas > 1;
}

/** What a doubt says. */
export function doubtText(
  doubt: Doubt,
  text: string,
  split: string[] | null | undefined,
) {
  const { rule, line_id, page_text, data_text } = doubt;
  switch (rule) {
    case "no_step_uses":
      return "No step uses it.";
    case "two_foods":
      return manyFoods(text, split)
        ? "Several ingredients on one line."
        : "Two ingredients on one line.";
    case "texts_differ":
      if (doubt.answers.includes("page"))
        return "The page gives this line in two ways.";
      return page_text !== null || data_text === null
        ? "Only one part of the page has this line."
        : "The page does not show this line.";
    case "not_in_original":
      if (data_text !== null)
        return "The answer may have this line more often than the original.";
      return page_text === null
        ? "No line of the original says exactly this."
        : "No line of the original says exactly this. The nearest one:";
    case "answer_lacks":
      return data_text === null
        ? "The answer lacks this line of the original."
        : `The answer lacks this line of the original, which also says “${shortened(data_text)}”.`;
    case "local_check":
      return line_id
        ? "A second look did not find this line."
        : "A second look found this line.";
  }
}

const BUTTONS: Record<Answer, string> = {
  page: "Use this",
  data: "Use this",
  remove: "Remove it",
  keep: "Keep it",
  add: "Add it",
  leave_out: "Leave it out",
  split: "Split them",
};
export const answerText = (doubt: Doubt, answer: Answer) =>
  doubt.rule === "two_foods" && answer === "keep"
    ? "Keep as one"
    : BUTTONS[answer];

/** What the message with Undo says after an answer. */
export function answeredText(doubt: Doubt, answer: Answer, text: string) {
  const name = shortened(text || wordsOf(doubt));
  return {
    page: "Changed to: " + shortened(doubt.page_text ?? ""),
    data: "Changed to: " + shortened(doubt.data_text ?? ""),
    remove: "Removed: " + name,
    keep: "Kept: " + name,
    add: "Added: " + name,
    leave_out: "Left out: " + name,
    split: "Split: " + name,
  }[answer];
}
export const shortened = (text: string) =>
  text.length > 80 ? text.slice(0, 77).trimEnd() + "…" : text;

/** Where a reason stands on the page. */
export type Place =
  "recipes" | "above" | "title" | "ingredients" | "steps" | "line";
/** What it offers beside “It is fine”. */
export type Offer =
  | "original"
  | "recipe"
  | "earlier"
  | "title"
  | "add"
  | "edit"
  | "remove"
  | "section"
  | "unrepeated"
  | "unnumbered"
  | "divide";
type Reason = { words: string; place: Place; offers: Offer[] };

const SECOND = "Saving it makes a second recipe.";
const REASONS: Record<string, Reason> = {
  title_missing: {
    words: "This recipe has no name yet.",
    place: "title",
    offers: ["title"],
  },
  ingredients_missing: {
    words: "No ingredients were found.",
    place: "ingredients",
    offers: ["add"],
  },
  steps_missing: {
    words: "No steps were found.",
    place: "steps",
    offers: ["add"],
  },
  refresh: {
    words: "This is a new reading of a recipe you have. " + SECOND,
    place: "above",
    offers: ["recipe"],
  },
  regeneration: {
    words: "This is a new reading of a recipe you have. " + SECOND,
    place: "above",
    offers: ["recipe"],
  },
  recheck: {
    words: "You imported this page before. " + SECOND,
    place: "above",
    offers: ["earlier"],
  },
  imported_before: {
    words: "You imported this text before. " + SECOND,
    place: "above",
    offers: [],
  },
  lines_cut: {
    words: "Only the first 500 lines were read.",
    place: "above",
    offers: ["original"],
  },
  lines_left_out: {
    words: "Something on the page is not in this recipe.",
    place: "above",
    offers: ["original"],
  },
  no_page_data: {
    words:
      "Nothing else on the page confirms these lines. Compare them with the original.",
    place: "above",
    offers: ["original"],
  },
  no_amounts: {
    words: "No ingredient has an amount.",
    place: "ingredients",
    offers: [],
  },
  line_without_words: {
    words: "Part of this line seems to be missing.",
    place: "line",
    offers: ["edit", "remove"],
  },
  heading_as_line: {
    words: "This looks like a heading or a note.",
    place: "line",
    offers: ["section", "remove"],
  },
  tools_among_ingredients: {
    words: "This may be a kitchen tool.",
    place: "line",
    offers: ["remove"],
  },
  repeated_lines: {
    words: "These lines are here twice.",
    place: "line",
    offers: ["unrepeated"],
  },
  numbers_before_steps: {
    words: "These numbers may count the steps, or be amounts.",
    place: "line",
    offers: ["unnumbered"],
  },
  steps_moved: {
    words:
      "The answer has the steps in another order than the original. Compare them.",
    place: "steps",
    offers: ["original"],
  },
  written_by_chat: {
    words:
      "A chat wrote this, and nothing compared it with the original. Check each amount.",
    place: "above",
    offers: ["original"],
  },
  steps_run_together: {
    words: "Several steps may stand in one.",
    place: "line",
    offers: ["divide"],
  },
};

/** The words of `lines_left_out` before the lines, where somebody knows which. */
export const NAMES_LINES =
  "Something on the page is not in this recipe, such as";

export function reasonOf(code: string, item: Import): Reason {
  const recipes = item.evidence.candidates?.length ?? 0;
  if (code === "several_recipes")
    return recipes > 1
      ? {
          words: `This page holds ${recipes} recipes. Save each one you want.`,
          place: "recipes",
          offers: [],
        }
      : {
          words: "This may be two recipes in one. Keep the lines of one.",
          place: "above",
          offers: [],
        };
  return code in REASONS
    ? REASONS[code]
    : {
        words:
          "Something else needs a look. Compare the recipe with the original.",
        place: "above",
        offers: ["original"],
      };
}

/** What Save does with the doubts that are still open. */
export function openOnes({ doubts: all }: Pick<StillOpen, "doubts">) {
  const doubts = all.filter((doubt) => doubt.rule !== "not_in_original");
  const must = all.length - doubts.length;
  const count = (of: (doubt: Doubt) => boolean) => doubts.filter(of).length;
  /** Two doubts can be about one line, and one about several. */
  const linesOf = (all: Doubt[]) =>
    new Set(
      all.flatMap(({ line_id, more_line_ids }) => [line_id, ...more_line_ids]),
    ).size;
  const food = ({ field }: Doubt) => field === "ingredients";
  const marked = linesOf(
    doubts.filter((doubt) => food(doubt) && !!doubt.line_id),
  );
  const added = count((doubt) => food(doubt) && !doubt.line_id);
  const paged = new Set(
    doubts
      .filter(
        (doubt) => !food(doubt) && doubt.line_id && doubt.page_text !== null,
      )
      .map((doubt) => doubt.line_id),
  ).size;
  const step = count(
    (doubt) => !food(doubt) && !doubt.line_id && doubt.page_text !== null,
  );
  const out = count(
    (doubt) => !food(doubt) && !doubt.line_id && doubt.page_text === null,
  );
  const one = (n: number, single: string, several: string) =>
    n ? `${n} ${n === 1 ? single : several}` : "";
  return [
    must && needAnswer(must),
    one(
      marked,
      "ingredient you leave open is saved as not sure.",
      "ingredients you leave open are saved as not sure.",
    ),
    one(
      added,
      "line you leave open goes in as not sure.",
      "lines you leave open go in as not sure.",
    ),
    one(
      paged,
      "step you leave open gets the page’s words.",
      "steps you leave open get the page’s words.",
    ),
    one(step, "step you leave open goes in.", "steps you leave open go in."),
    one(
      out,
      "step that the page does not show stays out.",
      "steps that the page does not show stay out.",
    ),
  ].filter((words) => !!words);
}
/** Why nothing is saved yet. */
export const needAnswer = (count: number) =>
  `${things(count, "line")} ${count === 1 ? "needs" : "need"} an answer first. Compare ${count === 1 ? "it" : "them"} with the original.`;

type Why = NonNullable<Body<"platform_app__imports__Rejection">["reason"]>;
export const WHY: Array<[Why, string]> = [
  ["wrong_recipe", "It is the wrong recipe"],
  ["missing_content", "Something is missing"],
  ["wrong_content", "Something is wrong"],
  ["not_wanted", "I do not want it"],
  ["other", "Something else"],
];

/** How an import ended. */
export const endedText = ({ state, recipe_removed }: Import) =>
  state === "rejected"
    ? "This import was rejected, so there is no recipe of it."
    : recipe_removed
      ? "This was saved before, and its recipe was removed since."
      : "This was saved before. Change the recipe itself from now on.";
