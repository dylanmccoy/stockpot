import { useRef, type ReactNode } from "react";
import { IngredientReview } from "../IngredientReview";
import { groupTitle, type Document, type Line } from "../api";
import { Button } from "../parts/Button";
import { Input } from "../parts/Field";
import { amountOf } from "./amounts";
import { DoubtCheck, isTogether, ReasonCheck, type Ways } from "./Check";
import {
  closeBox,
  lineOf,
  moved,
  newLine,
  other,
  placeOf,
  toOtherList,
  without,
  wordsOf,
  type Field,
} from "./draft";
import { reasonOf, shortened } from "./words";

export const lineId = (id: string) => "line " + id;
export const addId = (field: Field) => "add " + field;
const HEADINGS = { ingredients: "Ingredients", steps: "Steps" };
const ONE = { ingredients: "an ingredient", steps: "a step" };

/** The words of a line, with the amount of an ingredient in bold. */
export function LineText({ field, text }: { field: Field; text: string }) {
  if (field === "steps") return <span className="wrap-anywhere">{text}</span>;
  const [amount, rest] = amountOf(text);
  return (
    <span className="wrap-anywhere">
      {amount && <b className="mr-2 font-bold text-accent">{amount}</b>}
      {rest}
    </span>
  );
}

const Number = ({ children }: { children: ReactNode }) => (
  <span
    aria-hidden="true"
    className="flex size-8 flex-none items-center justify-center self-start rounded-round bg-band text-sm font-bold"
  >
    {children}
  </span>
);

/** Ingredients or steps under the names of their sections, for reading only. */
export function PlainLines({
  document: doc,
  field,
  note,
}: {
  document: Document;
  field: Field;
  /** More about a line, such as what a technical tool knows of it. */
  note?: (line: Line) => ReactNode;
}) {
  return (
    <section className="grid content-start gap-2">
      <h2 className="text-xl font-bold">{HEADINGS[field]}</h2>
      {!doc[field].length && <p className="text-quiet">None.</p>}
      <ul className="grid">
        {doc[field].map((line, at) => (
          <li key={line.id ?? at}>
            <SectionName document={doc} field={field} at={at} />
            <p
              className={
                "flex min-h-11 items-center gap-3 py-1 " +
                (field === "steps" ? "text-lg" : "")
              }
            >
              {field === "steps" && <Number>{at + 1}</Number>}
              <LineText field={field} text={line.text} />
            </p>
            {note?.(line)}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The name of a section, before the first line in it. */
function SectionName({
  document: doc,
  field,
  at,
}: {
  document: Document;
  field: Field;
  at: number;
}) {
  const line = doc[field][at];
  const before = doc[field][at - 1];
  const title = groupTitle(doc, field, line);
  if ((before?.group ?? null) === (line.group ?? null)) return null;
  return title ? (
    <h3 className="px-2 pt-3 pb-1 font-bold wrap-anywhere">{title}</h3>
  ) : (
    // Without a name nothing else would say that the section above ends here.
    <hr className="my-3 border-line" />
  );
}

/** The box in which a line is changed, or lines are added. Each row becomes a line of its own. */
function LineBox({
  field,
  line,
  ways,
  dev,
  onDone,
}: {
  field: Field;
  /** Left out for new lines. */
  line?: Line;
  ways: Ways;
  dev: boolean;
  /** Puts the focus on the control with this ID, or on what comes next. */
  onDone: (id?: string) => void;
}) {
  const { draft, change, changeWithUndo, unread } = ways.review;
  const { document: doc } = draft!;
  const box = draft!.box!;
  const area = useRef<HTMLTextAreaElement>(null);
  const back = line ? lineId(line.id!) : addId(field);
  const at = line ? doc[field].findIndex(({ id }) => id === line.id) : 0;
  const type = (next: Partial<typeof box>) =>
    change((now) => (now.box ? { ...now, box: { ...now.box, ...next } } : now));
  const move = (step: 1 | -1) =>
    change((now) => ({
      ...now,
      document: moved(now.document, line!.id!, step),
    }));
  const alone = (step: 1 | -1) => !doc[field][at + step];
  return (
    <form
      className="grid gap-3 rounded-xl border border-edge bg-card p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (unread()) return;
        const done = closeBox(draft!);
        change(closeBox);
        onDone(!line || lineOf(done.document, line.id) ? back : undefined);
      }}
    >
      <div className="grid gap-1">
        <label htmlFor={"box " + box.at} className="font-semibold">
          {line
            ? field === "ingredients"
              ? "Ingredient"
              : "Step"
            : field === "ingredients"
              ? "New ingredients"
              : "New steps"}
        </label>
        <textarea
          ref={area}
          id={"box " + box.at}
          rows={Math.max(2, Math.min(8, box.text.split("\n").length + 1))}
          className="w-full rounded-lg border border-edge bg-card px-3 py-2 text-base font-normal text-ink"
          aria-describedby="box-help"
          value={box.text}
          onChange={(e) => type({ text: e.target.value })}
        />
        <p id="box-help" className="text-sm text-quiet">
          Each row becomes a line of its own.
        </p>
      </div>
      <Input
        label="Section (optional)"
        maxLength={300}
        value={box.section}
        onChange={(e) => type({ section: e.target.value })}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit">Done</Button>
        <Button
          onClick={() => {
            change((now) => ({ ...now, box: null }));
            onDone(back);
          }}
        >
          Cancel
        </Button>
      </div>
      {line && (
        <div className="flex flex-wrap">
          <Button
            look="link"
            onClick={() => {
              changeWithUndo("Removed: " + shortened(line.text), (now) => ({
                ...now,
                box: null,
                document: without(now.document, [line.id!]),
              }));
              onDone();
            }}
          >
            Remove
          </Button>
          <Button
            look="link"
            disabled={alone(-1)}
            focusableWhenDisabled
            onClick={() => move(-1)}
          >
            Move up
          </Button>
          <Button
            look="link"
            disabled={alone(1)}
            focusableWhenDisabled
            onClick={() => move(1)}
          >
            Move down
          </Button>
          <Button
            look="link"
            onClick={() => {
              changeWithUndo(
                `Moved to ${other(field)}: ${shortened(line.text)}`,
                (now) => toOtherList(now, line.id!),
              );
              onDone();
            }}
          >
            Move to {other(field)}
          </Button>
        </div>
      )}
      {dev && line && field === "ingredients" && (
        <div data-old>
          {box.text === line.text ? (
            <IngredientReview
              line={line}
              onApply={(interpretation) =>
                change((now) => ({
                  ...now,
                  document: {
                    ...now.document,
                    ingredients: now.document.ingredients.map((each) =>
                      each.id === line.id ? { ...each, interpretation } : each,
                    ),
                  },
                }))
              }
            />
          ) : (
            <p>Its reading shows again after Done.</p>
          )}
        </div>
      )}
    </form>
  );
}

/** One list of the recipe as it will be saved, with each thing to check under its line. */
export function EditedLines({
  field,
  ways,
  dev,
  focusOn,
}: {
  field: Field;
  ways: Ways;
  dev: boolean;
  focusOn: (id: string) => void;
}) {
  const { draft, view, found } = ways.review;
  const { document: doc, box } = draft!;
  const lines = doc[field];
  const reasons = found.reasons.filter(({ code }) => {
    const { place } = reasonOf(code, view);
    return place === "line" ? false : place === field;
  });
  const atLines = found.reasons.filter(
    ({ code }) => reasonOf(code, view).place === "line",
  );
  // The server named no line that is still here, so the reason stands above its list.
  const loose = atLines.filter(
    ({ code, lines }) =>
      !lines.length && field === (/step/.test(code) ? "steps" : "ingredients"),
  );
  const lacking = found.doubts
    .filter((doubt) => doubt.field === field && !doubt.line_id)
    .map((doubt) => ({
      doubt,
      at: placeOf(doubt, view.doubts, doc, view.document).at,
    }));
  const done = (id?: string) => id && focusOn(id);

  const missing = (at: number) =>
    lacking
      .filter((each) => each.at === at)
      .map(({ doubt }) => (
        <li key={doubt.id} className="py-1">
          <div className="rounded-xl border-2 border-dashed border-edge bg-notice">
            <p className="px-2 pt-2 text-sm font-bold">Not in the recipe yet</p>
            <p className="min-h-11 px-2 py-2">
              <LineText field={field} text={wordsOf(doubt)} />
            </p>
            <DoubtCheck doubt={doubt} ways={ways} />
          </div>
        </li>
      ));

  return (
    <section
      aria-labelledby={field + "-heading"}
      className="grid content-start gap-2"
    >
      <h2 id={field + "-heading"} className="px-2 text-xl font-bold">
        {HEADINGS[field]}
      </h2>
      {[...reasons, ...loose].map((reason) => (
        <div key={reason.code} className="rounded-xl bg-notice p-1">
          <ReasonCheck reason={reason} ways={ways} />
        </div>
      ))}
      <ul className="grid">
        {missing(0)}
        {lines.flatMap((line, at) => {
          const id = line.id!;
          const doubts = found.doubts.filter((each) => each.line_id === id);
          const about = atLines.filter((each) => each.lines.includes(id));
          const shown = about.filter(
            ({ code, lines }) => !isTogether(code) || lines[0] === id,
          );
          const along =
            about.length > shown.length ||
            found.doubts.some((each) => each.more_line_ids.includes(id));
          const checks = doubts.length + shown.length;
          return [
            <li key={id} className={checks || along ? "py-1" : ""}>
              <SectionName document={doc} field={field} at={at} />
              <div
                className={checks || along ? "rounded-xl bg-notice pb-1" : ""}
              >
                {box?.at === id ? (
                  <LineBox
                    field={field}
                    line={line}
                    ways={ways}
                    dev={dev}
                    onDone={done}
                  />
                ) : (
                  <button
                    type="button"
                    id={lineId(id)}
                    className={
                      "flex min-h-11 w-full items-center gap-3 rounded-lg px-2 text-left hover:bg-hover " +
                      (field === "steps" ? "py-2 text-lg" : "py-1")
                    }
                    onClick={() => ways.openBox(id)}
                  >
                    <span className="sr-only">
                      Edit {field === "steps" && "step " + (at + 1)}
                    </span>
                    {field === "steps" && <Number>{at + 1}</Number>}
                    <LineText field={field} text={line.text} />
                  </button>
                )}
                {doubts.map((doubt) => (
                  <DoubtCheck key={doubt.id} doubt={doubt} ways={ways} />
                ))}
                {shown.map((reason) => (
                  <ReasonCheck
                    key={reason.code}
                    reason={reason}
                    line={id}
                    ways={ways}
                  />
                ))}
                {along && (
                  <p className="px-2 pb-1 text-sm">
                    This line belongs to the question above.
                  </p>
                )}
              </div>
            </li>,
            ...missing(at + 1),
          ];
        })}
      </ul>
      {box?.at === newLine(field) ? (
        <LineBox field={field} ways={ways} dev={dev} onDone={done} />
      ) : (
        <Button
          id={addId(field)}
          className="justify-self-start"
          onClick={() => ways.openBox(newLine(field))}
        >
          Add {ONE[field]}
        </Button>
      )}
    </section>
  );
}
