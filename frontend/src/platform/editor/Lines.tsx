import { useId, useRef, useState, type ReactNode } from "react";
import { groupTitle, updateLineGroup, type Document, type Line } from "../api";
import { sameValue } from "../draftMerge";
import { decidedWords, isOutdated, type LineReader } from "../lineReading";
import { Button } from "../parts/Button";
import { Input, TextArea } from "../parts/Field";
import {
  addTold,
  NAME,
  newLine,
  rowsOf,
  rowsOfLine,
  savedLine,
  type EditorDraft,
  type LineField,
  type Problem,
} from "./draft";
import { IngredientDetails } from "./IngredientDetails";

/** Where the focus goes once the page shows a change. */
export type Place =
  | { line: string; part?: "up" | "down" }
  /** The button that adds a line. */
  | { add: LineField }
  | { paste: LineField };

/**
 * A name for each line that stays while the server gives it another ID, so that its open details
 * and its focus stay with it.
 */
export function useLineKeys(...lists: Line[][]) {
  const known = useRef({ at: "", ids: lists.map(() => [] as string[]) });
  const [keys] = useState(() => new Map<string, string>());
  const ids = lists.map((lines) => lines.map((line) => line.id ?? ""));
  const at = JSON.stringify(ids);
  if (at !== known.current.at) {
    ids.forEach((now, field) => {
      const before = known.current.ids[field];
      if (now.length !== before.length) return;
      now.forEach((id, i) => {
        const was = before[i];
        const renamed =
          !keys.has(id) &&
          !now.includes(was) &&
          !before.includes(id) &&
          (was.startsWith("temp:") || id.startsWith("temp:"));
        if (renamed) keys.set(id, keys.get(was) ?? was);
      });
    });
    known.current = { at, ids };
  }
  return (id: string | null) => keys.get(id ?? "") ?? id ?? "";
}

/** About as many rows as the text takes, where a browser cannot fit the box to it. */
const rowsFor = (text: string) =>
  text.split("\n").reduce((n, row) => n + Math.ceil((row.length + 1) / 38), 0);

/** The ingredients or the steps, each a line of text whose details open in place. */
export function Lines({
  field,
  draft,
  saved,
  readLine,
  tried,
  problem,
  open,
  keyOf,
  onToggle,
  onChange,
  onRemove,
  onFocus,
}: {
  field: LineField;
  draft: EditorDraft;
  /** The recipe as last saved, or null for a new one. */
  saved: Document | null;
  readLine: LineReader;
  tried: boolean;
  problem: Problem | null;
  /** The keys of the lines whose details are open. */
  open: ReadonlySet<string>;
  keyOf: (id: string | null) => string;
  onToggle: (key: string) => void;
  onChange: (change: Partial<EditorDraft>) => void;
  onRemove: (line: string) => void;
  onFocus: (place: Place) => void;
}) {
  const title = field === "ingredients" ? "Ingredients" : "Steps";
  const heading = useId();
  const { document } = draft;
  const lines = document[field];
  const decided = decidedWords(saved);
  const setLines = (next: Line[], more: Partial<EditorDraft> = {}) =>
    onChange({ ...more, document: { ...document, [field]: next } });
  const setLine = (
    id: string,
    change: Partial<Line>,
    /** The line is as it was saved again, so nothing that went matters. */
    settled = false,
    lost?: string,
  ) =>
    setLines(
      lines.map((line) => (line.id === id ? { ...line, ...change } : line)),
      // The next save finds out again what it has to say about this line.
      {
        told: addTold(
          draft.told?.filter(
            (each) => each.line !== id || (each.kind === "lost" && !settled),
          ),
          lost ? [{ line: id, kind: "lost", words: lost }] : [],
        ),
      },
    );
  function move(at: number, by: 1 | -1) {
    const next = [...lines];
    [next[at], next[at + by]] = [next[at + by], next[at]];
    setLines(next);
    const edge = at + by === (by < 0 ? 0 : lines.length - 1);
    onFocus({
      line: lines[at].id!,
      part: by < 0 === edge ? "down" : "up",
    });
  }

  /** Text that is only blank is no change, so the draft never holds it. */
  const [blank, setBlank] = useState<string | null>(null);
  const pasted = draft.pasted?.[field];
  const setPasted = (text: string | undefined, more?: Partial<EditorDraft>) => {
    const others = { ...draft.pasted };
    delete others[field];
    if (text?.trim()) others[field] = text;
    onChange({
      ...more,
      pasted: Object.keys(others).length ? others : undefined,
    });
  };
  const pasteAt = problem && typeof problem.at === "object" && problem.at;
  const single = field === "ingredients" ? "ingredient" : "step";

  return (
    <section
      aria-labelledby={heading}
      className={field === "ingredients" ? "md:col-span-2" : "md:col-span-3"}
    >
      <h2 id={heading} className="pb-2 text-xl font-bold">
        {title}
      </h2>
      <ul className="grid gap-1">
        {lines.map((line, i) => {
          const id = line.id ?? "";
          const key = keyOf(id);
          const section = groupTitle(document, field, line);
          const before = savedLine(saved, field, id);
          const rows = rowsOfLine(draft, line, before);
          const name = `${NAME[field]} ${i + 1}`;
          // Named by its place while it is empty.
          const called = rows[0] ?? `the empty ${single} on line ${i + 1}`;
          const at = problem?.at;
          const wrong =
            typeof at === "object" && "line" in at && at.line === id
              ? problem!.words
              : undefined;
          return (
            <li key={key} data-line={id} className="grid min-w-0 gap-1">
              {section &&
                section !==
                  (i ? groupTitle(document, field, lines[i - 1]) : "") && (
                  <h3 className="pt-2 font-bold">{section}</h3>
                )}
              <EditedLine
                name={name}
                words={called}
                number={field === "steps" ? i + 1 : undefined}
                line={line}
                split={(text) => rowsOfLine(draft, { ...line, text }, before)}
                saved={before}
                told={draft.told
                  ?.filter((each) => each.line === id)
                  .map((each) => each.words)}
                wrong={wrong}
                open={open.has(key)}
                onToggle={() => onToggle(key)}
                onChange={(change) => setLine(id, change)}
                onRight={() => {
                  setLine(id, { unresolved: false });
                  onFocus({ line: id });
                }}
              >
                <div className="flex flex-wrap gap-2">
                  {i > 0 && (
                    <Button
                      data-part="up"
                      aria-label={"Move up: " + called}
                      onClick={() => move(i, -1)}
                    >
                      Move up
                    </Button>
                  )}
                  {i < lines.length - 1 && (
                    <Button
                      data-part="down"
                      aria-label={"Move down: " + called}
                      onClick={() => move(i, 1)}
                    >
                      Move down
                    </Button>
                  )}
                  <Button
                    look="danger"
                    aria-label={"Remove: " + called}
                    onClick={() => onRemove(id)}
                  >
                    Remove
                  </Button>
                </div>
                <Input
                  label="Section (optional)"
                  value={section}
                  maxLength={300}
                  onChange={(e) =>
                    onChange({
                      document: updateLineGroup(
                        document,
                        field,
                        i,
                        e.target.value,
                      ),
                    })
                  }
                />
                {field === "ingredients" && (
                  <IngredientDetails
                    line={line}
                    text={rows[0] ?? ""}
                    saved={before}
                    match={!decided.has(rows[0] ?? "")}
                    readLine={readLine}
                    tried={tried}
                    onChange={(interpretation, lost) =>
                      setLine(id, { interpretation }, false, lost)
                    }
                    onBack={() =>
                      setLine(
                        id,
                        { interpretation: before?.interpretation ?? null },
                        true,
                      )
                    }
                  />
                )}
              </EditedLine>
            </li>
          );
        })}
      </ul>
      {!lines.length && (
        <p className="pb-2 text-quiet">
          {field === "ingredients" ? "No ingredients yet." : "No steps yet."}
        </p>
      )}
      <div className="grid gap-3 pt-3">
        {(pasted !== undefined || blank !== null) && (
          <div data-paste={field} className="grid gap-2">
            <TextArea
              label="One item per line"
              rows={5}
              value={pasted ?? blank ?? ""}
              error={
                pasteAt && "paste" in pasteAt && pasteAt.paste === field
                  ? problem!.words
                  : undefined
              }
              hint={
                <>
                  Each row becomes{" "}
                  {field === "ingredients" ? "an ingredient" : "a step"}. Saving
                  adds them too.
                </>
              }
              onChange={(e) => {
                const text = e.target.value;
                setBlank(text.trim() ? null : text);
                if (text.trim() || pasted !== undefined) setPasted(text);
              }}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                onClick={() => {
                  setBlank(null);
                  const added = rowsOf(pasted ?? "").map((row) => newLine(row));
                  if (!added.length) return;
                  setPasted(undefined, {
                    document: { ...document, [field]: [...lines, ...added] },
                  });
                  onFocus({ line: added[0].id! });
                }}
              >
                Insert lines
              </Button>
              <Button
                onClick={() => {
                  setBlank(null);
                  if (pasted !== undefined) setPasted(undefined);
                }}
              >
                Cancel paste
              </Button>
            </div>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            data-add={field}
            onClick={() => {
              const line = newLine("");
              setLines([...lines, line]);
              onFocus({ line: line.id! });
            }}
          >
            Add {single}
          </Button>
          {pasted === undefined && blank === null && (
            <Button
              onClick={() => {
                setBlank("");
                onFocus({ paste: field });
              }}
            >
              Paste {field}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}

/** One line: its words, what to know about it and, once opened, its details. */
function EditedLine({
  name,
  words,
  number,
  line,
  split,
  saved,
  told = [],
  wrong,
  open,
  onToggle,
  onChange,
  onRight,
  children,
}: {
  name: string;
  /** What its buttons call it. */
  words: string;
  number?: number;
  line: Line;
  /** The lines that a save makes of a text in its box. */
  split: (text: string) => string[];
  saved: Line | undefined;
  told?: string[];
  wrong?: string;
  open: boolean;
  onToggle: () => void;
  onChange: (change: Partial<Line>) => void;
  /** Someone is sure about a line that nobody was sure about. */
  onRight: () => void;
  children: ReactNode;
}) {
  const rows = split(line.text);
  const [first = ""] = rows;
  const reading = line.interpretation;
  function type(text: string) {
    const [now = ""] = split(text);
    onChange({
      text,
      // Nobody was sure about the old words, which says nothing about others.
      ...(saved?.unresolved && now !== first
        ? { unresolved: now === saved.text }
        : {}),
    });
  }
  const notes = [
    reading &&
      !reading.automatic &&
      line.text === saved?.text &&
      isOutdated(
        reading,
        line.text,
        !sameValue(reading, saved.interpretation ?? null),
      ) &&
      "Its words changed after someone checked it, so it counts for nothing until someone checks its details.",
    reading?.unresolved.some((each) => each.trim()) &&
      "Not read: " +
        reading.unresolved.filter((each) => each.trim()).join(", "),
    ...told,
  ].filter(Boolean);
  return (
    <>
      <div className="flex items-start gap-2">
        {number !== undefined && (
          <span
            aria-hidden="true"
            className="mt-1.5 grid size-8 flex-none place-items-center rounded-round bg-band font-bold"
          >
            {number}
          </span>
        )}
        <TextArea
          label={name}
          hideLabel
          look="line"
          className="min-w-0 flex-1"
          rows={rowsFor(line.text)}
          value={line.text}
          error={wrong}
          hint={
            rows.length > 1
              ? `This is ${rows.length} lines. Saving makes each a ${number === undefined ? "line" : "step"} of its own.`
              : undefined
          }
          onChange={(e) => type(e.target.value)}
        />
        <Button
          icon
          look="bare"
          aria-label={"Details of " + words}
          aria-expanded={open}
          onClick={onToggle}
        >
          <span aria-hidden="true">{open ? "−" : "+"}</span>
        </Button>
      </div>
      {number === undefined && line.unresolved && (
        <div className="flex flex-wrap items-center gap-2 pl-3">
          <p className="text-sm font-semibold">
            Nobody was sure about this line, so it counts for nothing.
          </p>
          <Button aria-label={"This line is right: " + words} onClick={onRight}>
            This line is right
          </Button>
        </div>
      )}
      {notes.map((note) => (
        <p key={String(note)} className="pl-3 text-sm font-semibold">
          {note}
        </p>
      ))}
      {open && (
        <div
          role="group"
          aria-label={"Details of " + words}
          data-details
          className="mb-3 grid gap-4 rounded-lg border border-line bg-soft p-3 md:p-4"
          onKeyDown={(e) => {
            // Enter in a box would save the recipe.
            if (e.key === "Enter" && e.target instanceof HTMLInputElement)
              e.preventDefault();
          }}
        >
          {children}
        </div>
      )}
    </>
  );
}
