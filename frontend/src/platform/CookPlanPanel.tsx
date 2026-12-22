import { useEffect, useRef, useState } from "react";
import { request, RequestError, type Document, type Recipe } from "./api";
import {
  readPrivateDraft,
  removePrivateDraft,
  writePrivateDraft,
} from "./draftStorage";
import { mergeValue, mergeChecks, type DraftConflict } from "./draftMerge";
import { CookReviewPanel } from "./CookReviewPanel";
import {
  GroceryDraftPanel,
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
  id: string;
  line_id: string;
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
  estimated: boolean;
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
  engineering_inputs?: Array<{
    action_id: string;
    source: string;
    source_id: string;
    resolved_quantity: string | null;
    action_label: string;
    source_label: string;
    omitted?: boolean;
  }>;
  adjustments: string[];
  unresolved: Array<{ line_id: string; text: string; fragments?: string[] }>;
};

export function CookPlanPanel({
  recipe,
  onUnauthorized,
  onPropose,
  onPlan,
}: {
  recipe: Recipe;
  onUnauthorized: () => void;
  onPropose?: (document: Document, reason: string) => void;
  onPlan?: (plan: Plan | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  // The recipe view shows the same choices as this panel, previewed or saved.
  useEffect(() => {
    if (plan) onPlan?.(plan);
  }, [plan]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onPlan?.(null), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [base, setBase] = useState<Plan | null>(null);
  const [conflicts, setConflicts] = useState<DraftConflict[]>([]);
  const [scale, setScale] = useState("1");
  const [selections, setSelections] = useState<Record<string, Selection>>({});
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [checked, setChecked] = useState<string[]>([]);
  const [choices, setChoices] = useState<ComponentChoice[]>([]);
  const [stale, setStale] = useState(false);
  const [latest, setLatest] = useState<Plan | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [draft, setDraft] = useState<GroceryDraft | null>(null);
  const [drafts, setDrafts] = useState<GrocerySummary[] | null>(null);
  const running = useRef(false);
  const pending = useRef<{ fingerprint: string; id: string } | null>(null);
  const token = sessionStorage.getItem("platform-token");
  const url = "/recipes/" + recipe.id + "/cook-plan";

  function accept(next: Plan, asBase = true) {
    if (token !== sessionStorage.getItem("platform-token")) return;
    if (asBase) {
      setBase(next);
      setConflicts([]);
    }
    setPlan(next);
    setScale(next.scale);
    setSelections(next.selections);
    setChecked(next.checked ?? []);
    setDirty(false);
    setChoices(typedChoices(next.component_choices));
    setStale(false);
    setLatest(null);
    setDraft(null);
    setDrafts(null);
  }
  async function perform(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (e) {
      if (
        e instanceof RequestError &&
        e.status === 401 &&
        token === sessionStorage.getItem("platform-token")
      )
        onUnauthorized();
      // A 409 that names paths means a linked recipe moved. The plan itself is still current.
      if (
        e instanceof RequestError &&
        e.status === 409 &&
        !(e.detail as { paths?: unknown } | undefined)?.paths
      )
        setStale(true);
      setError(e instanceof Error ? e.message : "Cooking plan failed");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  const scope = "plan:" + recipe.id;
  const revisionKey = (p: Plan) => p.revision_id + ":" + p.version;
  useEffect(() => {
    if (plan && dirty)
      writePrivateDraft(scope, plan.revision_id + ":" + plan.version, token, {
        plan,
        base,
        scale,
        selections,
        checked,
        choices,
        conflicts,
      });
  }, [
    plan,
    base,
    dirty,
    scope,
    token,
    scale,
    selections,
    checked,
    choices,
    conflicts,
  ]);
  async function load() {
    const next = await request<Plan>(url);
    if (token !== sessionStorage.getItem("platform-token")) return;
    const cached = readPrivateDraft<{
      plan: Plan;
      base?: Plan | null;
      scale: string;
      selections: Record<string, Selection>;
      checked: string[];
      choices?: ComponentChoice[];
      conflicts?: DraftConflict[];
    }>(scope, revisionKey(next), token);
    if (cached) {
      accept(cached.value.plan);
      setBase(cached.value.base ?? cached.value.plan);
      setConflicts(cached.value.conflicts ?? []);
      setScale(cached.value.scale);
      setSelections(cached.value.selections);
      setChecked(cached.value.checked);
      setDirty(true);
      setChoices(
        typedChoices(
          cached.value.choices ?? cached.value.plan.component_choices,
        ),
      );
      if (cached.revision !== revisionKey(next)) {
        setStale(true);
        setLatest(next);
      }
    } else accept(next);
    setConfirmDiscard(false);
  }
  useEffect(() => {
    if (open && !plan) void perform(load);
    // Loading is tied to opening this keyed panel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  function update(id: string, patch: Partial<Selection>) {
    setSelections((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
    setDirty(true);
    setMessage("");
  }
  function payload(linked = choices) {
    return {
      revision_id: plan!.revision_id,
      version: plan!.version,
      scale,
      selections,
      checked,
      // Leaving the field out keeps the saved choices, so send it only when the links were listed.
      ...(plan!.uses?.length ? { component_choices: linked } : {}),
    };
  }
  function changeChoices(next: ComponentChoice[]) {
    setChoices(next);
    setDirty(true);
    setMessage("");
  }
  function operation(value: unknown) {
    const fingerprint = JSON.stringify(value);
    if (!pending.current || pending.current.fingerprint !== fingerprint)
      pending.current = { fingerprint, id: crypto.randomUUID() };
    return pending.current.id;
  }
  async function preview(linked = choices) {
    accept(
      await request<Plan>(url + "/preview", "POST", payload(linked)),
      false,
    );
    // Preview is transient until explicitly saved.
    setDirty(true);
    setMessage("Preview updated. Save to keep these choices.");
  }
  async function save() {
    const body = payload();
    const result = await request<Plan>(url, "PUT", {
      ...body,
      operation_id: operation(["save", body]),
    });
    removePrivateDraft(scope, revisionKey(plan!));
    pending.current = null;
    accept(result);
    setMessage("Cooking plan saved.");
  }
  async function createDraft() {
    const body = { version: plan!.version };
    const next = await request<GroceryDraft>(url + "/groceries", "POST", {
      ...body,
      operation_id: operation(["groceries", body]),
    });
    if (token !== sessionStorage.getItem("platform-token")) return;
    pending.current = null;
    setDraft(next);
    setDrafts(null);
    setMessage("Grocery draft ready.");
  }
  async function listDrafts() {
    const list = await request<GrocerySummary[]>(
      "/groceries?recipe_id=" + encodeURIComponent(recipe.id),
    );
    if (token === sessionStorage.getItem("platform-token")) {
      setDrafts(list);
      setDraft(null);
    }
  }
  async function openDraft(id: string) {
    const next = await request<GroceryDraft>("/groceries/" + id);
    if (token === sessionStorage.getItem("platform-token")) {
      setDraft(next);
      setDrafts(null);
    }
  }
  async function discard() {
    const body = { version: plan!.version };
    await request(url, "DELETE", {
      ...body,
      operation_id: operation(["delete", body]),
    });
    removePrivateDraft(scope, revisionKey(plan!));
    pending.current = null;
    await load();
    setMessage("Saved plan discarded. Current recipe defaults loaded.");
  }
  function mergeLatest() {
    if (!base || !latest || !plan) return;
    const conflicts: DraftConflict[] = [];
    const mergedScale = mergeValue(
      base.scale,
      scale,
      latest.scale,
      "Cooking scale",
      conflicts,
    );
    const mergedSelections = { ...latest.selections };
    for (const req of latest.requirements) {
      if (
        !base.selections[req.id] ||
        !selections[req.id] ||
        !latest.selections[req.id]
      )
        continue;
      mergedSelections[req.id] = mergeSelection(
        base.selections[req.id],
        selections[req.id],
        latest.selections[req.id],
        req,
        conflicts,
      );
    }
    setChoices(
      mergeChoices(
        typedChoices(base.component_choices),
        choices,
        typedChoices(latest.component_choices),
        plan,
        conflicts,
      ),
    );
    removePrivateDraft(scope, revisionKey(plan));
    setPlan(latest);
    setBase(latest);
    setScale(mergedScale);
    setSelections(mergedSelections);
    setChecked(mergeChecks(base.checked ?? [], checked, latest.checked ?? []));
    setConflicts(conflicts);
    setLatest(null);
    setStale(false);
    setDirty(true);
    pending.current = null;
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
          {plan && (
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
                    value={scale}
                    maxLength={20}
                    onChange={(e) => {
                      setScale(e.target.value);
                      setDirty(true);
                      setMessage("");
                    }}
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
                          : readableFraction(
                              item.resolved_quantity ?? "Unknown quantity",
                            )}
                      </p>
                    ))}
                  </section>
                )}
                {plan.requirements.map((req, index) => {
                  const s = selections[req.id];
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
                        · Stock {stock?.status ?? "unknown"}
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
                                    {o.food} · {o.status}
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
                          <option value="normal">Use cooking scale</option>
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
                  choices={choices}
                  onChange={changeChoices}
                  onMessage={setMessage}
                  onPreview={(next) => {
                    changeChoices(next);
                    if (!stale && !conflicts.length)
                      void perform(() => preview(next));
                  }}
                />
                <button
                  disabled={stale || !!conflicts.length}
                  onClick={() => void perform(() => preview())}
                >
                  Preview plan
                </button>
                <button
                  disabled={stale || !!conflicts.length}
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
                          setLatest(await request<Plan>(url));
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
                        <button onClick={mergeLatest}>
                          Keep my edits against latest plan
                        </button>
                      )}
                      <button
                        onClick={() => {
                          removePrivateDraft(scope, revisionKey(plan));
                          accept(latest);
                          setMessage("Latest plan loaded.");
                        }}
                      >
                        Use latest plan
                      </button>
                    </>
                  )}
                </section>
              )}
              {!!conflicts.length && (
                <section aria-label="Merged plan conflicts">
                  <p>
                    Independent changes were merged. Your values were kept for
                    these conflicts.
                  </p>
                  <ul>
                    {conflicts.map((c) => (
                      <li key={c.label}>
                        {c.label} · Yours {c.local} · Latest {c.remote}
                      </li>
                    ))}
                  </ul>
                  <button onClick={() => setConflicts([])}>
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
                          {r.food} · {r.status}
                          {r.optional && " · Optional"}
                          {r.estimated && " · Estimated"}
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
                                  Recorded {readable(b.value, b.unit)} {b.unit}{" "}
                                  {b.state} {b.basis}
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
                    onClick={() => void perform(createDraft)}
                  >
                    Create or open grocery draft
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => void perform(listDrafts)}
                  >
                    Browse grocery drafts
                  </button>
                </section>
              )}
              {drafts && (
                <section aria-label="Saved grocery drafts">
                  <h4>Saved grocery drafts</h4>
                  {!drafts.length && <p>No saved drafts.</p>}
                  {drafts.map((d) => (
                    <button
                      key={d.id}
                      disabled={busy}
                      onClick={() => void perform(() => openDraft(d.id))}
                    >
                      Open draft · {d.created_at}
                    </button>
                  ))}
                </section>
              )}
              {draft && (
                <GroceryDraftPanel
                  key={draft.id}
                  initial={draft}
                  onClose={() => setDraft(null)}
                  onUnauthorized={onUnauthorized}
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
                              checked={checked.includes(id)}
                              onChange={(e) => {
                                setChecked((previous) =>
                                  e.target.checked
                                    ? [...previous, id]
                                    : previous.filter((item) => item !== id),
                                );
                                setDirty(true);
                                setMessage("");
                              }}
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
                      <li key={r.line_id ?? i}>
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
                  onUnauthorized={onUnauthorized}
                />
              )}
              <button
                disabled={busy || !!conflicts.length}
                onClick={() =>
                  void perform(async () => {
                    if (dirty) {
                      setLatest(await request<Plan>(url));
                      setStale(true);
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
