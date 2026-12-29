import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Document, Recipe } from "./api";
import { factsText, groupTitle, keepingWords } from "./recipeDocument";
import { ComponentLinks } from "./ComponentLinks";
import { DiagramConnections } from "./DiagramConnections";
import { LayoutDiscards } from "./DiagramLayout";
import {
  FACTS,
  problemOf,
  REASON,
  type EditorDraft,
  type LineField,
  type Problem,
} from "./editor/draft";
import { Lines, useLineKeys, type Place } from "./editor/Lines";
import { useReadLine } from "./editor/useReading";
import { EngineeringEditor } from "./EngineeringEditor";
import { useMode } from "./mode";
import { Points } from "./Points";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { Input, Select } from "./parts/Field";
import { More } from "./parts/More";
import { Problem as Wrong } from "./parts/Section";

type Props = {
  /** The saved recipe being edited, or null for a new one. */
  recipe: Recipe | null;
  draft: EditorDraft;
  /** A newer saved revision the draft must be compared with. */
  latest: Recipe | null;
  /** The recipe that the draft was made from. */
  base: Document | null;
  busy: boolean;
  /** Whether the draft is kept in this tab. */
  stored: boolean;
  /** Why the last action did not work. */
  error: string;
  /** What the last save could not send. A new one for each press. */
  problem: Problem | null;
  /** Another way to save, beside why the last one was refused. */
  instead: ReactNode;
  /** Where the focus goes. A new one for each move. */
  place: Place | null;
  /** The group promotion control, which saves through the page. */
  promote: ReactNode;
  onChange: (change: Partial<EditorDraft>) => void;
  onRemove: (field: LineField, line: string) => void;
  onKeepDraft: () => void;
  onTakeSaved: () => void;
  onSave: () => void;
  onCancel: () => void;
};

const NUMBERS = [
  { field: "servings", label: "Servings" },
  { field: "total_minutes", label: "Total time (minutes)" },
] as const;

const at = (name: string, value: string) =>
  `[data-${name}=${JSON.stringify(value)}]`;
/** The selectors of a place, the best one first. */
function selectorsOf(place: Problem["at"] | Place): string[] {
  if (typeof place === "string") return [`[name=${place}]`];
  if ("paste" in place) return [at("paste", place.paste) + " textarea"];
  if ("add" in place) return [at("add", place.add)];
  if ("entry" in place) {
    const entry = at("entry", place.entry);
    return [entry + " [aria-invalid=true]", entry + " input"];
  }
  const line = at("line", place.line);
  return [
    ...("inDetails" in place && place.inDetails
      ? [line + " [data-details] [aria-invalid=true]"]
      : []),
    ...("part" in place && place.part
      ? [line + " " + at("part", place.part)]
      : []),
    line + " textarea",
  ];
}

export function RecipeEditor({
  recipe,
  draft,
  latest,
  base,
  busy,
  stored,
  error,
  problem: found,
  instead,
  place,
  promote,
  onChange,
  onRemove,
  onKeepDraft,
  onTakeSaved,
  onSave,
  onCancel,
}: Props) {
  const { dev } = useMode();
  const { document } = draft;
  const saved = recipe?.document ?? null;
  const readLine = useReadLine();
  const form = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const keyOf = useLineKeys(document.ingredients, document.steps);
  // It goes once it was put right, and does not turn into the next one while a cook types.
  const still = found && problemOf(draft, saved);
  const problem =
    still && JSON.stringify(still.at) === JSON.stringify(found.at)
      ? still
      : null;

  const [goTo, setGoTo] = useState<Problem["at"] | Place | null>(null);
  useLayoutEffect(() => {
    if (place) setGoTo(place);
  }, [place]);
  useLayoutEffect(() => {
    if (!found) return;
    const { at: where } = found;
    if (typeof where === "object" && "line" in where && where.inDetails)
      setOpen((keys) => new Set(keys).add(keyOf(where.line)));
    setGoTo(where);
  }, [found]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!goTo) return;
    setGoTo(null);
    for (const selector of selectorsOf(goTo)) {
      const target = form.current?.querySelector<HTMLElement>(selector);
      if (!target) continue;
      for (
        let box = target.parentElement?.closest("details");
        box;
        box = box.parentElement?.closest("details")
      )
        box.open = true;
      target.focus();
      return;
    }
  }, [goTo]);

  const setDocument = (next: Document) => onChange({ document: next });
  const wrongAt = (where: Problem["at"]) =>
    problem?.at === where ? problem.words : undefined;

  return (
    <form
      ref={form}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        // The tools of the diagram leave this to the browser. A field of theirs that belongs to
        // another form is no part of this one.
        const wrong = [...e.currentTarget.elements].find((each) =>
          each.matches(
            "[data-diagram-tools] :is(input,select,textarea):invalid",
          ),
        );
        if (wrong && !problemOf(draft, saved))
          (wrong as HTMLInputElement).reportValidity();
        else onSave();
      }}
    >
      <div
        data-top-bar
        className="sticky top-edge-top z-10 max-h-[60dvh] overflow-y-auto border-b border-line bg-page"
      >
        <div className="mx-auto grid max-w-page gap-2 px-4 py-2 md:px-6">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Button
              type="submit"
              look="main"
              disabled={!!latest}
              busy={busy && "Saving…"}
            >
              Save recipe
            </Button>
            {/* A save on its way cannot be taken back. */}
            <Button disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
            {(latest || stored) && (
              <p role="status" className="min-w-0 flex-1 basis-40 text-sm">
                {latest
                  ? "First choose below which recipe goes on. Then you can save."
                  : busy
                    ? "You can go on typing. This save cannot be cancelled."
                    : "Draft changes are stored in this tab until saved."}
              </p>
            )}
          </div>
          {!stored && (
            <Wrong>
              This tab cannot keep a copy. Your latest changes will be lost if
              you leave, reload or close this page.
            </Wrong>
          )}
          {error && (!found || problem) && (
            <Wrong>{problem?.words ?? error}</Wrong>
          )}
          {instead}
        </div>
      </div>
      <div className="mx-auto grid max-w-page gap-6 px-4 py-5 md:px-6 [&_:is(input,textarea,select,button,summary)]:scroll-mt-36 [&_:is(input,textarea,select,button,summary)]:scroll-mb-24">
        {latest && (
          <Latest
            recipe={latest}
            keeping={base ? keepingWords(document, latest.document, base) : []}
            onKeepDraft={onKeepDraft}
            onTakeSaved={onTakeSaved}
          />
        )}
        <div className="grid items-start gap-4 md:grid-cols-5">
          <Input
            label="Title"
            name="title"
            className="md:col-span-3"
            maxLength={300}
            value={document.title}
            error={wrongAt("title")}
            onChange={(e) =>
              setDocument({ ...document, title: e.target.value })
            }
          />
          {NUMBERS.map(({ field, label }) => (
            <Input
              key={field}
              label={label}
              name={field}
              type="number"
              inputMode="numeric"
              min={1}
              max={FACTS[field][0]}
              step={1}
              value={
                Number.isNaN(document[field]) ? "" : (document[field] ?? "")
              }
              error={wrongAt(field) && FACTS[field][1]}
              onChange={(e) =>
                setDocument({
                  ...document,
                  // Letters in it are no number, and leaving them out would lose them unseen.
                  [field]: e.target.validity.badInput
                    ? NaN
                    : e.target.value === ""
                      ? null
                      : Number(e.target.value),
                })
              }
              // Scrolling the page would otherwise change the number.
              onWheel={(e) => e.currentTarget.blur()}
            />
          ))}
        </div>
        <div className="grid items-start gap-6 md:grid-cols-5">
          {(["ingredients", "steps"] as const).map((field) => (
            <Lines
              key={field}
              field={field}
              draft={draft}
              saved={saved}
              readLine={readLine}
              tried={!!found}
              problem={problem}
              open={open}
              keyOf={keyOf}
              onToggle={(key) => {
                const next = new Set(open);
                if (!next.delete(key)) next.add(key);
                setOpen(next);
              }}
              onChange={onChange}
              onRemove={(line) => onRemove(field, line)}
              onFocus={setGoTo}
            />
          ))}
        </div>
        <ComponentLinks
          key={recipe?.id ?? "new"}
          document={document}
          recipeId={recipe?.id}
          onChange={setDocument}
          withActions={dev}
          wrong={
            typeof problem?.at === "object" && "entry" in problem.at
              ? problem.at.entry
              : undefined
          }
        />
        {recipe && (
          <LayoutDiscards
            key={"layouts:" + recipe.id}
            recipeId={recipe.id}
            document={document}
          />
        )}
        {/* The draft keeps the diagram whole, also while its tools are hidden. */}
        {dev && (
          <div data-diagram-tools className="grid gap-6">
            <DiagramConnections
              document={document}
              saved={recipe?.document}
              onChange={setDocument}
            />
            <EngineeringEditor document={document} onChange={setDocument} />
            {promote}
          </div>
        )}
        <More title="More about this recipe">
          <Select
            label="Source measurement convention"
            hint="Which cups and spoons the recipe means."
            value={document.convention ?? ""}
            onChange={(e) =>
              setDocument({
                ...document,
                convention: (e.target.value || null) as Document["convention"],
              })
            }
          >
            <option value="">Unknown</option>
            <option value="us_customary">US customary</option>
            <option value="metric">Metric</option>
            <option value="uk">UK imperial</option>
          </Select>
          <Input
            label="Revision reason (optional)"
            name="reason"
            maxLength={REASON}
            error={wrongAt("reason")}
            hint="Why you change it. The history of the recipe shows it."
            value={draft.reason}
            onChange={(e) => onChange({ reason: e.target.value })}
          />
        </More>
      </div>
    </form>
  );
}

/** Someone else saved first, so the cook picks which recipe goes on. */
function Latest({
  recipe: { document },
  keeping,
  onKeepDraft,
  onTakeSaved,
}: {
  recipe: Recipe;
  /** What happens to the parts that this card does not show if the draft is kept. */
  keeping: string[];
  onKeepDraft: () => void;
  onTakeSaved: () => void;
}) {
  const list = (field: LineField) =>
    document[field].map((line) => {
      const section = groupTitle(document, field, line);
      return (
        <li key={line.id}>
          {section && <strong>{section} · </strong>}
          {line.text}
        </li>
      );
    });
  return (
    <Card
      role="region"
      aria-label="Latest saved revision"
      tone="notice"
      className="grid gap-3 p-4"
    >
      <h2 className="text-xl font-bold">
        This recipe was saved somewhere else meanwhile
      </h2>
      <p>
        If you keep your draft, all of your ingredients and steps take the place
        of those shown here. If you use the saved recipe, your draft goes.
      </p>
      {keeping.length > 0 && (
        <div>
          <p>If you keep your draft, also:</p>
          <Points label="If you keep your draft">
            {keeping.map((words) => (
              <li key={words}>{words}</li>
            ))}
          </Points>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button look="main" onClick={onKeepDraft}>
          Keep my draft against this revision
        </Button>
        <Button onClick={onTakeSaved}>Use the saved recipe</Button>
      </div>
      <p className="font-bold">{document.title}</p>
      <p>{factsText(document)}</p>
      <div className="grid items-start gap-4 md:grid-cols-5">
        <div className="md:col-span-2">
          <h3 className="font-bold">Ingredients</h3>
          <ul className="list-disc pl-5">{list("ingredients")}</ul>
        </div>
        <div className="md:col-span-3">
          <h3 className="font-bold">Steps</h3>
          <ol className="list-decimal pl-5">{list("steps")}</ol>
        </div>
      </div>
    </Card>
  );
}
