import { useEffect, useRef, useState } from "react";
import type { Document, Recipe } from "./api";
import { mergeValue, mergeChecks, type DraftConflict } from "./draftMerge";
import { CookReviewPanel } from "./CookReviewPanel";
import {
  NOT_WORKED_OUT,
  resultScale,
  sharesResult,
  type ScaledInput,
} from "./EngineeringTable";
import {
  GroceryDraftPanel,
  newest,
  type GroceryDraft,
  type GrocerySummary,
} from "./GroceryDraftPanel";
import {
  PlanBatches,
  pathNames,
  type ComponentChoice,
  type PlanExpansion,
  type PlanSelection as Selection,
} from "./PlanBatches";
import { describeSupply, typedChoices } from "./PreparedStock";
import {
  readable,
  readableAdjustment,
  readableDetail,
  readableFraction,
  readableText,
} from "./readableAmount";
import { sameScale } from "./recipe/servings";
import { StartFromPlan } from "./StartCooking";
import { recorded, statusWord } from "./stockLevels";
import { usePanelRequest, whyRefused } from "./usePanelRequest";
import { useRecoverableDraft } from "./useRecoverableDraft";

function mergeSelection(
  base: Selection,
  local: Selection,
  remote: Selection,
  req: Requirement,
  conflicts: DraftConflict[],
): Selection {
  const choice = (s: Selection) => ({
    choice_id: s.choice_id,
    explicit: s.explicit,
    stock_food_id: s.stock_food_id ?? null,
    substitute: s.substitute,
    substitution_factor: s.substitution_factor,
  });
  const inclusion = (s: Selection) => ({
    included: s.included,
    inclusion_explicit: s.inclusion_explicit,
  });
  const scaling = (s: Selection) => ({
    scale_mode: s.scale_mode,
    custom_factor: s.custom_factor,
  });
  const describeChoice = (s: ReturnType<typeof choice>) =>
    [
      req.choices.find((c) => c.id === s.choice_id)?.food ?? s.choice_id,
      s.explicit ? "Pinned" : "Automatic",
      s.stock_food_id && "Stock " + s.stock_food_id,
      s.substitute &&
        "Substitute " + s.substitute + " × " + s.substitution_factor,
    ]
      .filter(Boolean)
      .join(" · ");
  return {
    ...remote,
    ...mergeValue(
      choice(base),
      choice(local),
      choice(remote),
      req.original + " · Choice",
      conflicts,
      describeChoice,
    ),
    ...mergeValue(
      inclusion(base),
      inclusion(local),
      inclusion(remote),
      req.original + " · Inclusion",
      conflicts,
      (s) =>
        (s.included ? "Included" : "Excluded") +
        (s.inclusion_explicit ? " · Explicit" : " · Default"),
    ),
    ...mergeValue(
      scaling(base),
      scaling(local),
      scaling(remote),
      req.original + " · Scaling",
      conflicts,
      (s) => s.scale_mode + " · " + s.custom_factor,
    ),
    measurement_context: mergeValue(
      base.measurement_context ?? "",
      local.measurement_context ?? "",
      remote.measurement_context ?? "",
      req.original + " · Measurement context",
      conflicts,
    ),
  };
}

/** Linked choices are compared by their path, so edits to different uses merge. */
function mergeChoices(
  base: ComponentChoice[],
  local: ComponentChoice[],
  remote: ComponentChoice[],
  plan: Plan,
  conflicts: DraftConflict[],
): ComponentChoice[] {
  const names = pathNames(plan.uses ?? []);
  const at = (list: ComponentChoice[]) =>
    new Map(list.map((c) => [JSON.stringify(c.path), c]));
  const [was, mine, theirs] = [at(base), at(local), at(remote)];
  const describe = (c: ComponentChoice | null) =>
    !c
      ? "Recipe default"
      : [
          "Revision " + c.revision_id,
          c.separate && "Separate batch",
          c.measurement_context,
          Object.keys(c.selections).length && "Ingredient choices",
          describeSupply(c),
        ]
          .filter(Boolean)
          .join(" · ");
  return [
    ...new Set([...was.keys(), ...mine.keys(), ...theirs.keys()]),
  ].flatMap((path) => {
    const merged = mergeValue(
      was.get(path) ?? null,
      mine.get(path) ?? null,
      theirs.get(path) ?? null,
      "Linked recipe " + (names.get(path) ?? path),
      conflicts,
      describe,
    );
    return merged ? [merged] : [];
  });
}

type Requirement = {
  scale_factor: string;
  /** Whether "normal" gives the line the recipe's own scaling, not simply the cooking scale. */
  recipe_scaling: boolean;
  id: string;
  ingredient_id: string;
  original: string;
  food: string;
  choices: Array<{ id: string; food: string }>;
  optional: boolean;
  included: boolean;
  explicit: boolean;
  stock: string;
  display: string;
  estimated: boolean;
  practical: string | null;
  details: string[];
  selection: Selection;
  optional_preference?: { origin: string; reason: string };
};
type StockRow = {
  requirement_id: string;
  choice_id: string;
  food_id: string | null;
  food: string;
  status: string;
  unit: string | null;
  food_preference?: { value: string; reason: string };
  needed: string[] | null;
  allocated: string | null;
  shortfall: string | null;
  /** Stock or a conversion is an estimate. A covered range is not one. */
  approximate: boolean;
  included: boolean;
  optional: boolean;
  quantity_unverified?: boolean;
  stock_detail: Array<{
    unit: string;
    state: string;
    basis: string;
    value: string;
    estimated: number;
    stale: number;
  }>;
  options: Array<{
    choice_id: string;
    food_id: string | null;
    food: string;
    status: string;
    available: boolean;
  }>;
};
type Plan = PlanExpansion & {
  version: number;
  revision_id: string;
  current_revision: string;
  scale: string;
  checked?: string[];
  checklist?: Record<
    "ingredients" | "steps",
    Array<{ id: string; text: string }>
  >;
  selections: Record<string, Selection>;
  requirements: Requirement[];
  stock_check?: {
    required: string;
    optional: string;
    rows: StockRow[];
    search_limited: boolean;
    /** A linked batch's own ingredients are left out of this check. */
    linked_unchecked?: boolean;
    suggestions: Array<{
      food: string;
      shortfall: string | null;
      unit: string | null;
      optional: boolean;
      uncertain: boolean;
    }>;
  };
  steps: Array<{
    id: string;
    text: string;
    planned_text: string;
    adjustments: string[];
  }>;
  /** The outputs of actions whose amounts nobody can tell in this plan. */
  changed_results?: string[];
  engineering_inputs?: Array<
    ScaledInput & { action_label: string; source_label: string }
  >;
  adjustments: string[];
  unresolved: Array<{
    ingredient_id: string;
    text: string;
    fragments?: string[];
  }>;
};

/** What a cook changes in a plan, with the plan it was changed in. */
type Work = {
  /** The saved plan, or the last preview of these choices. */
  plan: Plan;
  scale: string;
  selections: Record<string, Selection>;
  checked: string[];
  choices: ComponentChoice[];
  conflicts: DraftConflict[];
};
const chosen = (plan: Plan): Work => ({
  plan,
  scale: plan.scale,
  selections: plan.selections,
  checked: plan.checked ?? [],
  choices: typedChoices(plan.component_choices),
  conflicts: [],
});

/** The choices made since `base`, moved onto another version of the plan. */
function rebase(work: Work, latest: Plan, base: Work): Work {
  const theirs = chosen(latest);
  const conflicts: DraftConflict[] = [];
  const scale = mergeValue(
    base.scale,
    work.scale,
    theirs.scale,
    "Cooking scale",
    conflicts,
  );
  const selections = { ...theirs.selections };
  for (const req of latest.requirements) {
    if (
      !base.selections[req.id] ||
      !work.selections[req.id] ||
      !theirs.selections[req.id]
    )
      continue;
    selections[req.id] = mergeSelection(
      base.selections[req.id],
      work.selections[req.id],
      theirs.selections[req.id],
      req,
      conflicts,
    );
  }
  return {
    plan: latest,
    scale,
    selections,
    checked: mergeChecks(base.checked, work.checked, theirs.checked),
    choices: mergeChoices(
      base.choices,
      work.choices,
      theirs.choices,
      work.plan,
      conflicts,
    ),
    conflicts,
  };
}

/** The request for these choices, to preview or to save. */
const payload = (work: Work) => ({
  base_revision: work.plan.revision_id,
  version: work.plan.version,
  scale: work.scale,
  selections: work.selections,
  checked: work.checked,
  component_choices: work.choices,
});

/** Whether a scale is this one. What a cook typed may be no number yet. */
function scaleIs(typed: string, scale: string) {
  try {
    return sameScale(typed, scale);
  } catch {
    return false;
  }
}

export function CookPlanPanel({
  recipe,
  cook,
  onPropose,
  onPlan,
  onCook,
}: {
  recipe: Recipe;
  /** A press on Cook: the panel opens with this scale filled in. Each press is another object. */
  cook?: { scale: string } | null;
  onPropose?: (document: Document, reason: string) => void;
  onPlan?: (plan: Plan | null) => void;
  onCook?: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const { read, write, run, busy, error } = usePanelRequest();
  const url = "/recipes/" + recipe.id + "/cooking-plan";
  const draft = useRecoverableDraft<Plan, Work>({
    scope: () => "plan:" + recipe.id,
    revision: (saved) => saved.revision_id + ":" + saved.version,
    value: chosen,
    prepare: (value) => value,
    // A save adds nothing to name. Choices left alone since take the server's form.
    adopt: (value, sent, saved) => ({
      ...rebase(value, saved.plan, sent),
      conflicts: value.conflicts,
    }),
    merge: rebase,
    send: ({ id, value }) =>
      write<Plan>(url, "PUT", { operation_id: id, ...payload(value) }),
  });
  const { value: work, latest, changed: dirty } = draft;
  const plan = work?.plan ?? null;
  // Set until the plan has the scale of the page. The page would else jump to the saved one first.
  const [fitting, setFitting] = useState(false);
  // A plan that refused the scale of the page. The page keeps its own amounts then.
  const unfit = useRef<Plan | null>(null);
  // The recipe view shows the same choices as this panel, previewed or saved.
  useEffect(() => {
    if (plan && !fitting && plan !== unfit.current) onPlan?.(plan);
  }, [plan, fitting]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onPlan?.(null), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [refused, setRefused] = useState(false);
  const stale = refused || !!latest;
  const [message, setMessage] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [groceries, setGroceries] = useState<GroceryDraft | null>(null);
  const [lists, setLists] = useState<GrocerySummary[] | null>(null);

  /** The plan on screen changed, so what was opened from it may no longer belong. */
  function settle() {
    setRefused(false);
    setGroceries(null);
    setLists(null);
  }
  function amend(patch: Partial<Work>) {
    draft.change({ ...work!, ...patch });
    setMessage("");
  }
  const perform = (action: () => Promise<void>) =>
    run(async () => {
      setMessage("");
      try {
        await action();
      } catch (e) {
        // When a linked recipe moved, the plan itself is still current.
        const why = whyRefused(e);
        if (why?.stale && why.code !== "linked_recipe_changed")
          setRefused(true);
        throw e;
      }
    });
  async function load() {
    const next = await read<Plan>(url);
    if (!next) return;
    settle();
    setConfirmDiscard(false);
    await draft.open(next);
  }
  useEffect(() => {
    if (open && !plan && !fitting) void perform(load);
    // Loading is tied to opening this keyed panel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (!cook) return;
    setOpen(true);
    setFitting(true);
    if (!plan) void perform(load);
  }, [cook]); // eslint-disable-line react-hooks/exhaustive-deps
  // It waits for the draft, which can hold another scale than the saved plan.
  useEffect(() => {
    if (!cook || !fitting || busy) return;
    const fits =
      !work ||
      plan!.revision_id !== plan!.current_revision ||
      stale ||
      work.conflicts.length > 0 ||
      [work.scale, plan!.scale].every((scale) => scaleIs(scale, cook.scale));
    if (fits) {
      setFitting(false);
      return;
    }
    amend({ scale: cook.scale });
    void perform(async () => {
      unfit.current = plan;
      try {
        await preview({ ...work, scale: cook.scale });
      } finally {
        setFitting(false);
      }
    });
  }, [cook, fitting, busy, work]); // eslint-disable-line react-hooks/exhaustive-deps
  const update = (id: string, patch: Partial<Selection>) =>
    amend({
      selections: {
        ...work!.selections,
        [id]: { ...work!.selections[id], ...patch },
      },
    });
  async function preview(asked = work!) {
    const next = await read<Plan>(url + "/preview", payload(asked));
    if (!next) return;
    settle();
    // Preview is transient until explicitly saved.
    draft.change(chosen(next));
    setMessage("Preview updated. Save to keep these choices.");
  }
  async function save() {
    const outcome = await draft.save();
    if (!outcome) return;
    settle();
    setMessage(
      outcome.edited
        ? "Your earlier save is confirmed. Compare the latest plan to keep your later edits."
        : "Cooking plan saved.",
    );
  }
  async function createGroceries() {
    const next = await write<GroceryDraft>(url + "/groceries", "POST", {
      version: plan!.version,
    });
    if (!next) return;
    setGroceries((held) => newest(held, next));
    setLists(null);
    setMessage("Grocery list ready.");
  }
  async function listGroceries() {
    const found = await read<{ grocery_lists: GrocerySummary[] }>(
      "/groceries?recipe_id=" + encodeURIComponent(recipe.id),
    );
    if (!found) return;
    setLists(found.grocery_lists);
    setGroceries(null);
  }
  async function openGroceries(id: string) {
    const next = await read<GroceryDraft>("/groceries/" + id);
    if (!next) return;
    setGroceries((held) => newest(held, next));
    setLists(null);
  }
  async function discard() {
    const done = await write(
      url,
      "DELETE",
      { version: plan!.version },
      // The saved plan stays on screen until the recipe's defaults replace it.
      () => draft.start(draft.record!),
    );
    if (!done) return;
    // Cook could not fill in its scale while the plan was for an earlier revision.
    if (cook && plan!.revision_id !== plan!.current_revision) setFitting(true);
    await load();
    setMessage("Saved plan discarded. Current recipe defaults loaded.");
  }
  return (
    <section aria-label="Cooking plan" className="cook-plan">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Close cooking plan" : "Open cooking plan"}
      </button>
      {open && (
        <>
          <h3>Cooking plan</h3>
          <p>
            Choices apply to your plan only. Stock is checked without changing
            balances.
          </p>
          {error && <p role="alert">{error}</p>}
          {message && <p role="status">{message}</p>}
          {!plan && (
            <button disabled={busy} onClick={() => void perform(load)}>
              Load plan
            </button>
          )}
          {work && plan && (
            <>
              {plan.revision_id !== plan.current_revision && (
                <p role="status">
                  This plan uses an earlier recipe revision. Discard it to use
                  the latest.
                </p>
              )}
              <fieldset disabled={busy}>
                <legend>Plan settings</legend>
                <label>
                  Cooking scale
                  <input
                    value={work.scale}
                    maxLength={20}
                    onChange={(e) => amend({ scale: e.target.value })}
                  />
                </label>
                {plan.engineering_inputs && (
                  <section aria-label="Scaled action allocations">
                    <h4>Action allocations</h4>
                    {plan.engineering_inputs.map((item, i) => (
                      <p key={i}>
                        {item.action_label} · {item.source_label}{" "}
                        {item.omitted
                          ? "Omitted"
                          : resultScale(plan, item.source_id) === null &&
                              sharesResult(recipe.document.engineering!, item)
                            ? NOT_WORKED_OUT
                            : readableFraction(
                                item.resolved_quantity ?? "Unknown quantity",
                              )}
                      </p>
                    ))}
                  </section>
                )}
                {plan.requirements.map((req, index) => {
                  const s = work.selections[req.id];
                  if (!s) return null;
                  const stock = plan.stock_check?.rows.find(
                    (r) => r.requirement_id === req.id,
                  );
                  return (
                    <fieldset key={req.id}>
                      <legend>
                        Requirement {index + 1} · {req.original}
                      </legend>
                      <p>
                        {s.explicit
                          ? "Explicit selection"
                          : "Provisional choice"}{" "}
                        · Stock {statusWord(stock?.status ?? "unknown")}
                      </p>
                      {stock?.food_preference && (
                        <p>
                          Preferred {stock.food_preference.value} ·{" "}
                          {stock.food_preference.reason}. Available coverage
                          takes priority.
                        </p>
                      )}
                      {req.optional && req.optional_preference && (
                        <p>
                          Optional default · {req.optional_preference.reason}
                        </p>
                      )}
                      {req.optional && (
                        <label>
                          <input
                            type="checkbox"
                            checked={s.included}
                            onChange={(e) =>
                              update(req.id, {
                                included: e.target.checked,
                                inclusion_explicit: true,
                              })
                            }
                          />{" "}
                          Include optional {req.choices[0].food}
                        </label>
                      )}
                      <label>
                        Choice for requirement {index + 1}
                        <select
                          value={s.choice_id}
                          onChange={(e) =>
                            update(req.id, {
                              choice_id: e.target.value,
                              explicit: true,
                              stock_food_id: null,
                              substitute: null,
                              substitution_factor: "1",
                            })
                          }
                        >
                          {req.choices.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.food}
                            </option>
                          ))}
                        </select>
                      </label>
                      {s.included && !s.substitute && (
                        <label>
                          <input
                            type="checkbox"
                            checked={s.explicit}
                            onChange={(e) =>
                              update(req.id, {
                                explicit: e.target.checked,
                                stock_food_id: null,
                                choice_id: e.target.checked
                                  ? s.choice_id
                                  : req.choices[0].id,
                              })
                            }
                          />{" "}
                          Pin this choice
                        </label>
                      )}
                      {stock &&
                        !s.substitute &&
                        stock.options.some((o) => o.food_id) && (
                          <label>
                            Qualifying stock for requirement {index + 1}
                            <select
                              value={
                                s.stock_food_id
                                  ? JSON.stringify([
                                      s.choice_id,
                                      s.stock_food_id,
                                    ])
                                  : ""
                              }
                              onChange={(e) => {
                                if (!e.target.value)
                                  update(req.id, { stock_food_id: null });
                                else {
                                  const [choice_id, stock_food_id] = JSON.parse(
                                    e.target.value,
                                  ) as [string, string];
                                  update(req.id, {
                                    choice_id,
                                    stock_food_id,
                                    explicit: true,
                                  });
                                }
                              }}
                            >
                              <option value="">Choose automatically</option>
                              {stock.options
                                .filter((o) => o.food_id)
                                .map((o) => (
                                  <option
                                    key={JSON.stringify([
                                      o.choice_id,
                                      o.food_id,
                                    ])}
                                    value={JSON.stringify([
                                      o.choice_id,
                                      o.food_id,
                                    ])}
                                  >
                                    {o.food} · {statusWord(o.status)}
                                  </option>
                                ))}
                            </select>
                          </label>
                        )}
                      <label>
                        Personal substitute (optional)
                        <input
                          value={s.substitute ?? ""}
                          maxLength={100}
                          onChange={(e) =>
                            update(req.id, {
                              substitute: e.target.value || null,
                              stock_food_id: null,
                              explicit: true,
                              substitution_factor: e.target.value
                                ? s.substitution_factor
                                : "1",
                            })
                          }
                        />
                      </label>
                      {s.substitute !== null && (
                        <label>
                          Substitute quantity multiplier
                          <input
                            value={s.substitution_factor}
                            maxLength={20}
                            onChange={(e) =>
                              update(req.id, {
                                substitution_factor: e.target.value,
                                explicit: true,
                              })
                            }
                          />
                        </label>
                      )}
                      <label>
                        Measurement context (optional)
                        <input
                          value={s.measurement_context ?? ""}
                          maxLength={300}
                          onChange={(e) =>
                            update(req.id, {
                              measurement_context: e.target.value,
                            })
                          }
                        />
                      </label>
                      <label>
                        Scaling for this requirement
                        <select
                          value={s.scale_mode}
                          onChange={(e) =>
                            update(req.id, {
                              scale_mode: e.target
                                .value as Selection["scale_mode"],
                            })
                          }
                        >
                          <option value="normal">
                            {req.recipe_scaling
                              ? "Use the recipe’s scaling"
                              : "Use cooking scale"}
                          </option>
                          <option value="fixed">Keep original amount</option>
                          <option value="custom">Custom multiplier</option>
                        </select>
                      </label>
                      {s.scale_mode === "custom" && (
                        <label>
                          Custom multiplier
                          <input
                            value={s.custom_factor}
                            maxLength={20}
                            onChange={(e) =>
                              update(req.id, { custom_factor: e.target.value })
                            }
                          />
                        </label>
                      )}
                    </fieldset>
                  );
                })}
                <PlanBatches
                  plan={plan}
                  choices={work.choices}
                  onChange={(choices) => amend({ choices })}
                  onMessage={setMessage}
                  onPreview={(choices) => {
                    amend({ choices });
                    if (!stale && !work.conflicts.length)
                      void perform(() => preview({ ...work, choices }));
                  }}
                />
                <button
                  disabled={stale || !!work.conflicts.length}
                  onClick={() => void perform(() => preview())}
                >
                  Preview plan
                </button>
                <button
                  disabled={stale || !!work.conflicts.length}
                  onClick={() => void perform(save)}
                >
                  Save cooking plan
                </button>
              </fieldset>
              {stale && (
                <section aria-label="Plan conflict">
                  <p role="alert">
                    The saved plan changed. Your edits are unsynced.
                  </p>
                  {!latest ? (
                    <button
                      onClick={() =>
                        void perform(async () => {
                          const next = await read<Plan>(url);
                          if (next) draft.review(next);
                        })
                      }
                    >
                      Compare latest plan
                    </button>
                  ) : (
                    <>
                      <p>
                        Latest revision {latest.revision_id} · plan version{" "}
                        {latest.version}
                      </p>
                      {latest.revision_id === plan.revision_id && (
                        <button
                          onClick={() => {
                            draft.keep();
                            setRefused(false);
                          }}
                        >
                          Keep my edits against latest plan
                        </button>
                      )}
                      <button
                        onClick={() => {
                          draft.start(latest);
                          settle();
                          setMessage("Latest plan loaded.");
                        }}
                      >
                        Use latest plan
                      </button>
                    </>
                  )}
                </section>
              )}
              {!!work.conflicts.length && (
                <section aria-label="Merged plan conflicts">
                  <p>
                    Independent changes were merged. Your values were kept for
                    these conflicts.
                  </p>
                  <ul>
                    {work.conflicts.map((c) => (
                      <li key={c.label}>
                        {c.label} · Yours {c.local} · Latest {c.remote}
                      </li>
                    ))}
                  </ul>
                  <button onClick={() => amend({ conflicts: [] })}>
                    Acknowledge conflict summary
                  </button>
                </section>
              )}
              {dirty ? (
                <p role="status">
                  Changes are unsynced. Save cooking plan to keep them, or retry
                  after reconnecting.
                </p>
              ) : (
                <p role="status">
                  {plan.version ? "Saved plan" : "Provisional plan"}
                </p>
              )}
              {onCook && (
                <StartFromPlan
                  recipe={recipe}
                  plan={plan}
                  unsaved={dirty || stale || !!work.conflicts.length}
                  onStarted={onCook}
                />
              )}
              {plan.stock_check && (
                <section aria-label="Stock readiness">
                  <h4>Stock readiness</h4>
                  <p>
                    Required · {plan.stock_check.required} · Selected extras ·{" "}
                    {plan.stock_check.optional}
                  </p>
                  {plan.stock_check.linked_unchecked && (
                    <p role="status">
                      Ingredients of linked recipes are not checked here or
                      added to groceries. Check them under Linked recipes.
                    </p>
                  )}
                  {plan.stock_check.search_limited && (
                    <p role="status">
                      Some competing choices need manual review.
                    </p>
                  )}
                  <ul>
                    {plan.stock_check.rows
                      .filter((r) => r.included)
                      .map((r) => (
                        <li key={r.requirement_id}>
                          {r.food} · {statusWord(r.status)}
                          {r.optional && " · Optional"}
                          {r.approximate && " · Estimated"}
                          {r.quantity_unverified &&
                            " · Presence only, quantity unverified"}
                          {r.needed && (
                            <span>
                              {" "}
                              · Need{" "}
                              {[
                                ...new Set(
                                  r.needed.map((n) => readable(n, r.unit)),
                                ),
                              ].join("–")}{" "}
                              {r.unit}
                            </span>
                          )}
                          {r.allocated !== null && (
                            <span>
                              {" "}
                              · Allocated {readable(r.allocated, r.unit)}{" "}
                              {r.unit}
                            </span>
                          )}
                          {r.shortfall && r.shortfall !== "0" && (
                            <span>
                              {" "}
                              · Shortfall {readable(r.shortfall, r.unit)}{" "}
                              {r.unit}
                            </span>
                          )}
                          {!!r.stock_detail.length && (
                            <ul>
                              {r.stock_detail.map((b, i) => (
                                <li key={i}>
                                  Recorded {recorded(b.value, b.unit)} {b.state}{" "}
                                  {b.basis}
                                  {b.stale
                                    ? " · Count required"
                                    : b.estimated
                                      ? " · Estimated"
                                      : ""}
                                </li>
                              ))}
                            </ul>
                          )}
                        </li>
                      ))}
                  </ul>
                  <h4>Grocery suggestions</h4>
                  {!plan.stock_check.suggestions.length && (
                    <p>
                      {plan.stock_check.linked_unchecked
                        ? "No purchases suggested for this recipe’s own lines."
                        : "No purchases suggested."}
                    </p>
                  )}
                  <ul>
                    {plan.stock_check.suggestions.map((s, i) => (
                      <li key={i}>
                        {s.food}
                        {s.shortfall &&
                          " · " +
                            readable(s.shortfall, s.unit) +
                            " " +
                            (s.unit ?? "")}
                        {s.optional && " · Optional"}
                        {s.uncertain && " · Uncertain"}
                      </li>
                    ))}
                  </ul>
                  <button
                    disabled={busy || dirty || !plan.version}
                    onClick={() => void perform(createGroceries)}
                  >
                    Create or open grocery list
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => void perform(listGroceries)}
                  >
                    Browse grocery lists
                  </button>
                </section>
              )}
              {lists && (
                <section aria-label="Saved grocery lists">
                  <h4>Saved grocery lists</h4>
                  {!lists.length && <p>No saved lists.</p>}
                  {lists.map((d) => (
                    <button
                      key={d.id}
                      disabled={busy}
                      onClick={() => void perform(() => openGroceries(d.id))}
                    >
                      Open list · {d.created_at}
                    </button>
                  ))}
                </section>
              )}
              {groceries && (
                <GroceryDraftPanel
                  key={groceries.id}
                  initial={groceries}
                  onChange={(list) =>
                    setGroceries((held) =>
                      held?.id === groceries.id
                        ? list && newest(held, list)
                        : held,
                    )
                  }
                  onClose={() => setGroceries(null)}
                />
              )}
              <section
                aria-label="Cooking checklist"
                className="cooking-checklist"
              >
                <h4>Cooking checklist</h4>
                <p>
                  Checks are saved with the plan. Quantity controls never change
                  checks.
                </p>
                {(["ingredients", "steps"] as const).map((field) => (
                  <fieldset key={field} disabled={busy}>
                    <legend>
                      {field === "ingredients" ? "Ingredients" : "Steps"}
                    </legend>
                    {(plan.checklist?.[field] ?? recipe.document[field])
                      .filter((line) => line.id)
                      .map((line) => {
                        const id =
                          (field === "ingredients" ? "ingredient:" : "step:") +
                          line.id;
                        return (
                          <label key={id}>
                            <input
                              type="checkbox"
                              checked={work.checked.includes(id)}
                              onChange={(e) =>
                                amend({
                                  // In the server's order, so undoing a tick undoes the edit.
                                  checked: [
                                    ...work.checked.filter((c) => c !== id),
                                    ...(e.target.checked ? [id] : []),
                                  ].sort(),
                                })
                              }
                            />{" "}
                            {line.text}
                          </label>
                        );
                      })}
                  </fieldset>
                ))}
              </section>
              <h4>Planned requirements</h4>
              <ul>
                {plan.requirements
                  .filter((r) => r.included)
                  .map((r) => (
                    <li key={r.id}>
                      {r.food} · {r.estimated ? "Approximately " : ""}
                      {readableText(r.display)}
                      {r.practical && (
                        <span> · Practical suggestion · {r.practical}</span>
                      )}
                      {r.optional && <span> · Optional</span>}
                      {!!r.details?.length && (
                        <ul>
                          {r.details.map((detail, i) => (
                            <li key={i}>{readableDetail(detail)}</li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
              </ul>
              {!!plan.unresolved.length && (
                <>
                  <h4>Unresolved needs</h4>
                  <ul>
                    {plan.unresolved.map((r, i) => (
                      <li key={r.ingredient_id ?? i}>
                        {r.text}
                        {r.fragments?.map((fragment, j) => (
                          <span key={j}> · {fragment}</span>
                        ))}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <h4>Planned steps</h4>
              <ol>
                {plan.steps.map((s) => (
                  <li key={s.id}>
                    <span>{s.planned_text}</span>
                    {!!s.adjustments?.length && (
                      <ul>
                        {s.adjustments.map((a, i) => (
                          <li key={i}>
                            Plan adjustment · {readableAdjustment(a)}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ol>
              {!!plan.adjustments?.length && (
                <>
                  <h4>Plan adjustments</h4>
                  <ul>
                    {plan.adjustments.map((a, i) => (
                      <li key={i}>{readableAdjustment(a)}</li>
                    ))}
                  </ul>
                </>
              )}
              <p>
                Steps retain the source wording. Check adjustments against each
                step, especially when quantities or substitutions are mentioned.
              </p>
              {plan.stock_check && (
                <CookReviewPanel
                  recipeId={recipe.id}
                  revision={plan.revision_id}
                  currentRevision={recipe.revision_id}
                  version={plan.version}
                  choices={Object.fromEntries(
                    (plan.stock_check?.rows ?? []).map((r) => [
                      r.requirement_id,
                      [r.choice_id, r.food_id],
                    ]),
                  )}
                  disabled={busy || dirty || !!recipe.archived}
                  onPropose={onPropose}
                />
              )}
              <button
                disabled={busy || !!work.conflicts.length}
                onClick={() =>
                  void perform(async () => {
                    if (dirty) {
                      const next = await read<Plan>(url);
                      if (next) draft.review(next);
                    } else await load();
                  })
                }
              >
                Reload saved plan
              </button>
              {!!plan.version &&
                (confirmDiscard ? (
                  <div>
                    <p>
                      Discard your saved choices and return to the current
                      recipe?
                    </p>
                    <button
                      disabled={busy}
                      onClick={() => void perform(discard)}
                    >
                      Confirm discard plan
                    </button>
                    <button
                      disabled={busy}
                      onClick={() => setConfirmDiscard(false)}
                    >
                      Cancel discard
                    </button>
                  </div>
                ) : (
                  <button
                    disabled={busy}
                    onClick={() => setConfirmDiscard(true)}
                  >
                    Discard saved plan
                  </button>
                ))}
            </>
          )}
        </>
      )}
    </section>
  );
}
