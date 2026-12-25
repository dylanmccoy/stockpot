import { useEffect, useState, type ReactNode } from "react";
import type {
  Document,
  Engineering,
  EngineeringAction,
  EngineeringInput,
  Line,
} from "./api";
import { AmountBox } from "./AmountBox";
import { canMark } from "./connections";
import { unitIn } from "./EngineeringTable";
import { typedAmount } from "./readableAmount";

function ReferenceField({
  label,
  value,
  onCommit,
}: {
  label: string;
  value?: string;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value ?? "");
  useEffect(() => {
    setDraft(value ?? "");
  }, [value]);
  const commit = () => {
    if (draft !== (value ?? "")) onCommit(draft);
  };
  return (
    <label>
      {label}{" "}
      <input
        maxLength={12}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          // It would submit the recipe form before the reference is in the draft.
          e.preventDefault();
          commit();
        }}
      />
    </label>
  );
}

const temp = () => "temp:" + crypto.randomUUID();
const emptyGraph = (): Engineering => ({
  complete: false,
  totals: [],
  actions: [],
});

export type FieldWarning = {
  kind: string;
  field: string;
  subject: string;
  message: string;
};

export function EngineeringEditor({
  document: doc,
  onChange,
  flags = [],
}: {
  document: Document;
  onChange: (doc: Document) => void;
  flags?: FieldWarning[];
}) {
  const graph = doc.engineering;
  const flag = (field: string) =>
    flags
      .filter((w) => w.field === field)
      .map((w) => (
        <p className="conversion-flag" key={w.field + w.message}>
          Check: {w.message}
        </p>
      ));
  function update(next: Engineering) {
    onChange({
      ...doc,
      ingredients: doc.ingredients.map((line) => ({
        ...line,
        id: line.id ?? temp(),
      })),
      steps: doc.steps.map((line) => ({ ...line, id: line.id ?? temp() })),
      engineering: next,
    });
  }
  if (!graph)
    return (
      <button type="button" onClick={() => update(emptyGraph())}>
        Add engineering actions
      </button>
    );
  const sourceLabel = (source: string, id: string) =>
    source === "ingredient"
      ? (doc.ingredients.find((l) => l.id === id)?.text ?? "missing ingredient")
      : (graph.actions.flatMap((a) => a.outputs).find((o) => o.id === id)
          ?.label ?? "missing result");
  /** Returns false when the cook backs out of an edit that would break links. */
  function confirmBreaking(
    actions: EngineeringAction[],
    allocations: Array<[EngineeringAction, EngineeringInput]>,
    outputs: string[],
    links: string[] = [],
  ) {
    const parts = [
      actions.length && "actions: " + actions.map((a) => a.label).join(", "),
      allocations.length &&
        "allocations: " +
          allocations
            .map(
              ([a, i]) =>
                a.label +
                " · " +
                sourceLabel(i.source, i.source_id) +
                (i.remainder
                  ? " (remainder)"
                  : i.fraction
                    ? " (" + typedAmount(i.fraction) + " of total)"
                    : ""),
            )
            .join(", "),
      outputs.length && "outputs: " + outputs.join(", "),
      links.length && "linked recipes: " + links.join(", "),
    ].filter(Boolean);
    return (
      !parts.length ||
      window.confirm(
        "Affected " + parts.join("; ") + ". Keep as draft for repair?",
      )
    );
  }
  const usesOutput = (ids: string[], except?: string) =>
    graph.actions
      .filter((a) => a.id !== except)
      .flatMap((a) =>
        a.inputs
          .filter((i) => i.source === "output" && ids.includes(i.source_id))
          .map((i) => [a, i] as [EngineeringAction, EngineeringInput]),
      );
  const editAction = (id: string, edit: Partial<EngineeringAction>) =>
    update({
      ...graph,
      actions: graph.actions.map((a) => (a.id === id ? { ...a, ...edit } : a)),
    });
  const addInput = (
    a: EngineeringAction,
    source: EngineeringInput["source"],
    id: string,
  ) => {
    if (!id) return;
    editAction(a.id, { inputs: [...a.inputs, { source, source_id: id }] });
  };
  function renameReference(
    source: "ingredient" | "output",
    id: string,
    old: string | undefined,
    next: string,
  ) {
    const reference = next || undefined;
    const actions = graph!.actions.map((a) => ({
      ...a,
      inputs: a.inputs.map((i) =>
        i.source === source && i.source_id === id ? { ...i, reference } : i,
      ),
      outputs: a.outputs.map((o) =>
        source === "output" && o.id === id ? { ...o, reference } : o,
      ),
    }));
    const linkedSteps = new Set(
      graph!.actions
        .filter(
          (a) =>
            a.inputs.some((i) => i.source === source && i.source_id === id) ||
            (source === "output" && a.outputs.some((o) => o.id === id)),
        )
        .map((a) => a.step_id),
    );
    const steps = old
      ? doc.steps.map((l) =>
          linkedSteps.has(l.id ?? "")
            ? {
                ...l,
                text: l.text
                  .split("[" + old + "]")
                  .join(reference ? "[" + reference + "]" : ""),
              }
            : l,
        )
      : doc.steps;
    onChange({ ...doc, steps, engineering: { ...graph!, actions } });
  }
  const sources = [
    ...doc.ingredients
      .filter((l) => l.id)
      .map((l) => ({
        source: "ingredient" as const,
        id: l.id!,
        label: l.text,
      })),
    ...graph.actions.flatMap((a) =>
      a.outputs.map((o) => ({
        source: "output" as const,
        id: o.id,
        label: o.label,
      })),
    ),
  ];
  return (
    <fieldset className="engineering-editor">
      <legend>Engineering actions</legend>
      <label>
        <input
          type="checkbox"
          checked={graph.complete}
          onChange={(e) => update({ ...graph, complete: e.target.checked })}
        />{" "}
        Complete graph
      </label>
      <p>Link actions to prose steps. Drafts may retain unresolved links.</p>
      {(doc.ingredients.some((l) => !l.id) || doc.steps.some((l) => !l.id)) && (
        <button type="button" onClick={() => update(graph)}>
          Identify new lines for linking
        </button>
      )}
      <h4>Ingredient totals</h4>
      {graph.totals.map((total, i) => (
        <div key={i}>
          <label>
            Ingredient{" "}
            <select
              value={total.ingredient_id}
              onChange={(e) =>
                update({
                  ...graph,
                  totals: graph.totals.map((t, n) =>
                    n === i ? { ...t, ingredient_id: e.target.value } : t,
                  ),
                })
              }
            >
              <option value="">Select ingredient</option>
              {doc.ingredients.map((l) => (
                <option key={l.id} value={l.id ?? ""}>
                  {l.text}
                </option>
              ))}
            </select>
          </label>
          {(["quantity", "unit"] as const).map((field) => {
            const edit = (value: string) =>
              update({
                ...graph,
                totals: graph.totals.map((t, n) =>
                  n === i ? { ...t, [field]: value } : t,
                ),
              });
            return (
              <label key={field}>
                {field}
                {field === "quantity" ? (
                  <AmountBox
                    value={total.quantity}
                    unit={total.unit}
                    onEdit={edit}
                  />
                ) : (
                  <input
                    value={total[field]}
                    onChange={(e) => edit(e.target.value)}
                  />
                )}
              </label>
            );
          })}
          <button
            type="button"
            onClick={() => {
              const broken = graph.actions.flatMap((a) =>
                a.inputs
                  .filter(
                    (v) =>
                      v.source === "ingredient" &&
                      v.source_id === total.ingredient_id &&
                      (v.remainder || v.fraction),
                  )
                  .map((v) => [a, v] as [EngineeringAction, EngineeringInput]),
              );
              if (!confirmBreaking([], broken, [])) return;
              update({
                ...graph,
                complete: broken.length ? false : graph.complete,
                totals: graph.totals.filter((_, n) => n !== i),
              });
            }}
          >
            Remove total
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() =>
          update({
            ...graph,
            totals: [
              ...graph.totals,
              { ingredient_id: "", quantity: "0", unit: "g" },
            ],
          })
        }
      >
        Add total
      </button>
      {graph.actions.map((a) => (
        <fieldset
          key={a.id}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            try {
              const item = JSON.parse(
                e.dataTransfer.getData("application/x-stockpot-source"),
              ) as { source: EngineeringInput["source"]; id: string };
              if (
                sources.some(
                  (s) => s.source === item.source && s.id === item.id,
                )
              )
                addInput(a, item.source, item.id);
            } catch {
              /* Ignore unrelated drops. */
            }
          }}
        >
          <legend>{a.label || "Action"}</legend>
          <label>
            Prose step{" "}
            <select
              value={a.step_id}
              onChange={(e) => editAction(a.id, { step_id: e.target.value })}
            >
              <option value="">Select step</option>
              {doc.steps.map((l) => (
                <option key={l.id} value={l.id ?? ""}>
                  {l.text}
                </option>
              ))}
            </select>
          </label>
          {(
            [
              "label",
              "equipment",
              "temperature",
              "active_minutes",
              "passive_minutes",
              "cue",
            ] as const
          ).map((field) => {
            const edit = (value: string) =>
              editAction(a.id, { [field]: value || undefined });
            return (
              <label key={field}>
                {field.replace(/_/g, " ")}
                {field.endsWith("_minutes") ? (
                  <AmountBox value={a[field]} onEdit={edit} />
                ) : (
                  <input
                    value={a[field] ?? ""}
                    onChange={(e) => edit(e.target.value)}
                  />
                )}
              </label>
            );
          })}
          {flag("actions." + a.id + ".active_minutes")}
          {flag("actions." + a.id + ".passive_minutes")}
          <label>
            <input
              type="checkbox"
              checked={!!a.optional}
              onChange={(e) => editAction(a.id, { optional: e.target.checked })}
            />{" "}
            Optional action
          </label>
          <fieldset>
            <legend>Prerequisites</legend>
            {flag("actions." + a.id + ".prerequisites")}
            {a.prerequisites
              .filter((id) => !graph.actions.some((v) => v.id === id))
              .map((id) => (
                <button
                  type="button"
                  key={id}
                  onClick={() =>
                    editAction(a.id, {
                      prerequisites: a.prerequisites.filter((v) => v !== id),
                    })
                  }
                >
                  Remove missing prerequisite {id}
                </button>
              ))}
            {graph.actions
              .filter((other) => other.id !== a.id)
              .map((other) => (
                <label key={other.id}>
                  <input
                    type="checkbox"
                    checked={a.prerequisites.includes(other.id)}
                    onChange={(e) =>
                      editAction(a.id, {
                        prerequisites: e.target.checked
                          ? [...a.prerequisites, other.id]
                          : a.prerequisites.filter((id) => id !== other.id),
                      })
                    }
                  />
                  {other.label}
                </label>
              ))}
          </fieldset>
          <fieldset>
            <legend>Inputs</legend>
            {sources.map((s) => (
              <span
                key={s.source + s.id}
                draggable
                onDragStart={(e) =>
                  e.dataTransfer.setData(
                    "application/x-stockpot-source",
                    JSON.stringify(s),
                  )
                }
              >
                {s.label}{" "}
              </span>
            ))}
            <label>
              Add input{" "}
              <select
                value=""
                onChange={(e) => {
                  const s = sources[Number(e.target.value)];
                  if (s) addInput(a, s.source, s.id);
                }}
              >
                <option value="">Select source</option>
                {sources.map((s, i) => (
                  <option key={s.source + s.id} value={i}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            {a.inputs.map((input, i) => {
              const change = (patch: Partial<EngineeringInput>) =>
                editAction(a.id, {
                  inputs: a.inputs.map((v, n) =>
                    n === i ? { ...v, ...patch } : v,
                  ),
                });
              return (
                <div key={i}>
                  {flag("actions." + a.id + ".inputs." + i)}
                  <label>
                    Linked source{" "}
                    <select
                      value={input.source + ":" + input.source_id}
                      onChange={(e) => {
                        const next = sources.find(
                          (s) => s.source + ":" + s.id === e.target.value,
                        );
                        if (!next) return;
                        const source = {
                          source: next.source,
                          source_id: next.id,
                        };
                        const keep =
                          input.reference &&
                          canMark(doc, source, input.reference, input);
                        change({
                          ...source,
                          ...(keep ? {} : { reference: undefined }),
                        });
                      }}
                    >
                      {!sources.some(
                        (s) =>
                          s.source === input.source && s.id === input.source_id,
                      ) && (
                        <option value={input.source + ":" + input.source_id}>
                          Missing source
                        </option>
                      )}
                      {sources.map((s) => (
                        <option
                          key={s.source + s.id}
                          value={s.source + ":" + s.id}
                        >
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <span>
                    {sources.find(
                      (s) =>
                        s.source === input.source && s.id === input.source_id,
                    )?.label ?? "Missing source"}
                  </span>
                  <label>
                    Quantity{" "}
                    <AmountBox
                      value={input.quantity}
                      unit={unitIn(graph, input)}
                      disabled={!!input.remainder}
                      onEdit={(value) =>
                        change({
                          quantity: value || undefined,
                          fraction: undefined,
                        })
                      }
                    />
                  </label>
                  <label>
                    Fraction of total{" "}
                    <AmountBox
                      value={input.fraction}
                      disabled={!!input.remainder}
                      onEdit={(value) =>
                        change({
                          fraction: value || undefined,
                          quantity: undefined,
                        })
                      }
                    />
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={!!input.remainder}
                      onChange={(e) =>
                        change({
                          remainder: e.target.checked,
                          quantity: undefined,
                          fraction: undefined,
                        })
                      }
                    />{" "}
                    Remainder
                  </label>
                  <label>
                    Scaling{" "}
                    <select
                      value={input.scale_mode ?? "proportional"}
                      onChange={(e) =>
                        change({
                          scale_mode: e.target
                            .value as EngineeringInput["scale_mode"],
                        })
                      }
                    >
                      <option value="proportional">Proportional</option>
                      <option value="fixed">Fixed</option>
                      <option value="custom">Custom</option>
                    </select>
                  </label>
                  {input.scale_mode === "custom" && (
                    <label>
                      Factor{" "}
                      <AmountBox
                        value={input.custom_factor}
                        onEdit={(value) => change({ custom_factor: value })}
                      />
                    </label>
                  )}
                  <ReferenceField
                    label="Inline reference"
                    value={input.reference}
                    onCommit={(value) =>
                      renameReference(
                        input.source,
                        input.source_id,
                        input.reference,
                        value,
                      )
                    }
                  />
                  <button
                    type="button"
                    disabled={!input.reference}
                    onClick={() => {
                      const step = doc.steps.find((l) => l.id === a.step_id);
                      if (step)
                        onChange({
                          ...doc,
                          steps: doc.steps.map((l) =>
                            l.id === step.id
                              ? {
                                  ...l,
                                  text: l.text + " [" + input.reference + "]",
                                }
                              : l,
                          ),
                        });
                    }}
                  >
                    Insert input reference in prose
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      editAction(a.id, {
                        inputs: a.inputs.filter((_, n) => n !== i),
                      })
                    }
                  >
                    Remove input
                  </button>
                </div>
              );
            })}
          </fieldset>
          <fieldset>
            <legend>Named results</legend>
            {a.outputs.map((o, i) => (
              <div key={o.id}>
                {flag("actions." + a.id + ".outputs." + o.id)}
                {(["label", "quantity", "unit"] as const).map((field) => {
                  const edit = (value: string) =>
                    editAction(a.id, {
                      outputs: a.outputs.map((v, n) =>
                        n === i ? { ...v, [field]: value || undefined } : v,
                      ),
                    });
                  return (
                    <label key={field}>
                      {field}
                      {field === "quantity" ? (
                        <AmountBox
                          value={o.quantity}
                          unit={o.unit}
                          onEdit={edit}
                        />
                      ) : (
                        <input
                          value={o[field] ?? ""}
                          onChange={(e) => edit(e.target.value)}
                        />
                      )}
                    </label>
                  );
                })}
                <ReferenceField
                  label="reference"
                  value={o.reference}
                  onCommit={(value) =>
                    renameReference("output", o.id, o.reference, value)
                  }
                />
                <button
                  type="button"
                  disabled={!o.reference}
                  onClick={() => {
                    const step = doc.steps.find((l) => l.id === a.step_id);
                    if (step)
                      onChange({
                        ...doc,
                        steps: doc.steps.map((l) =>
                          l.id === step.id
                            ? { ...l, text: l.text + " [" + o.reference + "]" }
                            : l,
                        ),
                      });
                  }}
                >
                  Insert reference in prose
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const broken = usesOutput([o.id]);
                    const affected = [...new Set(broken.map(([v]) => v))];
                    if (
                      !confirmBreaking(
                        affected,
                        broken,
                        affected.length ? [o.label] : [],
                      )
                    )
                      return;
                    update({
                      ...graph,
                      complete: affected.length ? false : graph.complete,
                      actions: graph.actions.map((v) =>
                        v.id === a.id
                          ? {
                              ...v,
                              outputs: v.outputs.filter((_, n) => n !== i),
                            }
                          : v,
                      ),
                    });
                  }}
                >
                  Remove result
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() =>
                editAction(a.id, {
                  outputs: [
                    ...a.outputs,
                    { id: crypto.randomUUID(), label: "Result" },
                  ],
                })
              }
            >
              Add result
            </button>
          </fieldset>
          {graph.actions.some(
            (other) =>
              other.prerequisites.includes(a.id) ||
              other.inputs.some(
                (i) =>
                  i.source === "output" &&
                  a.outputs.some((o) => o.id === i.source_id),
              ),
          ) && (
            <p>
              Other actions depend on this action or its results. Repair those
              links before completing the graph.
            </p>
          )}
          <button
            type="button"
            onClick={() => {
              const broken = usesOutput(
                a.outputs.map((o) => o.id),
                a.id,
              );
              const affected = graph.actions.filter(
                (v) =>
                  v.id !== a.id &&
                  (v.prerequisites.includes(a.id) ||
                    broken.some(([user]) => user === v)),
              );
              const linked = (doc.components ?? [])
                .filter((u) => u.action_id === a.id)
                .map((u) => u.label);
              if (
                !confirmBreaking(
                  affected,
                  broken,
                  a.outputs
                    .filter((o) => broken.some(([, i]) => i.source_id === o.id))
                    .map((o) => o.label),
                  linked,
                )
              )
                return;
              update({
                ...graph,
                complete:
                  affected.length || linked.length ? false : graph.complete,
                actions: graph.actions.filter((v) => v.id !== a.id),
              });
            }}
          >
            Remove action
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        disabled={!doc.steps.length || doc.steps.some((l) => !l.id)}
        onClick={() =>
          update({
            ...graph,
            actions: [
              ...graph.actions,
              {
                id: crypto.randomUUID(),
                step_id: doc.steps[0].id ?? "",
                label: "New action",
                prerequisites: [],
                inputs: [],
                outputs: [],
              },
            ],
          })
        }
      >
        Add action
      </button>
      <button
        type="button"
        onClick={() => {
          if (
            !confirmBreaking(
              graph.actions,
              [],
              graph.actions.flatMap((a) => a.outputs.map((o) => o.label)),
            )
          )
            return;
          onChange({
            ...doc,
            engineering: null,
            ...(doc.components
              ? {
                  components: doc.components.map(
                    ({ action_id: _, ...use }) => use,
                  ),
                }
              : {}),
          });
        }}
      >
        Remove engineering graph
      </button>
    </fieldset>
  );
}

export function EngineeringSummary({
  document: doc,
  title = "Engineering actions",
  planNote,
  stepText = (step) => step.text,
}: {
  document: Document;
  title?: string;
  /** A step for the servings on the page. */
  stepText?: (step: Line) => string;
  /** What the cook's plan makes of one input's amount. */
  planNote?: (action: EngineeringAction, position: number) => ReactNode;
}) {
  const graph = doc.engineering;
  if (!graph) return null;
  const written = (id: string) => {
    const step = doc.steps.find((each) => each.id === id);
    return step ? stepText(step) : "Missing step";
  };
  const label = (source: string, id: string) =>
    source === "ingredient"
      ? (doc.ingredients.find((l) => l.id === id)?.text ?? "Missing ingredient")
      : (graph.actions.flatMap((a) => a.outputs).find((o) => o.id === id)
          ?.label ?? "Missing result");
  return (
    <section aria-label={title} id="engineering-actions">
      <h3>{title}</h3>
      {!graph.complete && <p>Draft graph</p>}
      <ol>
        {graph.actions.map((a) => (
          <li key={a.id} id={"engineering-action-" + a.id}>
            <strong>{a.label}</strong> — {written(a.step_id)}
            <ul>
              {a.inputs.map((input, i) => (
                <li key={i}>
                  {input.source === "output" &&
                  graph.actions.some((v) =>
                    v.outputs.some((o) => o.id === input.source_id),
                  ) ? (
                    <a
                      href={
                        "#engineering-action-" +
                        graph.actions.find((v) =>
                          v.outputs.some((o) => o.id === input.source_id),
                        )!.id
                      }
                    >
                      {label(input.source, input.source_id)}
                    </a>
                  ) : (
                    label(input.source, input.source_id)
                  )}
                  {input.reference && " [" + input.reference + "]"}{" "}
                  {input.remainder
                    ? "(remainder)"
                    : input.fraction
                      ? typedAmount(input.fraction) + " of total"
                      : typedAmount(input.quantity ?? "", unitIn(graph, input))}
                  {planNote?.(a, i)}
                </li>
              ))}
              {a.outputs.map((o) => (
                <li key={o.id}>
                  Result {o.label} {o.reference && "[" + o.reference + "]"}
                </li>
              ))}
            </ul>
            {[
              a.equipment,
              a.temperature,
              a.active_minutes !== undefined &&
                "Active " + typedAmount(a.active_minutes) + " min",
              a.passive_minutes !== undefined &&
                "Passive " + typedAmount(a.passive_minutes) + " min",
              a.cue,
            ]
              .filter(Boolean)
              .join(" · ")}
          </li>
        ))}
      </ol>
    </section>
  );
}
