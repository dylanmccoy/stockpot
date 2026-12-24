import { useEffect, useState } from "react";
import type { Recipe } from "./api";
import { typedAmount } from "./readableAmount";
import { yieldText } from "./ComponentLinks";
import { errorText, usePanelRequest } from "./usePanelRequest";

type Revision = {
  id: string;
  number: number;
  actor: string;
  created_at: string;
  reason: string | null;
  document: Recipe["document"];
  summary: Change[];
};
type Change = {
  kind: string;
  field?: string;
  before?: unknown;
  after?: unknown;
  from?: number;
  to?: number;
};
type Family = { id: string; title: string; archived: boolean };
type History = { current: string; revisions: Revision[]; related: Family[] };
type Parent = { id: string; title: string; current: boolean };
type Dependencies = {
  food_proposal_count?: number;
  challenge_candidate_count?: number;
  challenge_review_count?: number;
  dependent_engineering_conversion_count?: number;
  dependent_recipes?: Parent[];
  dependent_meals?: Array<{ id: string; name: string }>;
  dependent_cooking_plan_count?: number;
  dependent_grocery_list_count?: number;
  dependent_cook_session_count?: number;
  abandoned_cook_session_count?: number;
  finished_prompt_exchange_count?: number;
  variants: string[];
  preserved_imports: string[];
  preserved_image_count?: string[];
  dependent_prompt_exchanges: Array<{ id: string; state: string }>;
};
type Removal = Dependencies & {
  blocked_reason: string | null;
  preview_digest: string;
};

/** What a reader calls the fields that hold one number, with their unit. */
const NUMBERS: Record<string, [name: string, unit: string]> = {
  servings: ["Servings", ""],
  total_minutes: ["Total time", " min"],
};

/** The number in an amount, or undefined for wording such as "to taste". */
function measured(amount: {
  value?: string | null;
  min?: string | null;
  max?: string | null;
}) {
  if (amount.value) return typedAmount(amount.value);
  return amount.min
    ? typedAmount(amount.min) + "–" + typedAmount(amount.max ?? "")
    : undefined;
}

export function HistoryPanel({
  recipe,
  onChange,
  onRemoved,
  onOpen,
  onClose,
}: {
  recipe: Recipe;
  onChange: (recipe: Recipe) => void;
  onRemoved: () => void;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const [history, setHistory] = useState<History | null>(null);
  const [before, setBefore] = useState(recipe.revision_id);
  const [after, setAfter] = useState(recipe.revision_id);
  const [changes, setChanges] = useState<Change[] | null>(null);
  const [selected, setSelected] = useState(recipe.revision_id);
  const [reason, setReason] = useState("");
  const [title, setTitle] = useState("");
  const [archivePreview, setArchivePreview] = useState<Dependencies | null>(
    null,
  );
  const [deps, setDeps] = useState<Removal | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const { read, write, run, busy, error, setError } = usePanelRequest();
  const base = "/recipes/" + recipe.id;

  useEffect(() => {
    let active = true;
    read<History>(base + "/history")
      .then((data) => {
        if (active && data) setHistory(data);
      })
      .catch((e) => {
        if (active) setError(errorText(e));
      });
    return () => {
      active = false;
    };
  }, [base, read, setError, recipe.revision_id]);

  async function act(action: string, fields: object = {}) {
    const result = await write<Recipe | { removed: string }>(
      base + "/" + action,
      "POST",
      { base_revision: recipe.revision_id, ...fields },
    );
    if (!result) return;
    if ("removed" in result) onRemoved();
    else onChange(result);
  }

  function describe(value: unknown) {
    if (value && typeof value === "object" && "text" in value) {
      const line = value as {
        text: string;
        group?: string;
        unresolved?: boolean;
        optional?: boolean;
        interpretation?: {
          requirements: Array<{
            choices: Array<{
              food: string;
              amount: {
                value?: string;
                min?: string;
                max?: string;
                unit?: string;
                kind?: string;
                sum?: Array<{
                  value?: string;
                  min?: string;
                  max?: string;
                  unit?: string;
                }>;
              };
            }>;
          }>;
        };
      };
      const interpretation = line.interpretation?.requirements
        .map((r) =>
          r.choices
            .map((c) =>
              [
                c.amount.sum
                  ?.map((t) => [measured(t), t.unit].filter(Boolean).join(" "))
                  .join(" + ") ??
                  measured(c.amount) ??
                  c.amount.kind,
                c.amount.unit,
                c.food,
              ]
                .filter(Boolean)
                .join(" "),
            )
            .join(" or "),
        )
        .join("; ");
      return (
        (line.group ? line.group + " · " : "") +
        line.text +
        (line.unresolved ? " (unresolved)" : "") +
        (line.optional ? " (optional)" : "") +
        (interpretation ? " · Interpretation: " + interpretation : "")
      );
    }
    if (value && typeof value === "object" && "label" in value) {
      // An output or a linked use. Its household identifiers mean nothing to a reader.
      const entry = value as {
        label: string;
        amount?: string;
        unit?: string;
        yield?: { amount: string; unit: string };
      };
      return entry.amount
        ? typedAmount(entry.amount) + " " + entry.unit + " of " + entry.label
        : entry.label + " — " + yieldText(entry);
    }
    if (value && typeof value === "object" && "title" in value)
      return String(value.title);
    return typeof value === "string" ? value : JSON.stringify(value);
  }

  function displayNumber({ kind, field, before, after }: Change) {
    const [name, unit] = NUMBERS[field!];
    const values = [before, after]
      .filter((value) => value !== undefined)
      .map((value) => value + unit);
    return `${kind} ${name} ${values.join(" to ")}`;
  }

  function displayChanges(items: Change[]) {
    return items.length ? (
      <ul>
        {items.map((change, i) =>
          change.field && change.field in NUMBERS ? (
            <li key={i}>{displayNumber(change)}</li>
          ) : (
            <li key={i}>
              {change.kind} {change.field ?? ""}{" "}
              {change.from !== undefined && "from " + (change.from + 1)}{" "}
              {change.to !== undefined && "to " + (change.to + 1)}{" "}
              {change.before !== undefined && describe(change.before)}{" "}
              {change.after !== undefined && " to " + describe(change.after)}
              {(change.field === "outputs" || change.field === "components") &&
                change.before !== undefined &&
                change.after !== undefined &&
                describe(change.before) === describe(change.after) &&
                " (link details changed)"}
            </li>
          ),
        )}
      </ul>
    ) : (
      <p>No changes.</p>
    );
  }

  function parentList(parents: Parent[]) {
    return (
      <ul>
        {parents.map((p) => (
          <li key={p.id}>
            <button onClick={() => onOpen(p.id)}>
              {p.title}
              {p.current ? "" : " (earlier revision)"}
            </button>
          </li>
        ))}
      </ul>
    );
  }

  function mealList(meals: Array<{ id: string; name: string }>) {
    return (
      <ul>
        {meals.map((m) => (
          <li key={m.id}>{m.name}</li>
        ))}
      </ul>
    );
  }

  return (
    <section aria-label="Recipe history">
      <h2>History and related recipes</h2>
      <button disabled={busy} onClick={onClose}>
        Close history
      </button>
      {error && (
        <>
          <p role="alert">{error}</p>
          <button
            onClick={() =>
              void run(async () => {
                const latest = await read<Recipe>(base);
                if (latest) onChange(latest);
              })
            }
          >
            Refresh recipe
          </button>
        </>
      )}
      <fieldset disabled={busy}>
        {history && (
          <>
            <label>
              Revision to use
              <select
                value={selected}
                onChange={(e) => setSelected(e.target.value)}
              >
                {history.revisions.map((r) => (
                  <option key={r.id} value={r.id}>
                    Revision {r.number}
                  </option>
                ))}
              </select>
            </label>
            {history.revisions.map((r) => (
              <details key={r.id}>
                <summary>
                  Revision {r.number} by {r.actor} · {r.created_at}
                  {r.reason && " · " + r.reason}
                </summary>
                {displayChanges(r.summary)}
              </details>
            ))}
            {(["before", "after"] as const).map((which) => (
              <label key={which}>
                {which === "before" ? "Compare from" : "Compare to"}
                <select
                  value={which === "before" ? before : after}
                  onChange={(e) =>
                    which === "before"
                      ? setBefore(e.target.value)
                      : setAfter(e.target.value)
                  }
                >
                  {history.revisions.map((r) => (
                    <option key={r.id} value={r.id}>
                      Revision {r.number}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <button
              onClick={() =>
                void run(async () =>
                  setChanges(
                    (
                      await read<{ changes: Change[] }>(
                        base +
                          "/compare?before=" +
                          encodeURIComponent(before) +
                          "&after=" +
                          encodeURIComponent(after),
                      )
                    )?.changes ?? null,
                  ),
                )
              }
            >
              Compare revisions
            </button>
            {changes && (
              <section aria-label="Comparison">
                {displayChanges(changes)}
              </section>
            )}
            <label>
              Reason (optional)
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            <button
              disabled={!!recipe.archived}
              onClick={() =>
                void run(() =>
                  act("restore", {
                    revision_id: selected,
                    reason: reason || null,
                  }),
                )
              }
            >
              Restore selected revision
            </button>
            <label>
              Variant title (optional)
              <input value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <button
              disabled={!!recipe.archived}
              onClick={() =>
                void run(() =>
                  act("variants", {
                    revision_id: selected,
                    title: title || null,
                    reason: reason || null,
                  }),
                )
              }
            >
              Create variant
            </button>
            <h3>Related recipes</h3>
            <ul>
              {history.related.map((r) => (
                <li key={r.id}>
                  <button onClick={() => onOpen(r.id)}>
                    {r.title}
                    {r.archived ? " (archived)" : ""}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {recipe.archived ? (
          <button onClick={() => void run(() => act("unarchive"))}>
            Unarchive recipe
          </button>
        ) : (
          <>
            <button
              onClick={() =>
                void run(async () =>
                  setArchivePreview(
                    await read<Dependencies>(base + "/dependencies"),
                  ),
                )
              }
            >
              Archive recipe
            </button>
            {archivePreview && (
              <section>
                <p>
                  Archiving hides this recipe from new selections.{" "}
                  {archivePreview.variants.length} variants and{" "}
                  {archivePreview.preserved_imports.length} source imports
                  remain intact.
                </p>
                {!!archivePreview.dependent_recipes && (
                  <>
                    <p>
                      These recipes link to this one and will show it as
                      archived.
                    </p>
                    {parentList(archivePreview.dependent_recipes)}
                  </>
                )}
                {!!archivePreview.dependent_meals && (
                  <>
                    <p>
                      These meals use it and will ask to unarchive, replace or
                      omit it.
                    </p>
                    {mealList(archivePreview.dependent_meals)}
                  </>
                )}
                {!!archivePreview.dependent_prompt_exchanges.length && (
                  <p>
                    Unarchive the recipe to resume editing its{" "}
                    {archivePreview.dependent_prompt_exchanges.length} linked
                    prompt exchanges.
                  </p>
                )}
                <button onClick={() => void run(() => act("archive"))}>
                  Confirm archive
                </button>
                <button onClick={() => setArchivePreview(null)}>
                  Cancel archive
                </button>
              </section>
            )}
          </>
        )}
        {recipe.archived && (
          <>
            <button
              onClick={() =>
                void run(async () => {
                  setDeps(
                    await read<Removal>(base + "/purge/preview", {
                      base_revision: recipe.revision_id,
                    }),
                  );
                  setConfirmed(false);
                })
              }
            >
              Preview permanent removal
            </button>
            {deps && (
              <section>
                <p>
                  {deps.variants.length} dependent variants.{" "}
                  {deps.preserved_imports.length} source imports will be
                  preserved.
                </p>
                {!!deps.preserved_image_count?.length && (
                  <p>
                    Its source image and transcription stay until you remove
                    them.
                  </p>
                )}
                {!!deps.food_proposal_count && (
                  <p>
                    Its food and measurement reviews are removed with it (
                    {deps.food_proposal_count}).
                  </p>
                )}
                {!!deps.challenge_candidate_count && (
                  <p>
                    Its saved examples of unknown wording are removed with it (
                    {deps.challenge_candidate_count}).
                  </p>
                )}
                {!!deps.challenge_review_count && (
                  <p>
                    The reviews of those examples are removed too (
                    {deps.challenge_review_count}).
                  </p>
                )}
                {!!deps.dependent_recipes && (
                  <>
                    <p>
                      Removal is blocked while other recipes link to this one.
                    </p>
                    {parentList(deps.dependent_recipes)}
                  </>
                )}
                {!!deps.dependent_meals && (
                  <>
                    <p>
                      Removal is blocked while meals use this recipe. Replace or
                      remove it in them first.
                    </p>
                    {mealList(deps.dependent_meals)}
                  </>
                )}
                {!!deps.dependent_cooking_plan_count && (
                  <p>
                    Cooking plans block removal (
                    {deps.dependent_cooking_plan_count}). Discard them first.
                  </p>
                )}
                {!!deps.dependent_grocery_list_count && (
                  <p>
                    Grocery lists block removal (
                    {deps.dependent_grocery_list_count}
                    ). Remove them first.
                  </p>
                )}
                {!!deps.dependent_cook_session_count && (
                  <p>
                    Cook sessions in progress block removal (
                    {deps.dependent_cook_session_count}). Abandon them first.
                  </p>
                )}
                {!!deps.abandoned_cook_session_count && (
                  <p>
                    Its abandoned cook sessions are removed with it (
                    {deps.abandoned_cook_session_count}).
                  </p>
                )}
                {!!deps.variants.length && (
                  <p>
                    Removal is blocked while variants depend on this recipe.
                  </p>
                )}
                {!!deps.dependent_engineering_conversion_count && (
                  <p>
                    Open conversion drafts block removal (
                    {deps.dependent_engineering_conversion_count}). Finish or
                    cancel them first.
                  </p>
                )}
                {!!deps.dependent_prompt_exchanges.length && (
                  <p>
                    Unfinished prompt exchanges block removal (
                    {deps.dependent_prompt_exchanges.length}). Unarchive the
                    recipe, then use Convert to engineering to finish or discard
                    them.
                  </p>
                )}
                {!!deps.finished_prompt_exchange_count && (
                  <p>
                    Its finished prompt exchanges are removed with it (
                    {deps.finished_prompt_exchange_count}).
                  </p>
                )}
                {deps.blocked_reason && <p>{deps.blocked_reason}.</p>}
                <label>
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />
                  Confirm permanent removal
                </label>
                <button
                  disabled={!confirmed || !!deps.blocked_reason}
                  onClick={() =>
                    void run(() =>
                      act("purge", { preview_digest: deps.preview_digest }),
                    )
                  }
                >
                  Remove permanently
                </button>
              </section>
            )}
          </>
        )}
      </fieldset>
    </section>
  );
}
