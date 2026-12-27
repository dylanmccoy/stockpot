import { RequestError, type Document, type Line } from "../api";
import { prepareDraft, reconcileDraftWithLatest } from "../recipeDocument";
import { isAmount, NO_LABEL } from "../ComponentLinks";
import { sameValue } from "../draftMerge";
import type { Interpretation } from "../IngredientReview";
import { withoutBlanks } from "../lineFood";
import {
  decidedWords,
  awaitsCheck,
  mergeReading,
  readingOf,
  type LineReader,
} from "../lineReading";
import { errorText } from "../usePanelRequest";
import { faultsOf } from "./faults";

type Reading = Interpretation | null;
export type LineField = "ingredients" | "steps";
/** Something a save has to tell about one line. */
type Told = {
  line: string;
  /** `lost` names what went for good. `check` says that a line needs a look, and is found anew. */
  kind: "lost" | "check";
  words: string;
};
/** What the recipe editor keeps until it is saved. Only the first three are sent. */
export type EditorDraft = {
  document: Document;
  reason: string;
  /** This save leaves the diagram unfinished. Each press decides it anew. */
  unfinished?: true;
  /** Text in a paste box that was not inserted yet. */
  pasted?: Partial<Record<LineField, string>>;
  told?: Told[];
  /** The readings that the last try to save put together, by line, and what the draft had instead. */
  made?: Record<string, { was: Reading; reading: Reading }>;
  /** Lines saved with a line break that the latest revision no longer has. */
  whole?: string[];
};

/** Where Save found something that it cannot send. */
export type Problem = {
  at:
    | "title"
    | "servings"
    | "total_minutes"
    | "reason"
    | { line: string; inDetails?: boolean }
    | { paste: LineField }
    /** An output or a linked recipe. */
    | { entry: string };
  words: string;
};
/** A line could not be read, so nothing was sent. */
export class UnreadError extends Error {
  constructor(
    words: string,
    readonly reason: unknown,
  ) {
    super(words);
  }
}
export class ProblemError extends Error {
  constructor(readonly problem: Problem) {
    super(problem.words);
  }
}

export const LINES = { ingredients: 500, steps: 500 };
const LETTERS = 4000;
/** The most characters of a revision reason. */
export const REASON = 500;
export const NAME = { ingredients: "Ingredient", steps: "Step" };

/** A line with a name of its own from the start, so that it is found again wherever it goes. */
export const newLine = (text: string, group?: string | null): Line => ({
  id: "temp:" + crypto.randomUUID(),
  text,
  ...(group ? { group } : {}),
});

export const savedLine = (
  saved: Document | null,
  field: LineField,
  id: string | null,
) => (id ? saved?.[field].find((line) => line.id === id) : undefined);

/** The rows of a text that say something. Text without a break stays exactly as it is. */
export const rowsOf = (text: string) =>
  text.split(/\r?\n/).filter((row) => row.trim());

/** Whether the line stays one line. One that was saved with a line break does. */
const staysWhole = (
  draft: Pick<EditorDraft, "whole">,
  line: Line,
  saved?: Line,
) => /\n/.test(saved?.text ?? "") || !!draft.whole?.includes(line.id ?? "");
/** The lines that a save makes of one line. */
export const rowsOfLine = (
  draft: Pick<EditorDraft, "whole">,
  line: Line,
  saved?: Line,
) =>
  staysWhole(draft, line, saved) && line.text.trim()
    ? [line.text]
    : rowsOf(line.text);

const graphNames = ({ engineering: graph }: Document) =>
  new Set([
    ...(graph?.totals ?? []).map((total) => total.ingredient_id),
    ...(graph?.actions ?? []).flatMap((action) => [
      action.step_id,
      ...action.inputs
        .filter((input) => input.source === "ingredient")
        .map((input) => input.source_id),
    ]),
  ]);
export { graphNames };

/** A new line that says nothing. A save leaves it out. */
const isBlank = (line: Line, isNew: boolean, inGraph: Set<string>) =>
  isNew &&
  !line.text.trim() &&
  !line.group &&
  !line.interpretation &&
  !line.optional &&
  !inGraph.has(line.id ?? "");

/** The most of each, and what to say about another number. */
export const FACTS = {
  servings: [1000, "Servings is a whole number from 1 to 1,000."],
  total_minutes: [
    10_080,
    "Total time is a whole number of minutes from 1 to 10,080.",
  ],
} as const;

/** The first thing on the page that cannot be saved, from the top. */
export function problemOf(
  draft: EditorDraft,
  saved: Document | null,
): Problem | null {
  const { document, pasted } = draft;
  if (!document.title.trim())
    return { at: "title", words: "Give the recipe a title." };
  for (const field of ["servings", "total_minutes"] as const) {
    const value = document[field] ?? null;
    const [max, words] = FACTS[field];
    if (
      value !== null &&
      !(Number.isInteger(value) && value > 0 && value <= max)
    )
      return { at: field, words };
  }
  const inGraph = graphNames(document);
  for (const field of ["ingredients", "steps"] as const) {
    const name = NAME[field];
    let count = 0;
    const tooLong = (row: string) => [...row].length > LETTERS;
    const long = (row: string) =>
      `“${row.slice(0, 40)}…” is too long. One line has at most 4,000 characters.`;
    const tooMany = (n: number) =>
      `A recipe has at most ${LINES[field]} ${field}, and this one would have ${n}.`;
    const lines = document[field];
    for (const [i, line] of lines.entries()) {
      const before = savedLine(saved, field, line.id);
      if (isBlank(line, !before, inGraph)) continue;
      const rows = rowsOfLine(draft, line, before);
      const at = { line: line.id ?? "" };
      if (!rows.length)
        return {
          at,
          words: `${name} ${i + 1} is empty. Write it or remove it.`,
        };
      const over = rows.find(tooLong);
      if (over) return { at, words: long(over) };
      count += rows.length;
      const reading = line.interpretation;
      if (reading && !sameValue(reading, before?.interpretation ?? null)) {
        const [fault] = faultsOf(withoutBlanks(reading)).values();
        if (fault)
          return {
            at: { ...at, inDetails: true },
            words: `“${rows[0]}”: ${fault}`,
          };
      }
    }
    const rows = rowsOf(pasted?.[field] ?? "");
    const over = rows.find(tooLong);
    if (over) return { at: { paste: field }, words: long(over) };
    if (count + rows.length > LINES[field])
      return {
        at: rows.length
          ? { paste: field }
          : { line: lines[lines.length - 1].id ?? "" },
        words: tooMany(count + rows.length),
      };
  }
  for (const { id, label, yield: made } of document.outputs ?? []) {
    const at = { entry: id };
    if (!label.trim()) return { at, words: NO_LABEL };
    if (made && !(isAmount(made.amount) && made.unit.trim()))
      return {
        at,
        words: `“${label}” needs an amount above zero and a unit, or neither.`,
      };
  }
  for (const use of document.components ?? [])
    if (!(isAmount(use.amount) && use.unit.trim()))
      return {
        at: { entry: use.id },
        words: `“${use.label}” needs an amount above zero and a unit.`,
      };
  // The box takes no more, but a draft from an earlier visit can hold more.
  const letters = [...draft.reason].length;
  if (letters > REASON)
    return {
      at: "reason",
      words: `The revision reason has at most ${REASON} characters, and this one has ${letters}.`,
    };
  return null;
}

/** Every row as a line of its own, also those in a paste box. */
function rowsToLines(draft: EditorDraft, saved: Document | null): Document {
  const { document, pasted } = draft;
  const inGraph = graphNames(document);
  const split = (field: LineField) => [
    ...document[field].flatMap((line) => {
      const before = savedLine(saved, field, line.id);
      if (isBlank(line, !before, inGraph)) return [];
      const [first, ...others] = rowsOfLine(draft, line, before);
      return [
        first === line.text ? line : { ...line, text: first },
        ...others.map((row) => newLine(row, line.group)),
      ];
    }),
    ...rowsOf(pasted?.[field] ?? "").map((row) => newLine(row)),
  ];
  return {
    ...document,
    ingredients: split("ingredients"),
    steps: split("steps"),
  };
}

export const lostWords = (text: string, lost: string[]) =>
  `“${text}”: ${lost.join(", ")} went, because the words changed.`;

/** The draft as it was before a save that was refused put readings together. */
function unmade(draft: EditorDraft) {
  const { made = {} } = draft;
  const back = new Set<string>();
  const ingredients = draft.document.ingredients.map((line) => {
    const it = made[line.id ?? ""];
    if (!it || !sameValue(it.reading, line.interpretation ?? null)) return line;
    back.add(line.id!);
    return { ...line, interpretation: it.was };
  });
  return {
    draft: { ...draft, document: { ...draft.document, ingredients } },
    /** The lines whose reading is what it was. */
    back,
  };
}

export const sameTold = (a: Told, b: Told) =>
  a.line === b.line && a.words === b.words;
export const addTold = (
  told: Told[] = [],
  more: Told[],
): Told[] | undefined => {
  const all = [
    ...told,
    ...more.filter((one) => !told.some((other) => sameTold(one, other))),
  ];
  return all.length ? all : undefined;
};

/**
 * The first part of a save, at the press: each row is a line. It throws a `ProblemError` for what
 * cannot be saved, and then nothing changed.
 */
export function layOut(last: EditorDraft, saved: Document | null): EditorDraft {
  const { draft, back } = unmade(last);
  const problem = problemOf(draft, saved);
  if (problem) throw new ProblemError(problem);
  return {
    ...draft,
    document: prepareDraft(rowsToLines(draft, saved)),
    pasted: undefined,
    told: draft.told?.filter(
      ({ kind, line }) => kind === "lost" && !back.has(line),
    ),
    made: undefined,
  };
}

/**
 * The second part: the draft from `layOut` as it can be sent, where each reading that a cook set
 * follows the words of its line. It throws why a line could not be read.
 */
export async function complete(
  draft: EditorDraft,
  saved: Document | null,
  read: LineReader,
): Promise<EditorDraft> {
  const { document } = draft;
  const decided = decidedWords(saved);
  const told: Told[] = [];
  const made: NonNullable<EditorDraft["made"]> = {};
  const ingredients = await Promise.all(
    document.ingredients.map(async (line) => {
      const before = savedLine(saved, "ingredients", line.id);
      const { text } = line;
      const own = line.interpretation;
      const untouched =
        !own || own.automatic || sameValue(own, before?.interpretation ?? null);
      const now = untouched
        ? line
        : { ...line, interpretation: withoutBlanks(own) };
      const todo = readingOf(now, text, before);
      const tell = (kind: Told["kind"], words: string) =>
        told.push({ line: line.id!, kind, words });
      if (todo.does === "keep") {
        if (awaitsCheck(now, text, before))
          tell(
            "check",
            `“${text}” does not count until someone presses “This is right” in its details.`,
          );
        return now;
      }
      if (todo.does === "server") {
        if (decided.has(text))
          tell(
            "check",
            `“${text}” gets no food by itself, because another line has the same words. Choose one in its details.`,
          );
        // The server knows its own reading of a saved line. Any other would count as the cook's.
        return own && !before ? { ...now, interpretation: null } : now;
      }
      const result = await mergeReading(read, todo.own, todo.words, text).catch(
        (e: unknown) => {
          if (e instanceof RequestError && e.status === 401) throw e;
          throw new UnreadError(
            `Nothing was saved, because “${text}” could not be read. Save again to retry. ${errorText(e)}`,
            e,
          );
        },
      );
      if (result.unmatched)
        tell(
          "check",
          `“${text}” does not count until someone checks it. What was set by hand does not fit its new words.`,
        );
      if (result.lost.length) tell("lost", lostWords(text, result.lost));
      made[line.id!] = { was: own!, reading: result.reading };
      return { ...now, interpretation: result.reading };
    }),
  );
  return {
    ...draft,
    document: { ...document, ingredients },
    told: addTold(draft.told, told),
    made: Object.keys(made).length ? made : undefined,
  };
}

/** What was typed since `laid`, on top of `done`, which is what `complete` made of that. */
export function typedSince(
  now: EditorDraft,
  laid: EditorDraft,
  done: EditorDraft,
): EditorDraft {
  return {
    ...now,
    document: {
      ...now.document,
      ingredients: now.document.ingredients.map((line) => {
        const at = laid.document.ingredients.findIndex((l) => l.id === line.id);
        const before = laid.document.ingredients[at];
        // A line with other words by now goes on from the reading that was sent for the last ones.
        return before &&
          sameValue(before.interpretation ?? null, line.interpretation ?? null)
          ? {
              ...line,
              interpretation: done.document.ingredients[at].interpretation,
            }
          : line;
      }),
    },
    told: addTold(now.told, done.told ?? []),
    made: done.made,
  };
}

const EMPTY_READING: Interpretation = {
  parser_version: "",
  requirements: [],
  unresolved: [],
};
const byHand = (reading?: Reading) => !!reading && !reading.automatic;
/** Words without their numbers, so that 200 g flour and 250 g flour are about the same. */
const unnumbered = (text: string) =>
  text
    .replace(/[\d\s.,/¼-¾⅐-⅞–-]+/g, " ")
    .trim()
    .toLowerCase();
/**
 * Whose reading goes on for a line whose reading this draft never changed. It is the latest one if
 * it is about the words of this draft. Otherwise this draft keeps its own, or lets the server read
 * the line where no cook set anything.
 */
function whose(line: Line, latest: Line, base: Line) {
  const own = line.interpretation;
  const theirs = latest.interpretation;
  if (latest.text === base.text) return "latest";
  const amountsOnly =
    line.text !== base.text &&
    unnumbered(latest.text) === unnumbered(base.text);
  if (amountsOnly && byHand(theirs)) return "latest";
  return byHand(own) ? "own" : byHand(theirs) ? "none" : "latest";
}

/**
 * The draft moved onto a newer revision. A line that it lost there keeps what only its saved line
 * could tell: that it is one line in spite of its break, and which words its reading came from.
 */
export function moveOnto(
  last: EditorDraft,
  latest: Document,
  base: Document,
): EditorDraft {
  // A reading that nobody changed follows the latest revision.
  const { draft } = unmade(last);
  const has = (field: LineField, id: string | null) =>
    !!savedLine(latest, field, id);
  /** The lines whose reading does not follow the latest revision. */
  const kept = new Set<string>();
  const document: Document = {
    ...draft.document,
    ingredients: draft.document.ingredients.map((line) => {
      const before = savedLine(base, "ingredients", line.id);
      const now = savedLine(latest, "ingredients", line.id);
      if (!before) return line;
      const own = line.interpretation ?? null;
      if (now && sameValue(own, before.interpretation ?? null)) {
        const goesOn = whose(line, now, before);
        if (goesOn === "latest") return line;
        kept.add(line.id!);
        if (goesOn === "none") return { ...line, interpretation: null };
      }
      return !own || own.source_text
        ? line
        : { ...line, interpretation: { ...own, source_text: before.text } };
    }),
  };
  const moved = reconcileDraftWithLatest(document, latest, {
    ...base,
    // A base without the reading, or with another one, says that this draft changed it.
    ingredients: base.ingredients.map((line) =>
      kept.has(line.id ?? "")
        ? {
            ...line,
            interpretation: byHand(line.interpretation)
              ? null
              : { ...EMPTY_READING },
          }
        : line,
    ),
  });
  const whole: string[] = [];
  const named = (field: LineField) =>
    moved[field].map((line, i) => {
      const was = draft.document[field][i];
      const one = line.id ? line : { ...line, id: newLine("").id };
      if (
        !has(field, one.id) &&
        staysWhole(draft, was, savedLine(base, field, was.id))
      )
        whole.push(one.id!);
      return one;
    });
  return {
    ...draft,
    document: {
      ...moved,
      ingredients: named("ingredients"),
      steps: named("steps"),
    },
    whole: undefined,
    made: undefined,
    told: undefined,
    ...(whole.length ? { whole } : {}),
  };
}
