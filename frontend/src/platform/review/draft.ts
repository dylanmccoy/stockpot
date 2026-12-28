import type { Document, Line, Reply } from "../api";
import {
  canonicalizeDraftGroups,
  groupTitle,
  withEveryField,
} from "../recipeDocument";
import { sameValue } from "../draftMerge";

export type Field = "ingredients" | "steps";
export type Doubt = Reply<"ShownDoubt">;
export type Answer = Doubt["answers"][number];
/** An import as the server gives it, with the document as the app knows it. */
export type Import = Omit<
  Reply<"CapturedImport">,
  "document" | "original_document"
> & { document: Document; original_document: Document };
export type ReasonsNow = Reply<"ReasonsNow">;
/** What the server made of a chat's answer. */
export type Reading = Omit<Reply<"ChatReading">, "document"> & {
  document: Document;
};

/** The box in which a cook changes the title or a line, or adds lines. */
export type Box = {
  /** `title`, `new:<field>` or the ID of a line. */
  at: string;
  text: string;
  section: string;
};
/** What a cook made of an import so far. This tab keeps it. */
export type Draft = {
  document: Document;
  /** By the ID of the doubt. */
  answers: Record<string, Answer>;
  /** The reasons that the cook said are fine: a code, or a code and the ID of one of its lines. */
  fine: string[];
  box: Box | null;
  /** The doubts that go with the save on its way. */
  sent: Array<{ id: string; answer: Answer | null }> | null;
  /** The doubts of the version that the edits started from. A tab can hold a draft from before this. */
  asked?: Asked;
  /** Those of an earlier version about a line that only the edits still have. See `movedOnto`. */
  carried?: Carried;
  /** The answer of a chat that this recipe was made from. */
  chat?: Chat;
};
type Chat = {
  /** As it was pasted. */
  text: string;
  reading: Reading;
  /** What stood on the page before, with its edits and answers. */
  before: Draft;
};
type Asked = Pick<Import, "doubts" | "split_lines">;
/** `texts` has the words of each line that such a doubt is about. */
type Carried = Asked & { texts: Record<string, string> };
export type Change = (draft: Draft) => Draft;

/** An import as it stands, before anyone changed anything. */
export const untouched = ({
  document,
  doubts,
  split_lines,
}: Import): Draft => ({
  document: withEveryField(document),
  answers: {},
  fine: [],
  box: null,
  sent: null,
  asked: { doubts, split_lines },
});
/** The import with what a chat's answer says in place of what was read first. The original stays. */
export function asRead(item: Import, chat: Chat | undefined): Import {
  if (!chat) return item;
  const { not_used: _, document, ...told } = chat.reading;
  return { ...item, ...told, document, original_document: document };
}
/** The recipe of a chat's answer in place of this one, which it keeps for the way back. */
export function madeByChat(
  before: Draft,
  item: Import,
  text: string,
  reading: Reading,
): Draft {
  const chat = { text, reading, before: { ...before, sent: null } };
  return { ...untouched(asRead(item, chat)), chat };
}
/** Whether something of this would be lost if another recipe took its place. */
export function hasWork(draft: Draft, item: Import) {
  const { document: read } = untouched(asRead(item, draft.chat));
  return (
    Object.keys(draft.answers).length > 0 ||
    !sameValue(closeBox(draft).document, read)
  );
}
/** The import with the doubts that the edits brought along. The server does not know those. */
export const withCarried = (item: Import, { carried }: Draft): Import =>
  carried?.doubts.length
    ? {
        ...item,
        doubts: [...item.doubts, ...carried.doubts],
        split_lines: { ...item.split_lines, ...carried.split_lines },
      }
    : item;

export const FIELDS = ["ingredients", "steps"] as const;
const GROUPS = {
  ingredients: "ingredient_groups",
  steps: "instruction_groups",
} as const;
export const other = (field: Field): Field =>
  field === "steps" ? "ingredients" : "steps";
export const newLine = (field: Field) => "new:" + field;

export const fieldOf = (doc: Document, id: string) =>
  FIELDS.find((field) => doc[field].some((line) => line.id === id));
export const lineOf = (doc: Document, id: string | null) =>
  id === null
    ? undefined
    : [...doc.ingredients, ...doc.steps].find((line) => line.id === id);

/** The line of the page that an ID comes from. A line made of another one names it. */
export const sourceOf = (id: string) =>
  id.replace(/^temp:from:(.*):[\da-f-]{36}$/, "$1");
/** The ID of a line that is a text of the original, with the place of that text. */
export const fromOriginal = (locator: number) =>
  `temp:span:${locator}:${crypto.randomUUID()}`;
/** The most characters that the server takes in one line. */
const LONGEST = 4000;
/** A text as one line, or as several when it is too long for one. No word is lost. */
export function fitting(text: string): string[] {
  if (text.length <= LONGEST) return [text];
  const space = text.lastIndexOf(" ", LONGEST);
  // Without a space, not between the two halves of an emoji.
  const half = /[\uD800-\uDBFF]/.test(text[LONGEST - 1]) ? 1 : 0;
  const at = space > 0 ? space : LONGEST - half;
  return [text.slice(0, at), ...fitting(text.slice(at).trimStart())];
}
/** The place of the text of the original that a line was taken from, if it was. */
export const takenFrom = (id: string) => {
  const [, locator] = /^temp:span:(\d+):/.exec(sourceOf(id)) ?? [];
  return locator ? Number(locator) : null;
};
/** The words of each text of a recipe, without the numbers of steps. */
const textsOf = (doc: Document) =>
  [
    doc.title,
    ...[
      ...(doc.ingredient_groups ?? []),
      ...(doc.instruction_groups ?? []),
    ].map(({ title }) => title),
    ...[...doc.ingredients, ...doc.steps].map(({ text }) => text),
  ].map(unnumbered);
/** “200g flour” and “200 g flour” say the same. */
const unspaced = (words: string) => words.replace(/ /g, "");
const unnumbered = (text: string) => plain(text.replace(/^\s*\d+[.)]\s+/, ""));
/** The lines of the original that an import left out and that the cook has not put in the recipe since. */
export function stillLeftOut(
  { left_out_lines, evidence, original_document }: Import,
  doc: Document,
) {
  const taken = [...doc.ingredients, ...doc.steps].map(({ id }) =>
    takenFrom(id ?? ""),
  );
  const [first, now] = [original_document, doc].map(textsOf);
  // It can have been changed after it was taken.
  const whole = new Set(
    [
      ...now,
      ...evidence.spans
        .filter(({ locator }) => taken.includes(locator))
        .map(({ text }) => unnumbered(text)),
    ].map(unspaced),
  );
  // It can also stand in a longer line. “1 tsp salt” does not put “Salt” in, if it was there before.
  const holding = (texts: string[], words: string) =>
    texts.filter((text) => ` ${text} `.includes(` ${words} `)).length;
  return left_out_lines.filter((text) => {
    const words = unnumbered(text);
    return (
      !whole.has(unspaced(words)) &&
      holding(now, words) <= holding(first, words)
    );
  });
}
/** One spelling for each unit, as in card_lines.py. */
const UNITS: Array<[RegExp, string]> = [
  [/teaspoons?|tsps?/, "tsp"],
  [/tablespoons?|tbsps?/, "tbsp"],
  [/ounces?/, "oz"],
  [/pounds?|lbs/, "lb"],
  [/grams?/, "g"],
  [/kilograms?/, "kg"],
  [/millilit(?:er|re)s?/, "ml"],
  [/lit(?:er|re)s?/, "l"],
];
const inShort = (text: string) =>
  UNITS.reduce(
    (all, [long, short]) =>
      all.replace(
        new RegExp(`(?<!\\p{L})(?:${long.source})(?!\\p{L})`, "gu"),
        short,
      ),
    text,
  );
/** Its words with the signs that change an amount, as `_said` in chat_comparison.py reads them. */
const said = (text: string) =>
  inShort(
    plain(
      text
        .replace(/(?<![\p{L}'’])T(?![\p{L}\p{N}_])/gu, " tbsp")
        .replace(/(?<![\p{L}'’])t(?![\p{L}\p{N}_])/gu, " tsp")
        .replace(/(?<=\d)(?=\p{No})/gu, " ")
        .normalize("NFKC")
        .replace(/(?<!\d)\.(?=\d)/g, "0.")
        .replace(/(?<=\d)[.,](?=\d)/g, " point ")
        .replace(/(?<=\d)\s*[/⁄]\s*(?=\d)/g, " over ")
        .replace(/(?<=\d)\s*[-−–]\s*(?=\d)/g, " to ")
        .replace(/(?<!\d\s*)[-−–](?=\d)/g, " minus ")
        .replace(/%/g, " percent ")
        .replace(/(?<=\d)["″”]/g, " inch "),
    ),
  );
const madeFrom = (id: string) =>
  `temp:from:${sourceOf(id)}:${crypto.randomUUID()}`;
export const addedFor = (doubt: Doubt) => "temp:" + doubt.id;
export const wordsOf = (doubt: Doubt) =>
  doubt.page_text ?? doubt.data_text ?? "";

/** A text by its words, so that “1/2 cup” and “½ Cup.” say the same. */
export const plain = (text: string) =>
  text
    // “1½” is not “11/2”.
    .replace(/(?<=\d)(?=\p{No})/gu, " ")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const rowsOf = (text: string) =>
  text
    .split("\n")
    .map((row) => row.trim())
    .filter(Boolean);

/** A line with other words. What was read in the old ones, or marked, no longer holds. */
function reworded(line: Line, text: string): Line {
  if (line.text === text) return line;
  const { interpretation: _read, ...rest } = line;
  return { ...rest, text, unresolved: false };
}

const idsOf = ({ line_id, more_line_ids }: Doubt) =>
  [line_id, ...more_line_ids].filter((id) => id !== null);
/**
 * The document with the lines of the carried doubts marked as not sure while they are open. The
 * server marks those of its own doubts.
 */
export function marked({ document, carried }: Draft, open: Doubt[]): Document {
  if (!carried?.doubts.length) return document;
  const about = carried.doubts.flatMap(idsOf);
  const unsure = carried.doubts
    .filter(({ id }) => open.some((doubt) => doubt.id === id))
    .flatMap(idsOf);
  return {
    ...document,
    ingredients: document.ingredients.map((line) =>
      about.includes(line.id!)
        ? { ...line, unresolved: unsure.includes(line.id!) }
        : line,
    ),
  };
}

/** The document with these lines, without the sections that nothing is in, in the order of the lines. */
function withLines(doc: Document, field: Field, lines: Line[]): Document {
  const order = lines.map((line) => line.group);
  const groups = (doc[GROUPS[field]] ?? [])
    .filter((group) => order.includes(group.id))
    .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  return { ...doc, [field]: lines, [GROUPS[field]]: groups };
}

/** Puts lines in the section with this name, or in none, beside the others that are in it. */
function intoSection(
  doc: Document,
  field: Field,
  ids: string[],
  name: string,
): Document {
  const title = name.trim();
  const known = doc[GROUPS[field]] ?? [];
  const found = known.find((group) => group.title === title);
  const group = title
    ? (found ?? { id: "temp:" + crypto.randomUUID(), title })
    : null;
  const mine = (line: Line) => ids.includes(line.id!);
  const moved = doc[field]
    .filter(mine)
    .map((line) => ({ ...line, group: group?.id ?? null }));
  if (moved.every((line, i) => line.group === doc[field].filter(mine)[i].group))
    return doc;
  const at = doc[field].findIndex(mine);
  const rest = doc[field].filter((line) => !mine(line));
  const inIt = rest.flatMap((line, i) =>
    group && line.group === group.id ? [i] : [],
  );
  // Where they stood, if that is in the section or beside it.
  const near =
    !inIt.length || (at >= inIt[0] && at <= inIt[inIt.length - 1] + 1);
  rest.splice(near ? at : inIt[inIt.length - 1] + 1, 0, ...moved);
  return withLines(
    { ...doc, [GROUPS[field]]: group && !found ? [...known, group] : known },
    field,
    rest,
  );
}

export const without = (doc: Document, ids: string[]) =>
  FIELDS.reduce(
    (all, field) =>
      withLines(
        all,
        field,
        all[field].filter((line) => !ids.includes(line.id!)),
      ),
    doc,
  );

export const openLine = (doc: Document, line: Line): Box => ({
  at: line.id!,
  text: line.text,
  section: groupTitle(doc, fieldOf(doc, line.id!)!, line),
});

/** Takes what stands in the open box, as Done does. Each row is a line. */
export function closeBox(draft: Draft): Draft {
  const { box, document: doc } = draft;
  if (!box) return draft;
  const closed = { ...draft, box: null };
  if (box.at === "title")
    return { ...closed, document: { ...doc, title: box.text.trim() } };
  const rows = rowsOf(box.text);
  const added = FIELDS.find((field) => newLine(field) === box.at);
  if (added) {
    const lines = rows.map((text) => ({
      id: "temp:" + crypto.randomUUID(),
      text,
      group: null,
    }));
    const grown = { ...doc, [added]: [...doc[added], ...lines] };
    const ids = lines.map((line) => line.id);
    return { ...closed, document: intoSection(grown, added, ids, box.section) };
  }
  const field = fieldOf(doc, box.at);
  if (!field) return closed;
  if (!rows.length) return { ...closed, document: without(doc, [box.at]) };
  const before = lineOf(doc, box.at)!;
  // Rows that say the same as before are no change, however they are spaced.
  const same = rows.length === 1 && rows[0] === before.text.trim();
  const lines = same ? [before] : intoLines(before, rows);
  const text = replaced(doc, field, box.at, lines);
  const section = groupTitle(doc, field, before);
  return {
    ...closed,
    document:
      section === box.section.trim()
        ? text
        : intoSection(
            text,
            field,
            lines.map((line) => line.id!),
            box.section,
          ),
  };
}

const intoLines = (line: Line, texts: string[]): Line[] =>
  texts.map((text, i) =>
    i
      ? { id: madeFrom(line.id!), text, group: line.group ?? null }
      : reworded(line, text),
  );

const replaced = (doc: Document, field: Field, id: string, lines: Line[]) => ({
  ...doc,
  [field]: doc[field].flatMap((line) => (line.id === id ? lines : [line])),
});

/** One place up or down. At the edge of a section the line first goes into the one beside it. */
export function moved(doc: Document, id: string, step: 1 | -1): Document {
  const field = fieldOf(doc, id);
  if (!field) return doc;
  const lines = [...doc[field]];
  const at = lines.findIndex((line) => line.id === id);
  const beside = lines[at + step];
  if (!beside) return doc;
  if ((beside.group ?? null) !== (lines[at].group ?? null))
    lines[at] = { ...lines[at], group: beside.group ?? null };
  else [lines[at], lines[at + step]] = [beside, lines[at]];
  return withLines(doc, field, lines);
}

/** To the end of the other list. A line keeps neither its ID nor its section there. */
export function toOtherList(draft: Draft, id: string): Draft {
  const field = fieldOf(draft.document, id);
  if (!field) return draft;
  const before = new Set(draft.document[field].map((line) => line.id));
  const { document: doc, ...rest } = closeBox(draft);
  const mine = doc[field].filter(
    (line) => line.id === id || !before.has(line.id),
  );
  const cut = without(
    doc,
    mine.map((line) => line.id!),
  );
  const lines = mine.map(({ id, text }) => ({
    id: madeFrom(id!),
    text,
    group: null,
  }));
  return {
    ...rest,
    document: {
      ...cut,
      [other(field)]: [...cut[other(field)], ...lines],
    },
  };
}

/** Where a line goes that the draft lacks: behind the line it follows, and those that stand before it on the page. */
export function placeOf(
  doubt: Doubt,
  doubts: Doubt[],
  doc: Document,
  saved: Document,
) {
  const lines = doc[doubt.field];
  const ids = saved[doubt.field].map((line) => line.id);
  const before = ids.slice(0, ids.indexOf(doubt.after_line_id) + 1).reverse();
  const after = before.find((id) => lines.some((line) => line.id === id));
  let at = after ? lines.findIndex((line) => line.id === after) + 1 : 0;
  const earlier = doubts.slice(0, doubts.indexOf(doubt)).map(addedFor);
  while (at < lines.length && earlier.includes(lines[at].id!)) at++;
  return { at, group: (after && lineOf(doc, after)?.group) || null };
}

/** The doubts that a line has or had, also one that was added for it. */
export function doubtsOf({ doubts }: Import, id: string) {
  const source = sourceOf(id);
  return doubts.filter(
    (doubt) =>
      doubt.line_id === source ||
      doubt.more_line_ids.includes(source) ||
      addedFor(doubt) === source,
  );
}

/** Whether other words were typed in the open box of this line. */
export const typedOver = ({ box, document }: Draft, id: string | null) =>
  !!box &&
  box.at === id &&
  box.text.trim() !== lineOf(document, id)?.text.trim();

/**
 * What an answer changes. The server applies none, so the recipe has only what this puts in it.
 * Of what was typed in the line's own box, “Keep it” takes everything and another answer the section.
 */
export function answered(
  open: Draft,
  doubt: Doubt,
  answer: Answer,
  view: Import,
): Draft {
  const { field } = doubt;
  const ids = [doubt.line_id, ...doubt.more_line_ids].filter((id) => id) as [
    string,
    ...string[],
  ];
  const box = open.box && ids.includes(open.box.at) ? open.box : null;
  const typed = answer === "keep" && box?.text.trim();
  const draft = box
    ? closeBox({
        ...open,
        box: { ...box, text: typed || lineOf(open.document, box.at)!.text },
      })
    : open;
  const { document: doc } = draft;
  const done = (document: Document): Draft => ({
    ...draft,
    document,
    answers: { ...draft.answers, [doubt.id]: answer },
  });
  switch (answer) {
    case "keep":
    case "leave_out":
      return done(doc);
    case "remove":
      return done(without(doc, ids));
    case "add": {
      const { at, group } = placeOf(doubt, view.doubts, doc, view.document);
      const lines = [...doc[field]];
      lines.splice(at, 0, { id: addedFor(doubt), text: wordsOf(doubt), group });
      return done({ ...doc, [field]: lines });
    }
    case "split": {
      const texts = view.split_lines[doubt.id];
      const line = lineOf(doc, ids[0]);
      return texts && line
        ? done(replaced(doc, field, ids[0], intoLines(line, texts)))
        : draft;
    }
    case "page":
    case "data": {
      const text = (answer === "page" ? doubt.page_text : doubt.data_text)!;
      const mine = doc[field].filter((line) => ids.includes(line.id!));
      if (
        !mine.length ||
        spaced(mine.map((line) => line.text)) === spaced([text])
      )
        return done(doc);
      const [first] = mine;
      const rest = mine.slice(1).map((line) => line.id!);
      return done(
        without(
          replaced(doc, field, first.id!, intoLines(first, fitting(text))),
          rest,
        ),
      );
    }
  }
}
const spaced = (texts: string[]) => texts.join(" ").split(/\s+/).join(" ");

const NUMBER = /^[^\p{L}\p{N}]*\d{1,2}(?:\s*[.):]\s*|\s+)(?=\p{L})/u;
/** Sentences that stand without a space between them, each on a row of its own. */
export const divided = (text: string) =>
  text.replace(/(?<=\p{L}{2}[.!?])(?=\p{Lu}\p{Ll})/gu, "\n");

/** The lines below this one, up to the next section. */
export function below(doc: Document, id: string): string[] {
  const field = fieldOf(doc, id);
  if (!field) return [];
  const at = doc[field].findIndex((line) => line.id === id);
  const { group = null } = doc[field][at];
  const rest = doc[field].slice(at + 1);
  const end = rest.findIndex((next) => (next.group ?? null) !== group);
  return (end < 0 ? rest : rest.slice(0, end)).map((line) => line.id!);
}

/** The number and the first word of a step, if the number may count it. */
const counted = (text: string) =>
  NUMBER.test(text) ? /^.*?\p{L}+/su.exec(text)![0] : null;
/** Whether the number of a step was read there. Someone who types “1 cup milk” means an amount. */
const readNumber = (view: Import, { id, text }: Line) => {
  const read = view.document.steps.find((line) => line.id === sourceOf(id!));
  const doubts = doubtsOf(view, id!).filter(({ field }) => field === "steps");
  return [
    read?.text,
    ...doubts.flatMap(({ page_text, data_text }) => [page_text, data_text]),
  ].some((words) => words && counted(words) === counted(text));
};
/** The steps of these that still start with a number. */
export const numbered = (doc: Document, ids: string[]) =>
  doc.steps.filter(
    ({ id, text }) => ids.includes(id!) && /^[^\p{L}\p{N}]*\d/u.test(text),
  );

/**
 * What a reason offers beside “It is fine”, for the lines that the server named. `section` and
 * `unrepeated` are right only for the document that it named them in: see `changeNamed`.
 */
export const EFFECTS = {
  /** The first line names the section of those below it. */
  section(doc: Document, [id]: string[]) {
    const field = fieldOf(doc, id);
    if (!field) return doc;
    const { text } = lineOf(doc, id)!;
    const title = text.replace(/^[\s*#–—-]+|[\s*#–—:.-]+$/g, "");
    const mine = below(doc, id);
    const cut = without(doc, [id]);
    return mine.length && title
      ? intoSection(cut, field, mine, title.slice(0, 300))
      : cut;
  },
  unrepeated: (doc: Document, ids: string[]) => without(doc, ids),
  unnumbered: (doc: Document, ids: string[], view: Import) => ({
    ...doc,
    steps: doc.steps.map((line) =>
      ids.includes(line.id!) && readNumber(view, line)
        ? reworded(line, line.text.replace(NUMBER, ""))
        : line,
    ),
  }),
};

/** The names of what differs between two readings of a line. */
const differing = (one: Line, two: Line) =>
  [...new Set([...Object.keys(one), ...Object.keys(two)])].filter(
    (name) => !sameValue(one[name as "text"], two[name as "text"]),
  );

/**
 * Whether the lines that one change made, changed or removed are still as it left them. If not,
 * taking it back would drop what was done since, or bring back a line that stands elsewhere.
 */
export function canTakeBack(now: Draft, before: Draft, after: Draft) {
  const doc = closeBox(now).document;
  return FIELDS.every((field) => {
    const was = before.document[field];
    const became = after.document[field];
    const kept = became.every((line) => {
      const old = was.find(({ id }) => id === line.id);
      const names = old ? differing(old, line) : ["text"];
      if (!names.length) return true;
      const mine = doc[field].find(({ id }) => id === line.id);
      return (
        !!mine && !differing(mine, line).some((name) => names.includes(name))
      );
    });
    const gone = was.filter((line) => !became.some(({ id }) => id === line.id));
    return kept && !gone.some(({ id }) => lineOf(doc, id!));
  });
}

/** The lines that a change took to another place, which it does only when it gives them another section. */
function movedAway(was: Line[], became: Line[]) {
  const shared = (list: Line[], others: Line[]) =>
    list.map(({ id }) => id).filter((id) => others.some((o) => o.id === id));
  if (sameValue(shared(was, became), shared(became, was))) return [];
  return shared(was, became).filter((id) => {
    const [before, after] = [was, became].map(
      (list) => list.find((line) => line.id === id)!.group ?? null,
    );
    return before !== after;
  });
}

/** Takes back what one change did, and nothing that was done since. See `canTakeBack`. */
export function takenBack(now: Draft, before: Draft, after: Draft): Draft {
  let doc = now.document;
  for (const field of FIELDS) {
    const was = before.document[field];
    const became = after.document[field];
    const gone = became.filter((line) => !was.some(({ id }) => id === line.id));
    const away = movedAway(was, became);
    const lines = doc[field].filter(
      ({ id }) => !away.includes(id) && !gone.some((line) => line.id === id),
    );
    was.forEach((line, i) => {
      const then = became.find(({ id }) => id === line.id);
      const there = doc[field].find(({ id }) => id === line.id);
      const at = lines.findIndex(({ id }) => id === line.id);
      const back = Object.fromEntries(
        (then ? differing(line, then) : []).map((name) => [
          name,
          line[name as "text"],
        ]),
      );
      if (at >= 0) {
        if (then) lines[at] = { ...lines[at], ...back };
      } else if (!then || there) {
        const above = was.slice(0, i).reverse();
        const near = above.find(({ id }) => lines.some((l) => l.id === id));
        lines.splice(
          near ? lines.findIndex(({ id }) => id === near.id) + 1 : 0,
          0,
          { ...(there ?? line), ...back },
        );
      }
    });
    const groups = GROUPS[field];
    const held = doc[groups] ?? [];
    const lacking = (before.document[groups] ?? []).filter(
      (group) => !held.some(({ id }) => id === group.id),
    );
    doc = withLines({ ...doc, [groups]: [...held, ...lacking] }, field, lines);
  }
  const same = Object.entries(now.answers).filter(
    ([id]) => id in before.answers || !(id in after.answers),
  );
  // The box that the change closed, unless its line was changed since.
  const { box } = before;
  const mine = ({ document }: Draft) =>
    box && (box.at === "title" ? document.title : lineOf(document, box.at));
  const shut = !after.box && sameValue(mine(now), mine(after)) ? box : null;
  return inStep(now, {
    ...now,
    document: doc,
    answers: Object.fromEntries(same),
    fine: now.fine.filter(
      (code) => before.fine.includes(code) || !after.fine.includes(code),
    ),
    box: held(now.box, doc) ?? held(shut, doc),
  });
}
/** What the box of the title or a line shows when it opens. */
function boxAt(doc: Document, at: string): Box | null {
  if (at === "title") return { at, text: doc.title, section: "" };
  const line = lineOf(doc, at);
  return line ? openLine(doc, line) : null;
}
/** Shows in the open box what stands there now, except for what was typed. */
const follow = (box: Box, from: Box, to: Box): Box => ({
  at: to.at,
  text: box.text === from.text ? to.text : box.text,
  section: box.section === from.section ? to.section : box.section,
});
/**
 * Keeps the open box in step with a change of the recipe, or closing it would undo that change.
 * A box that the change itself wrote in stays.
 */
export function inStep(before: Draft, after: Draft): Draft {
  const { box } = after;
  if (!box || !sameValue(box, before.box)) return after;
  const from = boxAt(before.document, box.at);
  const to = boxAt(after.document, box.at);
  return from && to ? { ...after, box: follow(box, from, to) } : after;
}
/** The draft with the same lines as the server has them, some under another ID. The open box goes along. */
export function carried(draft: Draft, document: Document): Draft {
  const { box, document: old } = draft;
  const from = box && boxAt(old, box.at);
  if (!box || !from) return { ...draft, document };
  const field = fieldOf(old, box.at);
  const at = field && old[field].findIndex(({ id }) => id === box.at);
  const id = field ? document[field][at!]?.id : box.at;
  const to = id ? boxAt(document, id) : null;
  return { ...draft, document, box: to && follow(box, from, to) };
}
const held = (box: Box | null, doc: Document) =>
  box &&
  (box.at === "title" || box.at.startsWith("new:") || lineOf(doc, box.at))
    ? box
    : null;

/**
 * The doubt at the place where its words stand now, or null once they stand nowhere. The original
 * lacks them, so they need an answer also in another line or in the other list.
 */
function whereItStands(doubt: Doubt, doc: Document, view: Import) {
  const read = view.document;
  const words = said(lineOf(read, doubt.line_id)?.text ?? "");
  const same = (line: Line | undefined) => !!line && said(line.text) === words;
  const all = ({ ingredients, steps }: Document) =>
    [...ingredients, ...steps].filter(same).length;
  // The original can have some of them, and then only one more than those is in doubt.
  const doubted = view.doubts.filter(
    ({ rule, line_id }) =>
      rule === "not_in_original" && same(lineOf(read, line_id)),
  ).length;
  if (all(doc) <= all(read) - doubted) return null;
  const own = lineOf(doc, doubt.line_id);
  const line = same(own)
    ? own
    : // Another line that said the same from the start is not this one.
      [...doc.ingredients, ...doc.steps].find(
        (each) => same(each) && !same(lineOf(read, each.id)),
      );
  return line
    ? { ...doubt, line_id: line.id!, field: fieldOf(doc, line.id!)! }
    : null;
}
/** The open doubts about words that the original lacks. Nothing is saved before they are answered. */
export function unanswered(draft: Draft, view: Import) {
  const { document: doc, answers } = closeBox(draft);
  return view.doubts.flatMap((doubt) => {
    if (doubt.rule !== "not_in_original" || doubt.id in answers) return [];
    return whereItStands(doubt, doc, view) ?? [];
  });
}

/** Whether the cook has changed or removed a line of a doubt, so that nothing about it is open. */
function settledByHand(doubt: Doubt, doc: Document, saved: Document) {
  const ids = [doubt.line_id, ...doubt.more_line_ids].filter((id) => id);
  return ids.some((id) => lineOf(doc, id)?.text !== lineOf(saved, id)?.text);
}

/** What the server said of a changed document, and which doubts it was asked about. */
export type Now = ReasonsNow & { knew: string[] };

/** What still needs a look. `now` is null for a document that nobody changed. */
export function stillOpen(draft: Draft, view: Import, now: Now | null) {
  const { document: doc } = draft;
  const { doubts: brought = [], texts = {} } = draft.carried ?? {};
  const settled = ({ id, ...doubt }: Doubt) => {
    if (brought.some((each) => each.id === id)) {
      const about = idsOf({ id, ...doubt });
      if (about.some((line) => lineOf(doc, line)?.text !== texts[line]))
        return true;
      // The server knows the doubt no more, but it says of every line whether this is true.
      const still = now?.doubt_lines[doubt.rule];
      return !!still && !still.includes(doubt.line_id!);
    }
    if (settledByHand({ id, ...doubt }, doc, view.document)) return true;
    if (!now?.knew.includes(id) || now.doubt_ids.includes(id)) return false;
    // One line that was put in settles one doubt, and not another with the same words.
    return !view.doubts.some(
      (twin) =>
        !doubt.line_id &&
        draft.answers[twin.id] === "add" &&
        wordsOf(twin) === wordsOf({ id, ...doubt }),
    );
  };
  const doubts = view.doubts.flatMap((doubt) => {
    if (doubt.id in draft.answers) return [];
    if (doubt.rule === "not_in_original")
      return whereItStands(doubt, doc, view) ?? [];
    return settled(doubt) ? [] : doubt;
  });
  const reasons = view.review_reasons.flatMap((code) => {
    if (draft.fine.includes(code)) return [];
    if (now && !now.review_reasons.includes(code)) return [];
    const about = (now ?? view).reason_lines[code] ?? [];
    const lines = about.filter(
      (id) => lineOf(doc, id) && !draft.fine.includes(fineAt(code, id)),
    );
    // Each line it was about is gone or fine.
    return about.length && !lines.length ? [] : [{ code, lines }];
  });
  return { doubts, reasons };
}
export type StillOpen = ReturnType<typeof stillOpen>;
export type OpenReason = StillOpen["reasons"][number];
export const fineAt = (code: string, id: string) => code + " " + id;

/** Every doubt that was shown, with its answer. Null leaves it open. */
export function answersToSend(
  draft: Draft,
  view: Import,
  open: Doubt[],
): NonNullable<Draft["sent"]> {
  return view.doubts.map((doubt) => ({
    id: doubt.id,
    answer:
      draft.answers[doubt.id] ??
      // An edit settled it.
      (!open.some(({ id }) => id === doubt.id) && doubt.answers.includes("keep")
        ? "keep"
        : null),
  }));
}

/**
 * The doubts about ingredients that the newer version lacks and the edits still have. Its own doubts
 * say nothing of them, so without this they would be saved as if someone had checked them.
 */
function broughtAlong(draft: Draft, base: Document, latest: Document) {
  const { asked, carried, document: doc, answers } = draft;
  const fits = (doubt: Doubt, textOf: (id: string) => string | undefined) =>
    doubt.field === "ingredients" &&
    !!doubt.line_id &&
    !(doubt.id in answers) &&
    !lineOf(latest, doubt.line_id) &&
    idsOf(doubt).every((id) => lineOf(doc, id)?.text === (textOf(id) ?? null));
  return [
    ...(asked?.doubts ?? []).filter((doubt) =>
      fits(doubt, (id) => lineOf(base, id)?.text),
    ),
    ...(carried?.doubts ?? []).filter((doubt) =>
      fits(doubt, (id) => carried!.texts[id]),
    ),
  ];
}

/** The edits moved onto a newer version of the import, as far as they fit it. */
export function movedOnto(
  draft: Draft,
  latest: Import,
  doc: Document,
  base: Document,
): Draft {
  // A line that the newer version lacks goes in as a new one, and keeps a name to be found by.
  const named = FIELDS.reduce(
    (all, field) => ({
      ...all,
      [field]: all[field].map((line, i) => {
        const id = draft.document[field][i]?.id;
        return line.id || !id
          ? line
          : { ...line, id: id.startsWith("temp:") ? id : "temp:" + id };
      }),
    }),
    doc,
  );
  // The doubts can be other ones now, and their lines are marked again before a save.
  const document = marked(
    { ...draft, document: canonicalizeDraftGroups(named) },
    [],
  );
  const now = (id: string) =>
    named.ingredients[
      draft.document.ingredients.findIndex((line) => line.id === id)
    ].id!;
  const doubts = broughtAlong(draft, base, latest.document).map((doubt) => ({
    ...doubt,
    line_id: now(doubt.line_id!),
    more_line_ids: doubt.more_line_ids.map(now),
  }));
  const parts = { ...draft.asked?.split_lines, ...draft.carried?.split_lines };
  return {
    ...carried(draft, document),
    asked: untouched(latest).asked,
    carried: {
      doubts,
      split_lines: Object.fromEntries(
        doubts.flatMap(({ id }) => (id in parts ? [[id, parts[id]]] : [])),
      ),
      texts: Object.fromEntries(
        doubts
          .flatMap(idsOf)
          .map((id) => [id, lineOf(named, id)!.text] as const),
      ),
    },
    answers: Object.fromEntries(
      Object.entries(draft.answers).filter(([id]) =>
        latest.doubts.some((doubt) => doubt.id === id),
      ),
    ),
    sent: null,
  };
}
