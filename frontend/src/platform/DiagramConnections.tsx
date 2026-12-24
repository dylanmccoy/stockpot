import { useEffect, useRef, useState, type DragEvent } from "react";
import type { Document, EngineeringAction, EngineeringInput } from "./api";
import {
  actionName,
  amountText,
  applyConnection,
  checkConnection,
  exists,
  graphProblems,
  sourceName,
  type ConnectionEdit,
} from "./connections";
import { layoutGraph } from "./diagram";
import "./DiagramConnections.css";

const DRAG_TYPE = "application/x-stockpot-connection";

/** What the reader picked. An absent `replace` means "the first missing input, if any". */
type Choice = {
  source: string;
  target: string;
  replace?: number;
  amount: string;
  rest: boolean;
};
const NONE: Choice = { source: "", target: "", amount: "", rest: false };

type Source = {
  key: string;
  label: string;
  edit: Omit<ConnectionEdit, "target">;
  input: EngineeringInput;
};

/** Every ingredient and result as a new link, and every existing link as a move. */
function sourcesOf(doc: Document): Source[] {
  const actions = doc.engineering!.actions;
  const fresh = [
    ...doc.ingredients
      .filter((l) => l.id)
      .map((l) => ({ source: "ingredient" as const, source_id: l.id! })),
    ...actions.flatMap((a) =>
      a.outputs.map((o) => ({ source: "output" as const, source_id: o.id })),
    ),
  ].map((input) => ({
    key: `new:${input.source}:${input.source_id}`,
    label: sourceName(doc, input),
    edit: input,
    input,
  }));
  const moves = actions.flatMap((a) =>
    a.inputs.flatMap((input, position) =>
      exists(doc, input)
        ? [
            {
              key: `move:${a.id}:${position}`,
              label: `Move ${sourceName(doc, input)} from ${actionName(doc, a.id)}`,
              edit: {
                source: input.source,
                source_id: input.source_id,
                replace: { action: a.id, position },
              },
              input,
            },
          ]
        : [],
    ),
  );
  return [...fresh, ...moves];
}

export function DiagramConnections({
  document: doc,
  saved,
  onChange,
}: {
  document: Document;
  saved?: Document;
  onChange: (doc: Document) => void;
}) {
  const [choice, setChoice] = useState(NONE);
  const [applied, setApplied] = useState(false);
  const [dropped, setDropped] = useState(false);
  const [dragged, setDragged] = useState("");
  const dragTimer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(dragTimer.current), []);
  const graph = doc.engineering;
  // Any other graph edit makes an open preview stale. A title edit does not.
  const [seen, setSeen] = useState(graph);
  if (seen !== graph) {
    setSeen(graph);
    setChoice(NONE);
  }
  const sourceSelect = useRef<HTMLSelectElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!dropped) return;
    preview.current?.focus();
    setDropped(false);
  }, [dropped]);
  if (!graph) return null;

  const sources = sourcesOf(doc);
  const source = sources.find((s) => s.key === choice.source);
  const target = graph.actions.find((a) => a.id === choice.target);
  const moving = !!source?.edit.replace;
  // While dragging, the cards answer for the dragged source, not the selected one.
  const hovering = sources.find((s) => s.key === dragged);
  const marked = hovering ?? source;

  /** The edit for one target. A missing input there is offered for replacement first. */
  function editFor(picked: Source, action: EngineeringAction, form: Choice) {
    const moving = !!picked.edit.replace;
    const missing = moving
      ? []
      : action.inputs.flatMap((input, n) => (exists(doc, input) ? [] : [n]));
    const position =
      form.target === action.id && form.replace !== undefined
        ? form.replace
        : (missing[0] ?? -1);
    const edit: ConnectionEdit = { ...picked.edit, target: action.id };
    if (missing.includes(position))
      edit.replace = { action: action.id, position };
    else if (!moving && (form.rest || form.amount.trim()))
      edit.allocation = form.rest
        ? { remainder: true }
        : { quantity: form.amount.trim() };
    return { edit, missing };
  }

  const open = source && target ? editFor(source, target, choice) : null;
  const check = open && checkConnection(doc, open.edit);
  const problems = graphProblems(doc, saved);
  const ingredientIds = doc.ingredients.flatMap((l) => (l.id ? [l.id] : []));
  const columns: string[][] = [];
  for (const span of layoutGraph(graph, ingredientIds).actions)
    (columns[span.column] ??= []).push(...span.actionIds);

  function choose(patch: Partial<Choice>) {
    setApplied(false);
    setChoice((current) => ({ ...current, ...patch }));
  }
  function cancel() {
    setChoice(NONE);
    sourceSelect.current?.focus();
  }
  function apply() {
    if (!open || checkConnection(doc, open.edit).refusal) return;
    onChange(applyConnection(doc, open.edit));
    setApplied(true);
    cancel();
  }
  function stopDrag() {
    window.clearTimeout(dragTimer.current);
    setDragged("");
  }
  const drag = (key: string) => ({
    draggable: true,
    onDragStart: (event: DragEvent) => {
      event.stopPropagation();
      event.dataTransfer.setData(DRAG_TYPE, key);
      event.dataTransfer.effectAllowed = "move";
      // Chrome cancels a drag whose dragstart changes the page under it.
      dragTimer.current = window.setTimeout(() => setDragged(key));
    },
    onDragEnd: stopDrag,
  });

  const inputName = (input: EngineeringInput) => {
    const amount = amountText(doc, input);
    return sourceName(doc, input) + (amount && ` (${amount})`);
  };

  function previewLines() {
    const { edit } = open!;
    const after = applyConnection(doc, edit);
    const old =
      edit.replace &&
      graph!.actions.find((a) => a.id === edit.replace!.action)!.inputs[
        edit.replace.position
      ];
    const added = after
      .engineering!.actions.find((a) => a.id === edit.target)!
      .inputs.find(
        (i) => i.source === edit.source && i.source_id === edit.source_id,
      )!;
    const from =
      old && graph!.actions.find((a) => a.id === edit.replace!.action)!;
    const step = from && doc.steps.findIndex((s) => s.id === from.step_id);
    const marker = old?.reference && "[" + old.reference + "]";
    const left =
      !added.reference ||
      from?.step_id !==
        graph!.actions.find((a) => a.id === edit.target)!.step_id;
    return (
      <>
        {old && (
          <p>
            Removes: {sourceName(doc, old)} → {actionName(doc, from!.id)}
          </p>
        )}
        <p>
          Adds: {inputName(added)} → {actionName(doc, edit.target)}
        </p>
        {marker &&
          left &&
          step! >= 0 &&
          doc.steps[step!].text.includes(marker) && (
            <p>
              Step {step! + 1} still mentions {marker}. Its wording is
              unchanged.
            </p>
          )}
      </>
    );
  }

  return (
    <section
      aria-label="Edit connections"
      className="diagram-connections"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || (!choice.source && !choice.target))
          return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }}
    >
      <h3>Edit connections</h3>
      <p>
        Choose a source and a target, or drag a source onto an action. Nothing
        changes until you apply it.
      </p>
      {(doc.ingredients.some((l) => !l.id) || doc.steps.some((l) => !l.id)) && (
        <p>
          New lines appear here after you choose “Identify new lines for
          linking”.
        </p>
      )}
      {problems.length > 0 && (
        <ul aria-label="Connection problems">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <label htmlFor="connection-source">Connection source</label>
      <select
        id="connection-source"
        ref={sourceSelect}
        value={source?.key ?? ""}
        onChange={(e) =>
          choose({
            source: e.target.value,
            replace: undefined,
            amount: "",
            rest: false,
          })
        }
      >
        <option value="">Select source</option>
        {sources.map((s) => (
          <option key={s.key} value={s.key}>
            {s.label}
          </option>
        ))}
      </select>
      <label htmlFor="connection-target">Connection target</label>
      <select
        id="connection-target"
        value={target?.id ?? ""}
        onChange={(e) => choose({ target: e.target.value, replace: undefined })}
      >
        <option value="">Select action</option>
        {graph.actions.map((a) => (
          <option key={a.id} value={a.id}>
            {actionName(doc, a.id)}
          </option>
        ))}
      </select>
      {open && !moving && open.missing.length > 0 && (
        <>
          <label htmlFor="connection-replace">Missing input</label>
          <select
            id="connection-replace"
            value={open.edit.replace?.position ?? -1}
            onChange={(e) => choose({ replace: Number(e.target.value) })}
          >
            {open.missing.map((n) => (
              <option key={n} value={n}>
                Replace missing input {n + 1}
              </option>
            ))}
            <option value={-1}>Add as a new link</option>
          </select>
        </>
      )}
      {open && !open.edit.replace && (
        <>
          <label htmlFor="connection-amount">
            Connection amount (optional)
          </label>
          <input
            id="connection-amount"
            value={choice.amount}
            disabled={choice.rest}
            onChange={(e) => choose({ amount: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.preventDefault();
            }}
          />
          <label>
            <input
              type="checkbox"
              checked={choice.rest}
              onChange={(e) => choose({ rest: e.target.checked })}
            />{" "}
            Connect the rest
          </label>
        </>
      )}
      {open && (
        <div
          className="connection-preview"
          ref={preview}
          tabIndex={-1}
          role="group"
          aria-label="Proposed connection"
        >
          {check!.refusal ? (
            <p role="alert">{check!.refusal}</p>
          ) : (
            <>
              {previewLines()}
              {check!.warnings.map((w) => (
                <p key={w}>Warning: {w}</p>
              ))}
              <button type="button" onClick={apply}>
                Apply connection
              </button>
            </>
          )}
          <button type="button" onClick={cancel}>
            Cancel connection
          </button>
        </div>
      )}
      <p role="status">
        {applied
          ? "Connection applied to the draft. Save the recipe to keep it."
          : ""}
      </p>
      <ul className="connection-sources" aria-label="Draggable sources">
        {sources
          .filter((s) => !s.edit.replace)
          .map((s) => (
            <li key={s.key} {...drag(s.key)}>
              {s.label}
            </li>
          ))}
      </ul>
      <div className="connection-columns">
        {columns.map((ids, column) => (
          <div className="connection-column" key={column}>
            {ids.map((id) => {
              const action = graph.actions.find((a) => a.id === id)!;
              const name = actionName(doc, id);
              const verdict =
                marked &&
                checkConnection(
                  doc,
                  editFor(marked, action, hovering ? NONE : choice).edit,
                );
              return (
                <div
                  key={id}
                  role="group"
                  aria-label={name}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes(DRAG_TYPE))
                      e.preventDefault();
                  }}
                  onDrop={(e) => {
                    const key = e.dataTransfer.getData(DRAG_TYPE);
                    if (!sources.some((s) => s.key === key)) return;
                    e.preventDefault();
                    stopDrag();
                    choose({
                      source: key,
                      target: id,
                      replace: undefined,
                      amount: "",
                      rest: false,
                    });
                    setDropped(true);
                  }}
                  className={
                    "connection-card" +
                    (verdict?.refusal ? " refused" : "") +
                    (target?.id === id ? " chosen" : "")
                  }
                >
                  <strong>{name}</strong>
                  <ul>
                    {action.inputs.map((input, position) => (
                      <li
                        key={position}
                        {...(exists(doc, input)
                          ? drag(`move:${id}:${position}`)
                          : {})}
                      >
                        {inputName(input)}
                      </li>
                    ))}
                  </ul>
                  {verdict && (
                    <p>
                      {verdict.refusal
                        ? "Cannot connect: " + verdict.refusal
                        : "Can connect"}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
}
