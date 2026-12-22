/**
 * Keyboard and touch controls for a reader's own row order and stage widths, and
 * the editor's preview of the placements a draft would leave out.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { request, RequestError, type Document } from "./api";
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
import "./DiagramLayout.css";

function placement(dropped: Dropped, name: string) {
  const parts = [
    dropped.kinds.includes("row") && "row position",
    dropped.kinds.includes("width") && "stage width",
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
        <>
          <p role="alert">
            Your saved layout could not load, so the automatic layout is shown.
          </p>
          <button type="button" onClick={layout.reload}>
            Retry layout load
          </button>
        </>
      )}
      {lines.length > 0 && <p role="status">{lines.join(" ")}</p>}
    </>
  );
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
        `Stage ${stage + 1} stays ${width === undefined ? "automatic" : "at " + width}. ` +
          `Enter a whole number from ${MIN_WIDTH} to ${MAX_WIDTH}.`,
      );
      // A rejected entry can read as empty, so write the field back directly.
      input.value = shown;
      setText(shown);
    } else if ((value ?? undefined) !== width) layout.setWidth(stage, value);
  }

  return (
    <label>
      {`Stage ${stage + 1} width`}
      <input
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
    </label>
  );
}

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
      <button
        key={direction}
        type="button"
        aria-label={`Move ${name} ${direction}`}
        onClick={(e) => {
          pressed.current = e.currentTarget;
          setPresses((n) => n + 1);
          move(direction);
        }}
      >
        {direction === "up" ? "Up" : "Down"}
      </button>
    ));

  const unchanged = !layout.unsaved && !layout.dropped.length;
  const automatic = !layout.custom && !layout.unsaved;

  return (
    <section aria-label="Arrange diagram" className="diagram-layout">
      <h3>Arrange diagram</h3>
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
          <h4>Ingredient rows</h4>
          <ol>
            {rows.map((id) => {
              const number = lineNumber(id);
              const name = number
                ? `${rowName(doc, id)} (ingredient ${number})`
                : `${rowName(doc, id)} row`;
              return (
                <li key={id}>
                  <span>{rowName(doc, id)}</span>
                  {movers(name, (direction) =>
                    layout.move(moveRow(doc, layout.rows, id, direction)),
                  )}
                </li>
              );
            })}
          </ol>
          <h4>Branches</h4>
          <ul>
            {branches(doc, layout.rows).map((branch) => (
              <li key={branch.actionId}>
                <span>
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
          <h4>Stage widths</h4>
          <p>
            Whole rem from {MIN_WIDTH} to {MAX_WIDTH}. Leave blank for the
            automatic width. Widths apply to the table layout.
          </p>
          {layout.stageWidths.map((width, stage) => (
            <WidthField
              key={stage}
              stage={stage}
              width={width}
              layout={layout}
            />
          ))}
          {layout.refusal && <p role="alert">{layout.refusal}</p>}
          {layout.dropped.length > 0 && <p>{droppedText(layout)}</p>}
          {layout.conflict === "layout" && (
            <div role="alert">
              <p>
                Your layout was saved elsewhere. Your arrangement is kept here.
              </p>
              <button type="button" onClick={() => void layout.loadSaved()}>
                Load the saved layout
              </button>
              <button
                type="button"
                disabled={layout.busy}
                onClick={layout.save}
              >
                Save mine instead
              </button>
            </div>
          )}
          {layout.conflict === "recipe" && (
            <div role="alert">
              <p>
                This recipe changed. Your arrangement is kept. Reload the
                recipe, then save again.
              </p>
              <button type="button" onClick={onRecipeRefresh}>
                Reload recipe
              </button>
            </div>
          )}
          <div className="diagram-layout-actions">
            <button
              type="button"
              disabled={layout.busy || unchanged}
              onClick={layout.save}
            >
              Save layout
            </button>
            <button
              type="button"
              disabled={!layout.unsaved}
              onClick={layout.discard}
            >
              Discard changes
            </button>
            <button
              type="button"
              disabled={layout.busy || automatic}
              onClick={layout.reset}
            >
              Reset to automatic
            </button>
            {layout.canRetry && (
              <button
                type="button"
                disabled={layout.busy}
                onClick={layout.retry}
              >
                Retry layout save
              </button>
            )}
          </div>
          <p className="format-hint">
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
    </section>
  );
}

/** In the editor: the saved placements that saving this draft would leave out. */
export function LayoutDiscards({
  recipeId,
  document: draft,
  onUnauthorized,
}: {
  recipeId: string;
  document: Document;
  onUnauthorized: () => void;
}) {
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;
  const [saved, setSaved] = useState<StoredLayout | null>(null);
  useEffect(() => {
    let current = true;
    request<StoredLayout>(layoutPath(recipeId)).then(
      (next) => {
        if (current) setSaved(next);
      },
      (e: unknown) => {
        // The preview is advice, so only an ended session matters here.
        if (current && e instanceof RequestError && e.status === 401)
          unauthorized.current();
      },
    );
    return () => {
      current = false;
    };
  }, [recipeId]);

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
