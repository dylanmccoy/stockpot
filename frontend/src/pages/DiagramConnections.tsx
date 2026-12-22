import { useEffect, useRef, useState, type DragEvent } from "react";
import { Button, Dialog } from "../components";
import type { RecipeFormState } from "./RecipeForm";
import { canConnect, type DiagramSource } from "./diagramConnectionRules";
import styles from "./DiagramConnections.module.css";

type SourceRow = DiagramSource & { name: string };

export function DiagramConnections({
  state,
  onConnect,
}: {
  state: RecipeFormState;
  onConnect: (source: DiagramSource, target: string) => void;
}) {
  const [drag, setDrag] = useState<DiagramSource | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [pending, setPending] = useState<{
    source: DiagramSource;
    target: string;
  } | null>(null);
  const [message, setMessage] = useState("");
  const root = useRef<HTMLElement>(null);
  const focus = useRef<string | null>(null);
  const rows: SourceRow[] = [
    ...state.ingredients
      .filter((r) => r.item.trim())
      .map((r) => ({
        kind: "ingredient" as const,
        uid: r.uid,
        name: `Ingredient ${state.ingredients.indexOf(r) + 1} — ${r.item}`,
      })),
    ...state.steps.flatMap((s, i) =>
      s.text.trim() && s.action?.outputName.trim()
        ? [
            {
              kind: "result" as const,
              uid: s.uid,
              name: `Result from step ${i + 1} — ${s.action.outputName}`,
            },
          ]
        : [],
    ),
  ];
  const targets = state.steps.filter((s) => s.action);
  const nameOf = (s: DiagramSource) =>
    rows.find((r) => r.kind === s.kind && r.uid === s.uid)?.name ??
    "Unavailable input";
  const keyOf = (s: DiagramSource, target: string) =>
    JSON.stringify([s.kind, s.uid, target]);
  const stepName = (id: string) => {
    const index = state.steps.findIndex((s) => s.uid === id);
    const step = state.steps[index];
    return `Step ${index + 1} — ${step?.action?.label || step?.text || "Untitled action"}`;
  };
  useEffect(() => {
    if (!focus.current) return;
    const control = Array.from(
      root.current?.querySelectorAll<HTMLSelectElement>("select") ?? [],
    ).find((el) => el.dataset.connection === focus.current);
    if (control) {
      control.focus();
      focus.current = null;
    }
  }, [state, pending]);
  const end = () => {
    setDrag(null);
    setHover(null);
  };
  const apply = (source: DiagramSource, target: string) => {
    if (canConnect(state, source, target)) {
      focus.current = keyOf(source, target);
      onConnect(source, target);
      setMessage(
        `${source.fromStep ? "Moved" : "Connected"} ${nameOf(source)} to ${stepName(target)}.`,
      );
    }
    setPending(null);
    end();
  };
  const connect = (source: DiagramSource, target: string) => {
    if (!canConnect(state, source, target)) return;
    end();
    if (source.fromStep) setPending({ source, target });
    else apply(source, target);
  };
  const start = (event: DragEvent, source: DiagramSource) => {
    event.dataTransfer.setData("text/plain", nameOf(source));
    event.dataTransfer.effectAllowed = source.fromStep ? "move" : "copy";
    setDrag(source);
    setMessage("");
  };
  const oldStep = state.steps.find((s) => s.uid === pending?.source.fromStep);
  return (
    <section
      ref={root}
      className={styles.diagram}
      aria-label="Visual connection editor"
    >
      <h3>Engineering connection table</h3>
      <p>
        Drag an input onto an action cell to connect it. Drag a connected cell
        to move it. Use the menus for keyboard editing.
      </p>
      <div className={styles.scroll}>
        <table>
          <caption>Inputs and actions</caption>
          <thead>
            <tr>
              <th scope="col">Input</th>
              {targets.map((t) => (
                <th scope="col" key={t.uid}>
                  {stepName(t.uid)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.kind + row.uid}>
                <th
                  scope="row"
                  draggable
                  onDragStart={(e) => start(e, row)}
                  onDragEnd={end}
                >
                  {row.name}
                  <label>
                    <span>Connect to action</span>
                    <select
                      aria-label={`Connect ${row.name} to action`}
                      value=""
                      onChange={(e) => connect(row, e.target.value)}
                    >
                      <option value="">Choose action…</option>
                      {targets
                        .filter((t) => canConnect(state, row, t.uid))
                        .map((t) => (
                          <option key={t.uid} value={t.uid}>
                            {stepName(t.uid)}
                          </option>
                        ))}
                    </select>
                  </label>
                </th>
                {targets.map((target) => {
                  const linked = (
                    row.kind === "ingredient"
                      ? target.action?.ingredientUids
                      : target.action?.inputStepUids
                  )?.includes(row.uid);
                  const link = { ...row, fromStep: target.uid };
                  const valid =
                    !!drag &&
                    drag.kind === row.kind &&
                    drag.uid === row.uid &&
                    canConnect(state, drag, target.uid);
                  const cellKey = keyOf(row, target.uid);
                  return (
                    <td
                      key={target.uid}
                      className={`${valid ? styles.valid : ""} ${valid && hover === cellKey ? styles.hover : ""}`}
                      onDragOver={(e) => {
                        if (valid) {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = drag?.fromStep
                            ? "move"
                            : "copy";
                          setHover(cellKey);
                        }
                      }}
                      onDragLeave={(e) => {
                        if (
                          !e.currentTarget.contains(
                            e.relatedTarget as Node | null,
                          )
                        )
                          setHover(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (valid && drag) connect(drag, target.uid);
                      }}
                      draggable={linked || false}
                      onDragStart={(e) => {
                        if (linked) start(e, link);
                      }}
                      onDragEnd={end}
                    >
                      {linked ? (
                        <>
                          <span>Connected</span>
                          <label>
                            <span>Move connection</span>
                            <select
                              data-connection={cellKey}
                              aria-label={`Move ${row.name} from step ${state.steps.indexOf(target) + 1}`}
                              value=""
                              onChange={(e) => connect(link, e.target.value)}
                            >
                              <option value="">Move to action…</option>
                              {targets
                                .filter((t) => canConnect(state, link, t.uid))
                                .map((t) => (
                                  <option key={t.uid} value={t.uid}>
                                    {stepName(t.uid)}
                                  </option>
                                ))}
                            </select>
                          </label>
                        </>
                      ) : valid ? (
                        <span>
                          {hover === cellKey
                            ? `Preview: ${drag?.fromStep ? "move from " + stepName(drag.fromStep) : "connect " + nameOf(drag!)} to ${stepName(target.uid)}`
                            : "Valid target"}
                        </span>
                      ) : (
                        <span aria-label="No connection">—</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <p>Add ingredients or name an action result first.</p>}
      {!targets.length && (
        <p>Add action details to a step to make it a connection target.</p>
      )}
      <p role="status">{message}</p>
      <Dialog
        open={!!pending}
        onClose={() => setPending(null)}
        title="Review moved connection"
        footer={
          <>
            <Button variant="ghost" onClick={() => setPending(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => pending && apply(pending.source, pending.target)}
            >
              Move connection
            </Button>
          </>
        }
      >
        {pending && (
          <>
            <p>
              Move {nameOf(pending.source)} from{" "}
              {stepName(pending.source.fromStep!)} to {stepName(pending.target)}
              .
            </p>
            <p>Original instruction {oldStep?.text}</p>
            <p>
              Review both instructions after moving this link. Inline references
              to the input in the original instruction will be removed.
            </p>
          </>
        )}
      </Dialog>
    </section>
  );
}
