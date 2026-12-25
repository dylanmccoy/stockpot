/**
 * Keyboard and touch controls for a reader's own row order and stage widths, and
 * the editor's preview of the placements a draft would leave out.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Document } from "./api";
import {
  automaticRows,
  branches,
  MAX_WIDTH,
  MIN_WIDTH,
  missingPlacements,
  moveBranch,
  moveRow,
  rowName,
  type Direction,
  type Dropped,
} from "./placements";
import {
  layoutPath,
  type DiagramLayoutState,
  type StoredLayout,
} from "./useDiagramLayout";
import { usePanelRequest } from "./usePanelRequest";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { Input } from "./parts/Field";
import { Problem } from "./parts/Section";

function placement(dropped: Dropped, name: string) {
  const parts = [
    dropped.kinds.includes("row") && "row position",
    dropped.kinds.includes("width") && "phase width",
  ].filter(Boolean);
  return (
    `${name} · ${parts.join(" and ")}` +
    (dropped.reason ? ` (${dropped.reason})` : "")
  );
}

const droppedText = (layout: DiagramLayoutState) =>
  "Not used in this version: " +
  layout.dropped.map((d) => placement(d, d.name)).join("; ") +
  ". Your next layout save removes them.";

/** What the reader should know whether or not the panel is open. */
export function LayoutNotice({ layout }: { layout: DiagramLayoutState }) {
  const lines = [
    layout.unsaved &&
      "Layout changes are not saved. Reload restores your saved layout.",
    layout.dropped.length > 0 && droppedText(layout),
  ].filter(Boolean);
  return (
    <>
      {layout.status === "failed" && (
        <div data-ui className="flex flex-wrap items-center gap-3">
          <Problem>
            Your saved layout could not load, so the automatic layout is shown.
          </Problem>
          <Button onClick={layout.reload}>Retry layout load</Button>
        </div>
      )}
      {lines.length > 0 && (
        <p data-ui role="status">
          {lines.join(" ")}
        </p>
      )}
    </>
  );
}

/** What to do when someone else changed the layout or the recipe, beside the controls or alone. */
export function LayoutConflict({
  layout,
  onRecipeRefresh,
}: {
  layout: DiagramLayoutState;
  onRecipeRefresh?: () => void;
}) {
  if (layout.conflict === "layout")
    return (
      <div role="alert" className="grid justify-items-start gap-2">
        <p>Your layout was saved elsewhere. Your arrangement is kept here.</p>
        <Button onClick={() => void layout.loadSaved()}>
          Load the saved layout
        </Button>
        <Button disabled={layout.busy} onClick={layout.save}>
          Save mine instead
        </Button>
      </div>
    );
  if (layout.conflict === "recipe")
    return (
      <div role="alert" className="grid justify-items-start gap-2">
        <p>
          This recipe changed. Your arrangement is kept. Reload the recipe, then
          save again.
        </p>
        <Button onClick={onRecipeRefresh}>Reload recipe</Button>
      </div>
    );
  return null;
}

function WidthField({
  stage,
  width,
  layout,
}: {
  stage: number;
  width: number | undefined;
  layout: DiagramLayoutState;
}) {
  const shown = width === undefined ? "" : String(width);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);

  function apply(input: HTMLInputElement) {
    const typed = input.value.trim();
    const value = typed === "" ? null : Number(typed);
    const refused =
      input.validity.badInput ||
      (value !== null &&
        (!Number.isInteger(value) || value < MIN_WIDTH || value > MAX_WIDTH));
    if (refused) {
      layout.refuse(
        `Phase ${stage + 1} stays ${width === undefined ? "automatic" : "at " + width}. ` +
          `Enter a whole number from ${MIN_WIDTH} to ${MAX_WIDTH}.`,
      );
      // A rejected entry can read as empty, so write the field back directly.
      input.value = shown;
      setText(shown);
    } else if ((value ?? undefined) !== width) layout.setWidth(stage, value);
  }

  return (
    <Input
      label={`Phase ${stage + 1} width`}
      type="number"
      min={MIN_WIDTH}
      max={MAX_WIDTH}
      step={1}
      value={text}
      placeholder="Automatic"
      onChange={(e) => setText(e.target.value)}
      onBlur={(e) => apply(e.currentTarget)}
      onKeyDown={(e) => {
        if (e.key === "Enter") apply(e.currentTarget);
      }}
    />
  );
}

const ROW = "flex flex-wrap items-center gap-2";

export function DiagramLayout({
  document: doc,
  layout,
  onRecipeRefresh,
}: {
  document: Document;
  layout: DiagramLayoutState;
  onRecipeRefresh?: () => void;
}) {
  // Reordering can move the pressed button in the page, which drops its focus.
  const pressed = useRef<HTMLElement | null>(null);
  // Every press renders, so a refused move cannot leave its button waiting.
  const [, setPresses] = useState(0);
  useLayoutEffect(() => {
    pressed.current?.focus();
    pressed.current = null;
  });

  const rows = layout.rows.length ? layout.rows : automaticRows(doc);
  const lineNumber = (id: string) =>
    doc.ingredients.findIndex((l) => l.id === id) + 1;

  const movers = (name: string, move: (direction: Direction) => void) =>
    (["up", "down"] as const).map((direction) => (
      <Button
        key={direction}
        aria-label={`Move ${name} ${direction}`}
        onClick={(e) => {
          pressed.current = e.currentTarget;
          setPresses((n) => n + 1);
          move(direction);
        }}
      >
        {direction === "up" ? "Up" : "Down"}
      </Button>
    ));

  const unchanged = !layout.unsaved && !layout.dropped.length;
  const automatic = !layout.custom && !layout.unsaved;

  return (
    <Card role="region" aria-label="Arrange diagram" className="grid gap-3 p-4">
      <h3 className="text-lg font-bold">Arrange diagram</h3>
      {layout.status === "loading" && (
        <p role="status">
          Loading your saved layout. Adjusting is unavailable until it loads.
        </p>
      )}
      {layout.status === "failed" && (
        <p>Adjusting is unavailable until your saved layout loads.</p>
      )}
      {layout.status === "ready" && (
        <>
          <h4 className="font-bold">Ingredient rows</h4>
          <ol className="grid gap-2">
            {rows.map((id) => {
              const number = lineNumber(id);
              const name = number
                ? `${rowName(doc, id)} (ingredient ${number})`
                : `${rowName(doc, id)} row`;
              return (
                <li key={id} className={ROW}>
                  <span className="min-w-32 flex-1">{rowName(doc, id)}</span>
                  {movers(name, (direction) =>
                    layout.move(moveRow(doc, layout.rows, id, direction)),
                  )}
                </li>
              );
            })}
          </ol>
          <h4 className="font-bold">Branches</h4>
          <ul className="grid gap-2">
            {branches(doc, layout.rows).map((branch) => (
              <li key={branch.actionId} className={ROW}>
                <span className="min-w-32 flex-1">
                  {/* A lane of actions is named after itself. */}
                  {branch.rows.length === 1 &&
                  rowName(doc, branch.rows[0]) === branch.label
                    ? branch.label
                    : `${branch.label}: ${branch.rows.map((id) => rowName(doc, id)).join(", ")}`}
                </span>
                {movers(`branch ${branch.label}`, (direction) =>
                  layout.move(
                    moveBranch(doc, layout.rows, branch.actionId, direction),
                  ),
                )}
              </li>
            ))}
          </ul>
          <h4 className="font-bold">Phase widths</h4>
          <p>
            Whole rem from {MIN_WIDTH} to {MAX_WIDTH}. Leave blank for the
            automatic width. Widths apply to the table layout.
          </p>
          <div className="flex flex-wrap gap-3">
            {layout.stageWidths.map((width, stage) => (
              <div key={stage} className="w-36">
                <WidthField stage={stage} width={width} layout={layout} />
              </div>
            ))}
          </div>
          {layout.refusal && <Problem>{layout.refusal}</Problem>}
          {layout.dropped.length > 0 && <p>{droppedText(layout)}</p>}
          <LayoutConflict {...{ layout, onRecipeRefresh }} />
          <div className="flex flex-wrap gap-2">
            <Button disabled={layout.busy || unchanged} onClick={layout.save}>
              Save layout
            </Button>
            <Button disabled={!layout.unsaved} onClick={layout.discard}>
              Discard changes
            </Button>
            <Button disabled={layout.busy || automatic} onClick={layout.reset}>
              Reset to automatic
            </Button>
            {layout.canRetry && (
              <Button disabled={layout.busy} onClick={layout.retry}>
                Retry layout save
              </Button>
            )}
          </div>
          <p className="text-sm text-quiet">
            {[
              layout.busy && "Saving your layout…",
              unchanged && "No layout changes to save or discard.",
              automatic && "This layout is already automatic.",
            ]
              .filter(Boolean)
              .join(" ")}
          </p>
          {layout.message && <p role="status">{layout.message}</p>}
        </>
      )}
    </Card>
  );
}

/** In the editor: the saved placements that saving this draft would leave out. */
export function LayoutDiscards({
  recipeId,
  document: draft,
}: {
  recipeId: string;
  document: Document;
}) {
  const { read } = usePanelRequest();
  const [saved, setSaved] = useState<StoredLayout | null>(null);
  useEffect(() => {
    let current = true;
    read<StoredLayout>(layoutPath(recipeId)).then(
      (next) => {
        if (current) setSaved(next);
      },
      () => {
        /* The preview is advice, so a failed load says nothing. */
      },
    );
    return () => {
      current = false;
    };
  }, [recipeId, read]);

  const missing = saved ? missingPlacements(draft, saved) : [];
  if (!missing.length) return null;
  return (
    <p role="status">
      Saving this recipe leaves out these diagram placements:{" "}
      {missing
        .map((d) => placement(d, saved!.labels[d.id] ?? rowName(draft, d.id)))
        .join("; ")}
      .
    </p>
  );
}
