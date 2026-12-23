import { useRef } from "react";
import { Lines, type Line } from "./BundlePanel";
import { sliceCodePoints } from "./codePoints";

export const LINE_TASK = "measurement_spans";

/** Every field a line can name, in the words the ingredient screen uses. */
const FIELDS = {
  quantity: "Amount",
  unit: "Unit",
  size: "Size",
  food: "Food",
  preparation: "Preparation",
  equivalent: "Equivalent",
  yield: "Yield",
  other: "Other",
} as const;
type Field = keyof typeof FIELDS;
/** No scorer counts the others as read, so a person can only mark them unknown. */
const READABLE: Field[] = ["quantity", "unit", "size", "food", "preparation"];
/** These say what the words mean. Any other field is its own wording. */
const VALUED: Field[] = ["quantity", "unit"];

export type Part = {
  field: string;
  start: number;
  end: number;
  value: string | null;
};
export type RecordedPart = Part & { kind: string; reason: string | null };
export type LineAnswer = { terms: Part[]; abstain: string[] };
export type PageAnswer = { title: string; ingredients: Line[]; steps: Line[] };
export type Answer = LineAnswer | PageAnswer;

const fieldName = (field: string) => FIELDS[field as Field] ?? field;
const isLine = (answer: Answer): answer is LineAnswer => "terms" in answer;

// --- Reading one ------------------------------------------------------------------

/** The parts of one line, with the offsets that a file holds. They count characters, not UTF-16 units. */
export function Parts({
  parts,
  text,
}: {
  parts: Array<Part | RecordedPart>;
  text: string | null;
}) {
  if (parts.length === 0) return <p>No part was read.</p>;
  return (
    <ul>
      {parts.map((part, index) => (
        <li key={index}>
          {fieldName(part.field)}
          {text !== null &&
            ` “${sliceCodePoints(text, part.start, part.end)}”`}{" "}
          at {part.start}–{part.end}
          {part.value !== null && `, meaning ${part.value}`}
          {"kind" in part && `, kind ${part.kind}`}
          {"reason" in part && part.reason !== null && `, ${part.reason}`}
        </li>
      ))}
    </ul>
  );
}

export function AnswerView({
  answer,
  text,
}: {
  answer: Answer;
  text: string | null;
}) {
  if (isLine(answer))
    return (
      <>
        <Parts parts={answer.terms} text={text} />
        <p>
          Must stay unknown:{" "}
          {answer.abstain.map(fieldName).join(", ") || "nothing"}
        </p>
      </>
    );
  const { title, ingredients, steps } = answer;
  if (!title && ingredients.length + steps.length === 0)
    return <p>The right answer is that this page holds no recipe.</p>;
  return (
    <>
      <p>Title: {title || "None"}</p>
      <Lines title="Ingredients" lines={ingredients} />
      <Lines title="Steps" lines={steps} />
    </>
  );
}

// --- Editing one ------------------------------------------------------------------

type PartDraft = {
  key: number;
  field: string;
  words: string;
  /** Where the words start, if they appear more than once. */
  start: number;
  value: string;
};
type RowDraft = { key: number; text: string; group: string };
export type AnswerDraft =
  | { task: "line"; parts: PartDraft[]; abstain: string[] }
  | {
      task: "page";
      title: string;
      ingredients: RowDraft[];
      steps: RowDraft[];
    };

let lastKey = 0;
const nextKey = () => ++lastKey;

export function draftOf(answer: Answer, text: string | null): AnswerDraft {
  if (isLine(answer))
    return {
      task: "line",
      abstain: answer.abstain,
      parts: answer.terms.map(({ field, start, end, value }) => ({
        key: nextKey(),
        field,
        words: sliceCodePoints(text ?? "", start, end),
        start,
        value: value ?? "",
      })),
    };
  const rows = (lines: Line[]) =>
    lines.map((line) => ({
      key: nextKey(),
      text: line.text,
      group: line.group ?? "",
    }));
  return {
    task: "page",
    title: answer.title,
    ingredients: rows(answer.ingredients),
    steps: rows(answer.steps),
  };
}

/** Every place where these words start, counted in characters. */
function places(text: string, words: string) {
  const line = Array.from(text);
  const wanted = Array.from(words);
  if (wanted.length === 0) return [];
  return line.flatMap((_, at) =>
    wanted.every((character, offset) => line[at + offset] === character)
      ? [at]
      : [],
  );
}

/** Where a part is now. A place that no longer holds its words gives way to the first that does. */
function placed(part: PartDraft, text: string) {
  const found = places(text, part.words.trim());
  return found.includes(part.start) ? part.start : found[0];
}

/** Why this answer cannot be sent, or an empty text. The server checks the rest. */
export function draftProblem(draft: AnswerDraft, text: string): string {
  if (draft.task === "page") {
    const rows = [...draft.ingredients, ...draft.steps];
    return rows.some((row) => !row.text.trim())
      ? "Fill in or remove the empty lines of the answer."
      : "";
  }
  if (draft.parts.length + draft.abstain.length === 0)
    return "Name at least one part, or one that must stay unknown.";
  for (const [index, part] of draft.parts.entries()) {
    const name = `Part ${index + 1} (${fieldName(part.field)})`;
    if (!part.words.trim()) return `${name} needs words from the line.`;
    if (placed(part, text) === undefined)
      return `${name}: “${part.words.trim()}” is not in the line.`;
    if (VALUED.includes(part.field as Field) && !part.value.trim())
      return `${name} needs what it means.`;
  }
  return "";
}

/** The answer to send. Ask `draftProblem` first. */
export function answerOf(draft: AnswerDraft, text: string): Answer {
  if (draft.task === "page") {
    const lines = (rows: RowDraft[]) =>
      rows.map((row) => ({ text: row.text, group: row.group.trim() || null }));
    return {
      title: draft.title,
      ingredients: lines(draft.ingredients),
      steps: lines(draft.steps),
    };
  }
  return {
    terms: draft.parts.map((part) => {
      const start = placed(part, text) ?? 0;
      return {
        field: part.field,
        start,
        end: start + Array.from(part.words.trim()).length,
        value: VALUED.includes(part.field as Field) ? part.value.trim() : null,
      };
    }),
    abstain: draft.abstain,
  };
}

const changed = <T extends { key: number }>(
  rows: T[],
  key: number,
  change: Partial<T>,
) => rows.map((row) => (row.key === key ? { ...row, ...change } : row));

function LineEditor({
  draft,
  text,
  onChange,
}: {
  draft: Extract<AnswerDraft, { task: "line" }>;
  text: string;
  onChange: (draft: AnswerDraft) => void;
}) {
  const add = useRef<HTMLButtonElement>(null);
  const set = (key: number, change: Partial<PartDraft>) =>
    onChange({ ...draft, parts: changed(draft.parts, key, change) });
  return (
    <>
      {draft.parts.map((part, index) => {
        const name = `Part ${index + 1}`;
        const found = places(text, part.words.trim());
        return (
          <fieldset key={part.key}>
            <legend>
              {name}: {fieldName(part.field)}
            </legend>
            <label>
              {name} is the
              <select
                value={part.field}
                onChange={(e) => set(part.key, { field: e.target.value })}
              >
                {READABLE.map((field) => (
                  <option key={field} value={field}>
                    {FIELDS[field]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {name} words, as in the line
              <input
                value={part.words}
                onChange={(e) => set(part.key, { words: e.target.value })}
              />
            </label>
            {found.length > 1 && (
              <label>
                {name} appears {found.length} times. Use the one
                <select
                  value={placed(part, text)}
                  onChange={(e) =>
                    set(part.key, { start: Number(e.target.value) })
                  }
                >
                  {found.map((start) => (
                    <option key={start} value={start}>
                      after {start} characters
                    </option>
                  ))}
                </select>
              </label>
            )}
            {VALUED.includes(part.field as Field) && (
              <label>
                {name} means
                <input
                  value={part.value}
                  maxLength={200}
                  onChange={(e) => set(part.key, { value: e.target.value })}
                />
              </label>
            )}
            <button
              type="button"
              onClick={() => {
                onChange({
                  ...draft,
                  parts: draft.parts.filter((other) => other !== part),
                });
                add.current?.focus();
              }}
            >
              Remove {name.toLowerCase()}, {fieldName(part.field)}
            </button>
          </fieldset>
        );
      })}
      <button
        type="button"
        ref={add}
        onClick={() =>
          onChange({
            ...draft,
            parts: [
              ...draft.parts,
              { key: nextKey(), field: "food", words: "", start: 0, value: "" },
            ],
          })
        }
      >
        Add a part to the answer
      </button>
      <fieldset>
        <legend>Must stay unknown</legend>
        <p>The right answer admits that it cannot read these.</p>
        {(Object.keys(FIELDS) as Field[]).map((field) => (
          <label key={field}>
            <input
              type="checkbox"
              checked={draft.abstain.includes(field)}
              onChange={() =>
                onChange({
                  ...draft,
                  abstain: draft.abstain.includes(field)
                    ? draft.abstain.filter((other) => other !== field)
                    : [...draft.abstain, field],
                })
              }
            />
            {FIELDS[field]} must stay unknown
          </label>
        ))}
      </fieldset>
    </>
  );
}

function RowsEditor({
  kind,
  rows,
  onChange,
}: {
  kind: "ingredient" | "step";
  rows: RowDraft[];
  onChange: (rows: RowDraft[]) => void;
}) {
  const add = useRef<HTMLButtonElement>(null);
  const title = kind === "ingredient" ? "Ingredient" : "Step";
  return (
    <fieldset>
      <legend>{title}s of the answer</legend>
      {rows.map((row, index) => {
        const name = `${title} ${index + 1}`;
        return (
          <div key={row.key} className="challenge-row">
            <label>
              {name}
              <textarea
                rows={kind === "step" ? 2 : 1}
                value={row.text}
                onChange={(e) =>
                  onChange(changed(rows, row.key, { text: e.target.value }))
                }
              />
            </label>
            <label>
              Group of {name.toLowerCase()} (optional)
              <input
                value={row.group}
                onChange={(e) =>
                  onChange(changed(rows, row.key, { group: e.target.value }))
                }
              />
            </label>
            <button
              type="button"
              onClick={() => {
                onChange(rows.filter((other) => other !== row));
                add.current?.focus();
              }}
            >
              Remove {name.toLowerCase()}
            </button>
          </div>
        );
      })}
      <button
        type="button"
        ref={add}
        onClick={() =>
          onChange([...rows, { key: nextKey(), text: "", group: "" }])
        }
      >
        Add {kind === "ingredient" ? "an ingredient" : "a step"} to the answer
      </button>
    </fieldset>
  );
}

/** What the right answer is. It starts from a suggestion, and nothing is saved until the person sends it. */
export function AnswerEditor({
  draft,
  text,
  onChange,
}: {
  draft: AnswerDraft;
  text: string;
  onChange: (draft: AnswerDraft) => void;
}) {
  if (draft.task === "line")
    return <LineEditor draft={draft} text={text} onChange={onChange} />;
  return (
    <>
      <p>Leave everything empty if this page holds no recipe.</p>
      <label>
        Title of the answer
        <input
          value={draft.title}
          onChange={(e) => onChange({ ...draft, title: e.target.value })}
        />
      </label>
      <RowsEditor
        kind="ingredient"
        rows={draft.ingredients}
        onChange={(ingredients) => onChange({ ...draft, ingredients })}
      />
      <RowsEditor
        kind="step"
        rows={draft.steps}
        onChange={(steps) => onChange({ ...draft, steps })}
      />
    </>
  );
}
