import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type {
  Document,
  Engineering,
  EngineeringAction,
  EngineeringInput,
  Line,
} from "./api";
import { canMark } from "./connections";
import { unitIn } from "./EngineeringTable";
import { Button, buttonLook } from "./parts/Button";
import { Card } from "./parts/Card";
import { Checkbox } from "./parts/Checkbox";
import { AmountInput, Input, Select } from "./parts/Field";
import { Tag } from "./parts/Tag";
import { Question, type Asked } from "./Question";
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
    <Input
      label={label}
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

/** Something to look at in what a model or a tool said. */
export const Flag = ({ children }: { children: ReactNode }) => (
  <p className="w-full rounded-md border border-accent bg-notice px-3 py-2">
    {children}
  </p>
);

/** What the server takes as an amount in a graph. The editor's form refuses any other before it saves. */
const AMOUNT = {
  pattern: "[0-9]+([.\\/][0-9]+)?",
  title: "A number or fraction, zero or more",
};

const FIELDS = [
  "label",
  "equipment",
  "temperature",
  "active_minutes",
  "passive_minutes",
  "cue",
] as const;

type EngineeringOutput = EngineeringAction["outputs"][number];
type Use = [EngineeringAction, EngineeringInput];
/** A part of the graph that the cook removes. */
type Part =
  | { kind: "total"; index: number; ingredient: string }
  | { kind: "result"; action: string; id: string }
  | { kind: "action"; id: string }
  | { kind: "graph" };
type Removal = {
  /** What to ask first, or null if nothing breaks. */
  question: Omit<Asked, "act"> | null;
  /** The recipe without it. */
  after: Document;
  /** The button that takes the focus then. */
  goTo: string;
};

const sourceLabel = (doc: Document, source: string, id: string) =>
  source === "ingredient"
    ? (doc.ingredients.find((l) => l.id === id)?.text ?? "missing ingredient")
    : (doc.engineering?.actions
        .flatMap((a) => a.outputs)
        .find((o) => o.id === id)?.label ?? "missing result");

/** The recipe with this graph. Each line gets an ID, so that the graph can name it. */
const withGraph = (doc: Document, engineering: Engineering): Document => ({
  ...doc,
  ingredients: doc.ingredients.map((line) => ({
    ...line,
    id: line.id ?? temp(),
  })),
  steps: doc.steps.map((line) => ({ ...line, id: line.id ?? temp() })),
  engineering,
});

/** What a removal does, and what it breaks. Null once that part is gone. */
function removal(
  doc: Document,
  graph: Engineering,
  part: Part,
  wayBack: string,
): Removal | null {
  const uses = (wanted: (input: EngineeringInput) => boolean): Use[] =>
    graph.actions.flatMap((a) =>
      a.inputs.filter(wanted).map((input): Use => [a, input]),
    );
  const names = (list: Array<{ label: string }>) =>
    list.map(({ label }) => label).join(", ");
  const allocations = (list: Use[]) =>
    list
      .map(
        ([a, i]) =>
          a.label +
          " · " +
          sourceLabel(doc, i.source, i.source_id) +
          (i.remainder
            ? " (remainder)"
            : i.fraction
              ? " (" + typedAmount(i.fraction) + " of total)"
              : ""),
      )
      .join(", ");
  const list = (named: Record<string, string>) =>
    Object.entries(named)
      .filter(([, what]) => what)
      .map(([kind, what]) => (
        <span key={kind} className="block font-semibold">
          {kind}: {what}{" "}
        </span>
      ));
  const without = (change: Partial<Engineering>, breaks: boolean) =>
    withGraph(doc, {
      ...graph,
      ...change,
      complete: graph.complete && !breaks,
    });

  if (part.kind === "total") {
    // Another answer can bring the totals in another order while it is asked.
    const mine = (total?: Engineering["totals"][number]) =>
      total?.ingredient_id === part.ingredient;
    const index = mine(graph.totals[part.index])
      ? part.index
      : graph.totals.findIndex(mine);
    const total = graph.totals[index];
    if (!total) return null;
    const broken = uses(
      (i) =>
        i.source === "ingredient" &&
        i.source_id === total.ingredient_id &&
        !!(i.remainder || i.fraction),
    );
    return {
      question: broken.length
        ? {
            title: `Remove the total of ${sourceLabel(doc, "ingredient", total.ingredient_id)}?`,
            words: (
              <>
                These uses then have nothing to be a part of:{" "}
                {list({ allocations: allocations(broken) })}
                The graph becomes a draft for you to repair.
              </>
            ),
            yes: "Remove total",
          }
        : null,
      after: without(
        { totals: graph.totals.filter((_, n) => n !== index) },
        broken.length > 0,
      ),
      goTo: "add total",
    };
  }
  if (part.kind === "result") {
    const owner = graph.actions.find((a) => a.id === part.action);
    const result = owner?.outputs.find((o) => o.id === part.id);
    if (!owner || !result) return null;
    const broken = uses(
      (i) => i.source === "output" && i.source_id === result.id,
    );
    return {
      question: broken.length
        ? {
            title: `Remove the result ${result.label}?`,
            words: (
              <>
                It is used by:{" "}
                {list({
                  actions: names([...new Set(broken.map(([a]) => a))]),
                  allocations: allocations(broken),
                  outputs: result.label,
                })}
                Those links stay and need repair. The graph becomes a draft.
              </>
            ),
            yes: "Remove result",
          }
        : null,
      after: without(
        {
          actions: graph.actions.map((a) =>
            a === owner
              ? { ...a, outputs: a.outputs.filter((o) => o !== result) }
              : a,
          ),
        },
        broken.length > 0,
      ),
      goTo: "add result " + owner.id,
    };
  }
  if (part.kind === "action") {
    const action = graph.actions.find((a) => a.id === part.id);
    if (!action) return null;
    const broken = uses(
      (i) =>
        i.source === "output" &&
        action.outputs.some((o) => o.id === i.source_id),
    ).filter(([a]) => a !== action);
    const affected = graph.actions.filter(
      (a) =>
        a !== action &&
        (a.prerequisites.includes(action.id) ||
          broken.some(([user]) => user === a)),
    );
    const linked = (doc.components ?? []).filter(
      (use) => use.action_id === action.id,
    );
    const breaks = affected.length > 0 || linked.length > 0;
    return {
      question: breaks
        ? {
            title: `Remove the action ${action.label}?`,
            words: (
              <>
                Affected:{" "}
                {list({
                  actions: names(affected),
                  allocations: allocations(broken),
                  outputs: names(
                    action.outputs.filter((o) =>
                      broken.some(([, i]) => i.source_id === o.id),
                    ),
                  ),
                  "linked recipes": names(linked),
                })}
                Those links stay and need repair. The graph becomes a draft.
              </>
            ),
            yes: "Remove action",
          }
        : null,
      after: without(
        { actions: graph.actions.filter((a) => a !== action) },
        breaks,
      ),
      goTo: "add action",
    };
  }
  return {
    question: graph.actions.length
      ? {
          title: "Remove the engineering graph?",
          words: (
            <>
              All its actions, results and shares go:{" "}
              {list({
                actions: names(graph.actions),
                outputs: names(graph.actions.flatMap((a) => a.outputs)),
              })}
              The ingredients and steps stay. {wayBack}
            </>
          ),
          yes: "Remove graph",
        }
      : null,
    after: {
      ...doc,
      engineering: null,
      ...(doc.components
        ? { components: doc.components.map(({ action_id: _, ...use }) => use) }
        : {}),
    },
    goTo: "add graph",
  };
}

export function EngineeringEditor({
  document: doc,
  onChange,
  flags = [],
  wayBack = "Until you save, Cancel in the editor brings it back.",
}: {
  document: Document;
  onChange: (doc: Document) => void;
  flags?: FieldWarning[];
  /** How a graph that was removed comes back. */
  wayBack?: string;
}) {
  const graph = doc.engineering;
  const id = useId();
  const [asking, setAsking] = useState<Part | null>(null);
  const goTo = useRef("");
  // What was removed took the button that had the focus with it.
  const moveFocus = useRef(false);
  const place = () => document.getElementById(id + goTo.current);
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    place()?.focus();
  });
  const removing = (part: Part) =>
    graph ? removal(doc, graph, part, wayBack) : null;
  const apply = ({ after, goTo: target }: Removal) => {
    goTo.current = target;
    onChange(after);
  };
  // Read anew each time, so a yes never brings back what changed while it was asked.
  const asked = asking && removing(asking);
  // With nothing left to ask it is over, so that it does not come back by itself later.
  if (asking && !asked?.question) setAsking(null);
  return (
    <>
      {graph ? (
        <Graph
          document={doc}
          graph={graph}
          id={id}
          flags={flags}
          onChange={onChange}
          onRemove={(part) => {
            const found = removing(part);
            if (found?.question) return setAsking(part);
            if (!found) return;
            moveFocus.current = true;
            apply(found);
          }}
        />
      ) : (
        <Button
          id={id + "add graph"}
          className="justify-self-start"
          onClick={() => onChange(withGraph(doc, emptyGraph()))}
        >
          Add engineering actions
        </Button>
      )}
      <Question
        asked={
          asked?.question
            ? { ...asked.question, act: () => apply(asked) }
            : null
        }
        onClose={() => setAsking(null)}
        goTo={place}
      />
    </>
  );
}

/** One group of fields of an action. */
const Fields = ({
  legend,
  children,
}: {
  legend: string;
  children: ReactNode;
}) => (
  <fieldset className="grid gap-3 border-t border-line pt-3">
    {/* It floats so that the browser lays it out like any other child. */}
    <legend className="float-left text-lg font-bold">{legend}</legend>
    {children}
  </fieldset>
);
const COLUMNS = "grid items-start gap-3 md:grid-cols-3";

function Graph({
  document: doc,
  graph,
  id,
  flags,
  onChange,
  onRemove,
}: {
  document: Document;
  graph: Engineering;
  /** Before the ID of each button that takes the focus after a removal. */
  id: string;
  flags: FieldWarning[];
  onChange: (doc: Document) => void;
  onRemove: (part: Part) => void;
}) {
  const update = (next: Engineering) => onChange(withGraph(doc, next));
  const flag = (field: string) =>
    flags
      .filter((w) => w.field === field)
      .map((w) => <Flag key={w.field + w.message}>Check: {w.message}</Flag>);
  const editAction = (id: string, edit: Partial<EngineeringAction>) =>
    update({
      ...graph,
      actions: graph.actions.map((a) => (a.id === id ? { ...a, ...edit } : a)),
    });
  const editTotal = (index: number, edit: Partial<Engineering["totals"][0]>) =>
    update({
      ...graph,
      totals: graph.totals.map((t, n) => (n === index ? { ...t, ...edit } : t)),
    });
  const addInput = (
    a: EngineeringAction,
    source: EngineeringInput["source"],
    id: string,
  ) => {
    if (!id) return;
    editAction(a.id, { inputs: [...a.inputs, { source, source_id: id }] });
  };
  function insertInProse(a: EngineeringAction, reference?: string) {
    if (!doc.steps.some((l) => l.id === a.step_id)) return;
    onChange({
      ...doc,
      steps: doc.steps.map((l) =>
        l.id === a.step_id
          ? { ...l, text: l.text + " [" + reference + "]" }
          : l,
      ),
    });
  }
  function renameReference(
    source: "ingredient" | "output",
    id: string,
    old: string | undefined,
    next: string,
  ) {
    const reference = next || undefined;
    const actions = graph.actions.map((a) => ({
      ...a,
      inputs: a.inputs.map((i) =>
        i.source === source && i.source_id === id ? { ...i, reference } : i,
      ),
      outputs: a.outputs.map((o) =>
        source === "output" && o.id === id ? { ...o, reference } : o,
      ),
    }));
    const linkedSteps = new Set(
      graph.actions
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
    onChange({ ...doc, steps, engineering: { ...graph, actions } });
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
  const unnamed =
    doc.ingredients.some((l) => !l.id) || doc.steps.some((l) => !l.id);
  const cannotAdd = !doc.steps.length
    ? "Write a step first. Each action belongs to one."
    : doc.steps.some((l) => !l.id)
      ? "Choose “Identify new lines for linking” first."
      : "";
  return (
    <fieldset className="grid gap-4">
      <legend className="float-left text-xl font-bold">
        Engineering actions
      </legend>
      <p>Link actions to prose steps. Drafts may retain unresolved links.</p>
      <Checkbox
        checked={graph.complete}
        onChange={(e) => update({ ...graph, complete: e.target.checked })}
      >
        Complete graph
      </Checkbox>
      {unnamed && (
        <Button className="justify-self-start" onClick={() => update(graph)}>
          Identify new lines for linking
        </Button>
      )}
      <Card className="grid gap-4 p-4">
        <h3 className="text-lg font-bold">Ingredient totals</h3>
        {graph.totals.map((total, i) => (
          <div
            key={i}
            role="group"
            aria-label={`Total ${i + 1}: ${doc.ingredients.find((l) => l.id === total.ingredient_id)?.text ?? "no ingredient"}`}
            className="grid items-end gap-3 border-t border-line pt-3 md:grid-cols-5"
          >
            <Select
              label="Ingredient"
              className="md:col-span-2"
              value={total.ingredient_id}
              onChange={(e) => editTotal(i, { ingredient_id: e.target.value })}
            >
              <option value="">Select ingredient</option>
              {doc.ingredients.map((l) => (
                <option key={l.id} value={l.id ?? ""}>
                  {l.text}
                </option>
              ))}
            </Select>
            <AmountInput
              {...AMOUNT}
              label="quantity"
              value={total.quantity}
              unit={total.unit}
              onEdit={(quantity) => editTotal(i, { quantity })}
            />
            <Input
              label="unit"
              value={total.unit}
              onChange={(e) => editTotal(i, { unit: e.target.value })}
            />
            <Button
              size="field"
              onClick={() =>
                onRemove({
                  kind: "total",
                  index: i,
                  ingredient: total.ingredient_id,
                })
              }
            >
              Remove total
            </Button>
          </div>
        ))}
        <Button
          id={id + "add total"}
          className="justify-self-start"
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
        </Button>
      </Card>
      {graph.actions.map((a) => (
        <fieldset
          key={a.id}
          className="grid gap-4 rounded-xl border border-line bg-card p-4"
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
          <legend className="float-left text-xl font-bold">
            {a.label || "Action"}
          </legend>
          <Select
            label="Prose step"
            value={a.step_id}
            onChange={(e) => editAction(a.id, { step_id: e.target.value })}
          >
            <option value="">Select step</option>
            {doc.steps.map((l) => (
              <option key={l.id} value={l.id ?? ""}>
                {l.text}
              </option>
            ))}
          </Select>
          <div className={COLUMNS}>
            {FIELDS.map((field) => {
              const edit = (value: string) =>
                editAction(a.id, { [field]: value || undefined });
              const label = field.replace(/_/g, " ");
              return field.endsWith("_minutes") ? (
                <AmountInput
                  key={field}
                  {...AMOUNT}
                  label={label}
                  value={a[field]}
                  onEdit={edit}
                />
              ) : (
                <Input
                  key={field}
                  label={label}
                  value={a[field] ?? ""}
                  onChange={(e) => edit(e.target.value)}
                />
              );
            })}
          </div>
          {flag("actions." + a.id + ".active_minutes")}
          {flag("actions." + a.id + ".passive_minutes")}
          <Checkbox
            checked={!!a.optional}
            onChange={(e) => editAction(a.id, { optional: e.target.checked })}
          >
            Optional action
          </Checkbox>
          <Fields legend="Prerequisites">
            {flag("actions." + a.id + ".prerequisites")}
            {a.prerequisites
              .filter((id) => !graph.actions.some((v) => v.id === id))
              .map((id) => (
                <Button
                  key={id}
                  className="justify-self-start wrap-anywhere"
                  onClick={() =>
                    editAction(a.id, {
                      prerequisites: a.prerequisites.filter((v) => v !== id),
                    })
                  }
                >
                  Remove missing prerequisite {id}
                </Button>
              ))}
            {graph.actions.length < 2 && <p>There is no other action yet.</p>}
            <div className="flex flex-wrap gap-x-6">
              {graph.actions
                .filter((other) => other.id !== a.id)
                .map((other) => (
                  <Checkbox
                    key={other.id}
                    checked={a.prerequisites.includes(other.id)}
                    onChange={(e) =>
                      editAction(a.id, {
                        prerequisites: e.target.checked
                          ? [...a.prerequisites, other.id]
                          : a.prerequisites.filter((id) => id !== other.id),
                      })
                    }
                  >
                    {other.label}
                  </Checkbox>
                ))}
            </div>
          </Fields>
          <Fields legend="Inputs">
            {a.inputs.map((input, i) => (
              <InputFields
                key={i}
                document={doc}
                graph={graph}
                input={input}
                sources={sources}
                flags={flag("actions." + a.id + ".inputs." + i)}
                onChange={(patch) =>
                  editAction(a.id, {
                    inputs: a.inputs.map((v, n) =>
                      n === i ? { ...v, ...patch } : v,
                    ),
                  })
                }
                onRename={(value) =>
                  renameReference(
                    input.source,
                    input.source_id,
                    input.reference,
                    value,
                  )
                }
                onInsert={() => insertInProse(a, input.reference)}
                onRemove={() =>
                  editAction(a.id, {
                    inputs: a.inputs.filter((_, n) => n !== i),
                  })
                }
              />
            ))}
            <Select
              label="Add input"
              hint="Or drag one of these onto any action."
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
            </Select>
            <div className="flex flex-wrap gap-2">
              {sources.map((s) => (
                <span
                  key={s.source + s.id}
                  className="cursor-grab rounded-md border border-dashed border-edge px-2 text-sm"
                  draggable
                  onDragStart={(e) =>
                    e.dataTransfer.setData(
                      "application/x-stockpot-source",
                      JSON.stringify(s),
                    )
                  }
                >
                  {s.label}
                </span>
              ))}
            </div>
          </Fields>
          <Fields legend="Named results">
            {a.outputs.map((o) => (
              <ResultFields
                key={o.id}
                result={o}
                flags={flag("actions." + a.id + ".outputs." + o.id)}
                onChange={(patch) =>
                  editAction(a.id, {
                    outputs: a.outputs.map((v) =>
                      v.id === o.id ? { ...v, ...patch } : v,
                    ),
                  })
                }
                onRename={(value) =>
                  renameReference("output", o.id, o.reference, value)
                }
                onInsert={() => insertInProse(a, o.reference)}
                onRemove={() =>
                  onRemove({ kind: "result", action: a.id, id: o.id })
                }
              />
            ))}
            <Button
              id={id + "add result " + a.id}
              className="justify-self-start"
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
            </Button>
          </Fields>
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
          <Button
            look="danger"
            className="justify-self-start"
            onClick={() => onRemove({ kind: "action", id: a.id })}
          >
            Remove action
          </Button>
        </fieldset>
      ))}
      {cannotAdd && <p>{cannotAdd}</p>}
      <div className="flex flex-wrap gap-2">
        <Button
          id={id + "add action"}
          disabled={!!cannotAdd}
          focusableWhenDisabled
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
        </Button>
        <Button look="danger" onClick={() => onRemove({ kind: "graph" })}>
          Remove engineering graph
        </Button>
      </div>
    </fieldset>
  );
}

type Source = Pick<EngineeringInput, "source"> & { id: string; label: string };

/** One thing that an action takes: what, how much and how it scales. */
function InputFields({
  document: doc,
  graph,
  input,
  sources,
  flags,
  onChange: change,
  onRename,
  onInsert,
  onRemove,
}: {
  document: Document;
  graph: Engineering;
  input: EngineeringInput;
  sources: Source[];
  flags: ReactNode;
  onChange: (patch: Partial<EngineeringInput>) => void;
  onRename: (reference: string) => void;
  onInsert: () => void;
  onRemove: () => void;
}) {
  const linked = sources.find(
    (s) => s.source === input.source && s.id === input.source_id,
  );
  return (
    <fieldset className="grid gap-3 rounded-lg border border-line bg-soft p-3">
      <legend className="float-left font-bold">
        {linked?.label ?? "Missing source"}
      </legend>
      {flags}
      <div className={COLUMNS}>
        <Select
          label="Linked source"
          className="md:col-span-3"
          value={input.source + ":" + input.source_id}
          onChange={(e) => {
            const next = sources.find(
              (s) => s.source + ":" + s.id === e.target.value,
            );
            if (!next) return;
            const source = { source: next.source, source_id: next.id };
            const keep =
              input.reference && canMark(doc, source, input.reference, input);
            change({ ...source, ...(keep ? {} : { reference: undefined }) });
          }}
        >
          {!linked && (
            <option value={input.source + ":" + input.source_id}>
              Missing source
            </option>
          )}
          {sources.map((s) => (
            <option key={s.source + s.id} value={s.source + ":" + s.id}>
              {s.label}
            </option>
          ))}
        </Select>
        <AmountInput
          {...AMOUNT}
          label="Quantity"
          value={input.quantity}
          unit={unitIn(graph, input)}
          disabled={!!input.remainder}
          onEdit={(value) =>
            change({ quantity: value || undefined, fraction: undefined })
          }
        />
        <AmountInput
          {...AMOUNT}
          label="Fraction of total"
          value={input.fraction}
          disabled={!!input.remainder}
          onEdit={(value) =>
            change({ fraction: value || undefined, quantity: undefined })
          }
        />
        <Checkbox
          className="md:mt-7"
          checked={!!input.remainder}
          onChange={(e) =>
            change({
              remainder: e.target.checked,
              quantity: undefined,
              fraction: undefined,
            })
          }
        >
          Remainder
        </Checkbox>
        <Select
          label="Scaling"
          value={input.scale_mode ?? "proportional"}
          onChange={(e) =>
            change({
              scale_mode: e.target.value as EngineeringInput["scale_mode"],
            })
          }
        >
          <option value="proportional">Proportional</option>
          <option value="fixed">Fixed</option>
          <option value="custom">Custom</option>
        </Select>
        {input.scale_mode === "custom" && (
          <AmountInput
            {...AMOUNT}
            label="Factor"
            value={input.custom_factor}
            onEdit={(value) => change({ custom_factor: value })}
          />
        )}
        <ReferenceField
          label="Inline reference"
          value={input.reference}
          onCommit={onRename}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={!input.reference} onClick={onInsert}>
          Insert input reference in prose
        </Button>
        <Button onClick={onRemove}>Remove input</Button>
      </div>
    </fieldset>
  );
}

/** One thing that an action makes, for other actions to take. */
function ResultFields({
  result,
  flags,
  onChange,
  onRename,
  onInsert,
  onRemove,
}: {
  result: EngineeringOutput;
  flags: ReactNode;
  onChange: (patch: Partial<EngineeringOutput>) => void;
  onRename: (reference: string) => void;
  onInsert: () => void;
  onRemove: () => void;
}) {
  const edit = (field: "label" | "quantity" | "unit") => (value: string) =>
    onChange({ [field]: value || undefined });
  return (
    <fieldset className="grid gap-3 rounded-lg border border-line bg-soft p-3">
      <legend className="float-left font-bold">
        {result.label || "Result"}
      </legend>
      {flags}
      <div className="grid items-start gap-3 md:grid-cols-4">
        <Input
          label="label"
          value={result.label ?? ""}
          onChange={(e) => edit("label")(e.target.value)}
        />
        <AmountInput
          {...AMOUNT}
          label="quantity"
          value={result.quantity}
          unit={result.unit}
          onEdit={edit("quantity")}
        />
        <Input
          label="unit"
          value={result.unit ?? ""}
          onChange={(e) => edit("unit")(e.target.value)}
        />
        <ReferenceField
          label="reference"
          value={result.reference}
          onCommit={onRename}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button disabled={!result.reference} onClick={onInsert}>
          Insert reference in prose
        </Button>
        <Button onClick={onRemove}>Remove result</Button>
      </div>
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
    <section
      data-ui
      aria-label={title}
      id="engineering-actions"
      className="grid gap-3"
    >
      <h3 className="text-lg font-bold">{title}</h3>
      {!graph.complete && <Tag strong>Draft graph</Tag>}
      <ol className="grid list-decimal gap-3 pl-6">
        {graph.actions.map((a) => (
          <li key={a.id} id={"engineering-action-" + a.id}>
            <strong className="font-bold">{a.label}</strong> —{" "}
            {written(a.step_id)}
            <ul className="list-disc pl-5">
              {a.inputs.map((input, i) => (
                <li key={i}>
                  {input.source === "output" &&
                  graph.actions.some((v) =>
                    v.outputs.some((o) => o.id === input.source_id),
                  ) ? (
                    <a
                      className={buttonLook({ look: "link" })}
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
