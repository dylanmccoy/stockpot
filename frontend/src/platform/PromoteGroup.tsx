import { useRef, useState } from "react";
import { typedAmount } from "./readableAmount";
import { RequestError, type Document, type Recipe } from "./api";
import { AMOUNT, isAmount, yieldText } from "./ComponentLinks";
import { Button } from "./parts/Button";
import { Card } from "./parts/Card";
import { Checkbox } from "./parts/Checkbox";
import { AmountInput, Input } from "./parts/Field";
import { Problem } from "./parts/Section";
import { errorText, usePanelRequest, whyRefused } from "./usePanelRequest";

type Measure = { amount: string; unit: string };
type Picked = { ingredients: string[]; steps: string[] };
type Repairs = { source: string | null; actions: Record<string, Measure> };
type Handoff = Measure & {
  source_output_id: string | null;
  action_id: string | null;
};
type Request = {
  base_revision: string;
  ingredient_group_ids: string[];
  instruction_group_ids: string[];
  child_title: string;
  output: { label: string; yield?: Measure };
  handoffs: Handoff[];
};
type Crossing = {
  kind: "output" | "ingredient" | "input" | "prerequisite";
  action_id: string;
  source_id: string;
  message: string;
  amount: string | null;
  unit: string | null;
};
type Preview = {
  child_document: Document;
  parent_document: Document;
  crossings: Crossing[];
  preview_digest: string | null;
};

const NOTHING: Picked = { ingredients: [], steps: [] };
const NO_REPAIRS: Repairs = { source: null, actions: {} };
const FIELDS = [
  ["ingredients", "ingredient_groups", "Ingredients"],
  ["steps", "instruction_groups", "Steps"],
] as const;
const complete = (measure: Measure) =>
  isAmount(measure.amount) && !!measure.unit.trim();

/** What the selected step groups make, and which of it the rest of the recipe takes. */
function analyze(doc: Document, stepGroups: string[]) {
  const moved = new Set(
    doc.steps
      .filter((line) => line.group && stepGroups.includes(line.group))
      .map((line) => line.id),
  );
  const actions = doc.engineering?.actions ?? [];
  const inside = actions.filter((a) => moved.has(a.step_id));
  const takes = (list: typeof actions, output: string) =>
    list.some((a) =>
      a.inputs.some((i) => i.source === "output" && i.source_id === output),
    );
  const produced = inside.flatMap((a) => a.outputs);
  const consumed = produced.filter((o) =>
    takes(
      actions.filter((a) => !moved.has(a.step_id)),
      o.id,
    ),
  );
  const final = produced.filter((o) => !takes(inside, o.id));
  return { produced, consumed, result: consumed[0] ?? final[final.length - 1] };
}

function Method({ document: doc }: { document: Document }) {
  return (
    <>
      <ul className="grid list-disc gap-1 pl-5">
        {doc.ingredients.map((line) => (
          <li key={line.id}>{line.text}</li>
        ))}
      </ul>
      <ol className="grid list-decimal gap-1 pl-6">
        {doc.steps.map((line) => (
          <li key={line.id}>{line.text}</li>
        ))}
      </ol>
    </>
  );
}

export function PromoteGroup({
  document: doc,
  recipe,
  dirty,
  awaitingReview,
  busy,
  onSave,
  onRun,
  onPromoted,
  onReload,
}: {
  document: Document;
  recipe: Recipe | null;
  /** The editor holds changes the saved revision does not. */
  dirty: boolean;
  awaitingReview: boolean;
  /** Something is being saved, so nothing here can change or start. */
  busy: boolean;
  /** Save the whole draft and keep the editor open. Null when it was not saved. */
  onSave: () => Promise<Recipe | null>;
  /** One write at a time. It says why one could not run. */
  onRun: (action: () => Promise<void>) => Promise<void>;
  onPromoted: () => Promise<void>;
  onReload: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Picked>(NOTHING);
  // Null shows the suggestion taken from the selection.
  const [title, setTitle] = useState<string | null>(null);
  const [label, setLabel] = useState<string | null>(null);
  const [made, setMade] = useState<Measure | null>(null);
  const [taken, setTaken] = useState<Measure | null>(null);
  const [repairs, setRepairs] = useState<Repairs>(NO_REPAIRS);
  const [edits, setEdits] = useState<Record<string, Measure>>({});
  const [shown, setShown] = useState<{ body: Request; result: Preview } | null>(
    null,
  );
  const [conflict, setConflict] = useState(false);
  const [doing, setDoing] = useState<"look" | "promote" | null>(null);
  const { read, write, error, setError } = usePanelRequest();
  const sequence = useRef(0);

  const selected = (source: Document, chosen: Picked): Picked => ({
    ingredients: (source.ingredient_groups ?? [])
      .map((g) => g.id!)
      .filter((id) => chosen.ingredients.includes(id)),
    steps: (source.instruction_groups ?? [])
      .map((g) => g.id!)
      .filter((id) => chosen.steps.includes(id)),
  });

  /** The request for one saved or draft document and the choices on screen. */
  function compose(
    source: Document,
    revision: string,
    chosen: Picked,
    repaired: Repairs,
  ) {
    const found = analyze(source, chosen.steps);
    const group = source.instruction_groups?.find(
      (g) => g.id === chosen.steps[0],
    );
    const suggestion = {
      amount: found.result?.quantity ?? "",
      unit: found.result?.unit ?? "",
    };
    const yielded = made ?? suggestion;
    const needs = taken ?? suggestion;
    const childTitle = title ?? group?.title ?? "";
    const outputLabel = label ?? found.result?.label ?? group?.title ?? "";
    const handoffs: Handoff[] = found.consumed.length
      ? Object.entries(repaired.actions).map(([action_id, measure]) => ({
          source_output_id: repaired.source,
          action_id,
          ...measure,
        }))
      : [
          {
            source_output_id: found.result?.id ?? null,
            action_id: null,
            ...needs,
          },
        ];
    const body: Request = {
      base_revision: revision,
      ingredient_group_ids: chosen.ingredients,
      instruction_group_ids: chosen.steps,
      child_title: childTitle,
      output: {
        label: outputLabel,
        ...(yielded.amount || yielded.unit ? { yield: yielded } : {}),
      },
      handoffs,
    };
    const problem = !chosen.steps.length
      ? "Select at least one step group."
      : !childTitle.trim() || !outputLabel.trim()
        ? "Name the new recipe and its output."
        : (yielded.amount || yielded.unit) && !complete(yielded)
          ? "Give the yield both an amount above zero and a unit, or neither."
          : !found.consumed.length && !complete(needs)
            ? "Give the amount and unit this recipe takes."
            : "";
    return { body, problem, consumed: found.consumed, yielded, needs };
  }

  function invalidate() {
    sequence.current += 1;
    setDoing(null);
    setShown(null);
    setConflict(false);
    setError("");
  }
  const change =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      invalidate();
      set(value);
    };

  async function preview(saved: Recipe, chosen: Picked, repaired: Repairs) {
    invalidate();
    const asked = sequence.current;
    const { body, problem } = compose(
      saved.document,
      saved.revision_id,
      chosen,
      repaired,
    );
    if (problem) return;
    setDoing("look");
    try {
      const result = await read<Preview>(
        "/recipes/" + saved.id + "/promote-group/preview",
        body,
      );
      if (result && asked === sequence.current) setShown({ body, result });
    } catch (e) {
      if (asked !== sequence.current) return;
      if (whyRefused(e)?.stale) setConflict(true);
      setError(errorText(e));
    } finally {
      if (asked === sequence.current) setDoing(null);
    }
  }

  const chosen = selected(doc, picked);
  const draft = compose(doc, recipe?.revision_id ?? "", chosen, repairs);
  const current =
    shown && !dirty && shown.body.base_revision === recipe?.revision_id
      ? shown
      : null;

  async function previewSaved(form: HTMLFormElement | null) {
    if (!recipe) return;
    if (!dirty) return preview(recipe, chosen, repairs);
    if (form && !form.reportValidity()) return;
    const saved = await onSave();
    if (!saved) return;
    // Saving names the new groups, so follow the selection to them by title.
    const carried = (
      groups: "ingredient_groups" | "instruction_groups",
      ids: string[],
    ) => [
      // Saving can merge two new groups into one.
      ...new Set(
        ids.flatMap((id) => {
          const stored = saved.document[groups] ?? [];
          const title = doc[groups]?.find((g) => g.id === id)?.title.trim();
          const match =
            stored.find((g) => g.id === id) ??
            stored.find((g) => g.title === title);
          return match?.id ? [match.id] : [];
        }),
      ),
    ];
    const next = {
      ingredients: carried("ingredient_groups", chosen.ingredients),
      steps: carried("instruction_groups", chosen.steps),
    };
    setPicked(next);
    await preview(saved, next, repairs);
  }

  const promote = () =>
    onRun(async () => {
      if (!current?.result.preview_digest) return;
      setError("");
      setDoing("promote");
      let receipt: object | null;
      try {
        receipt = await write<object>(
          "/recipes/" + recipe!.id + "/promote-group",
          "POST",
          {
            ...current.body,
            preview_digest: current.result.preview_digest,
          },
        );
      } catch (e) {
        if (e instanceof RequestError && e.status === 401) throw e;
        if (whyRefused(e)?.stale) setConflict(true);
        setError(errorText(e));
        return;
      } finally {
        setDoing(null);
      }
      if (receipt) await onPromoted();
    });

  const unavailable = !recipe
    ? "Save this recipe before promoting a group."
    : awaitingReview
      ? "Review the latest saved revision before promoting a group."
      : !doc.instruction_groups?.length
        ? "Give some steps a group before promoting them."
        : "";
  const actionLabel = (id: string) =>
    doc.engineering?.actions.find((a) => a.id === id)?.label ?? "this action";
  const toggle = (field: keyof Picked, id: string, on: boolean) => {
    invalidate();
    setRepairs(NO_REPAIRS);
    setEdits({});
    setTaken(null);
    setPicked((old) => ({
      ...old,
      [field]: on ? [...old[field], id] : old[field].filter((v) => v !== id),
    }));
  };
  // These inputs belong to no form, so they never block or submit "Save recipe".
  const detached = { form: "promote-group", disabled: busy };
  const amounts = {
    ...detached,
    pattern: AMOUNT,
    title: "A number or fraction above zero",
    maxLength: 32,
  };
  const units = { ...detached, maxLength: 40 };
  const PAIR = "grid items-start gap-3 md:grid-cols-2";

  return (
    <Card className="grid justify-items-start gap-4 p-4 md:p-5">
      <Button
        aria-expanded={open && !unavailable}
        disabled={busy || !!unavailable}
        onClick={() => setOpen(!open)}
      >
        Promote a group
      </Button>
      {unavailable && <p>{unavailable}</p>}
      {open && !unavailable && (
        <fieldset className="grid w-full gap-4">
          <legend className="float-left text-xl font-bold">
            Promote a group into a linked recipe
          </legend>
          {FIELDS.map(([field, groups, name]) => (
            <fieldset key={field} className="border-t border-line pt-3">
              <legend className="float-left w-full text-lg font-bold">
                {name} to move
              </legend>
              {(doc[groups] ?? []).map((group) => (
                <Checkbox
                  key={group.id}
                  {...detached}
                  checked={picked[field].includes(group.id!)}
                  onChange={(e) => toggle(field, group.id!, e.target.checked)}
                >
                  {name}: {group.title}
                </Checkbox>
              ))}
              {!doc[groups]?.length && <p>No groups.</p>}
            </fieldset>
          ))}
          <div className={PAIR}>
            <Input
              label="New recipe title"
              {...detached}
              maxLength={300}
              value={draft.body.child_title}
              onChange={(e) => change(setTitle)(e.target.value)}
            />
            <Input
              label="Promoted output label"
              {...detached}
              maxLength={300}
              value={draft.body.output.label}
              onChange={(e) => change(setLabel)(e.target.value)}
            />
            <AmountInput
              label="Promoted yield amount"
              {...amounts}
              value={draft.yielded.amount}
              unit={draft.yielded.unit}
              onEdit={(amount) => change(setMade)({ ...draft.yielded, amount })}
            />
            <Input
              label="Promoted yield unit"
              {...units}
              value={draft.yielded.unit}
              onChange={(e) =>
                change(setMade)({ ...draft.yielded, unit: e.target.value })
              }
            />
            {!draft.consumed.length && !!chosen.steps.length && (
              <>
                <AmountInput
                  label="Amount this recipe takes"
                  {...amounts}
                  value={draft.needs.amount}
                  unit={draft.needs.unit}
                  onEdit={(amount) =>
                    change(setTaken)({ ...draft.needs, amount })
                  }
                />
                <Input
                  label="Unit this recipe takes"
                  {...units}
                  value={draft.needs.unit}
                  onChange={(e) =>
                    change(setTaken)({ ...draft.needs, unit: e.target.value })
                  }
                />
              </>
            )}
          </div>
          {Object.entries(repairs.actions).map(([id, measure]) => (
            <div key={id} className="grid justify-items-start gap-2">
              <p>
                {actionLabel(id)} takes {typedAmount(measure.amount)}{" "}
                {measure.unit} of the promoted output.
              </p>
              <Button
                disabled={busy}
                onClick={() => {
                  invalidate();
                  const { [id]: _, ...actions } = repairs.actions;
                  setRepairs({ ...repairs, actions });
                }}
              >
                Undo repair for {actionLabel(id)}
              </Button>
            </div>
          ))}
          {draft.problem && <p>{draft.problem}</p>}
          <Button
            className="justify-self-start"
            disabled={busy || !!draft.problem}
            busy={doing === "look" && "Making the preview…"}
            onClick={(e) => void previewSaved(e.currentTarget.form)}
          >
            {dirty ? "Save changes and preview" : "Preview promotion"}
          </Button>
          {error && <Problem>{error}</Problem>}
          {conflict && (
            <Button
              className="justify-self-start"
              disabled={busy}
              onClick={() => {
                invalidate();
                onReload();
              }}
            >
              Load the latest revision
            </Button>
          )}
          {current && (
            <>
              {!!current.result.crossings.length && (
                <section
                  aria-label="References to repair"
                  className="grid gap-4 border-t border-line pt-3"
                >
                  <h3 className="text-lg font-bold">References to repair</h3>
                  {current.result.crossings.map((crossing) => {
                    const id = crossing.action_id;
                    const repairable =
                      crossing.kind === "output" &&
                      (!Object.keys(repairs.actions).length ||
                        repairs.source === crossing.source_id);
                    const measure = edits[id] ?? {
                      amount: crossing.amount ?? "",
                      unit: crossing.unit ?? "",
                    };
                    return (
                      <div
                        key={crossing.kind + id + crossing.source_id}
                        className="grid gap-3"
                      >
                        <p>{crossing.message}</p>
                        {repairable ? (
                          <>
                            <div className={PAIR}>
                              <AmountInput
                                label={`Amount for ${actionLabel(id)}`}
                                {...amounts}
                                value={measure.amount}
                                unit={measure.unit}
                                onEdit={(amount) =>
                                  setEdits({
                                    ...edits,
                                    [id]: { ...measure, amount },
                                  })
                                }
                              />
                              <Input
                                label={`Unit for ${actionLabel(id)}`}
                                {...units}
                                value={measure.unit}
                                onChange={(e) =>
                                  setEdits({
                                    ...edits,
                                    [id]: { ...measure, unit: e.target.value },
                                  })
                                }
                              />
                            </div>
                            <Button
                              className="justify-self-start"
                              disabled={busy || !complete(measure)}
                              onClick={() => {
                                const next = {
                                  source: crossing.source_id,
                                  actions: {
                                    ...repairs.actions,
                                    [id]: measure,
                                  },
                                };
                                setRepairs(next);
                                if (recipe) void preview(recipe, chosen, next);
                              }}
                            >
                              Use the promoted output in {actionLabel(id)}
                            </Button>
                          </>
                        ) : (
                          <p>Change the selected groups or edit the recipe.</p>
                        )}
                      </div>
                    );
                  })}
                </section>
              )}
              <section
                aria-label="Proposed recipe"
                className="grid gap-2 border-t border-line pt-3"
              >
                <h3 className="text-lg font-bold">
                  Proposed recipe: {current.result.child_document.title}
                </h3>
                {current.result.child_document.outputs?.map((o) => (
                  <p key={o.id}>
                    Makes {o.label} — {yieldText(o)}
                  </p>
                ))}
                <Method document={current.result.child_document} />
              </section>
              <section
                aria-label="In this recipe"
                className="grid gap-2 border-t border-line pt-3"
              >
                <h3 className="text-lg font-bold">In this recipe</h3>
                <Method document={current.result.parent_document} />
                {current.result.parent_document.components
                  ?.filter((use) => use.recipe_id === "temp:child")
                  .map((use) => (
                    <p key={use.id}>
                      {use.action_id
                        ? actionLabel(use.action_id) + " takes "
                        : "Takes "}
                      {typedAmount(use.amount)} {use.unit} of {use.label} from{" "}
                      {current.result.child_document.title}
                    </p>
                  ))}
              </section>
            </>
          )}
          {!current?.result.preview_digest && (
            <p>
              {current
                ? "Repair every reference before promoting."
                : "Preview the promotion before saving it."}
            </p>
          )}
          <Button
            look="main"
            className="justify-self-start"
            disabled={busy || !current?.result.preview_digest}
            busy={doing === "promote" && "Promoting…"}
            onClick={() => void promote()}
          >
            Promote group
          </Button>
        </fieldset>
      )}
    </Card>
  );
}
