import { useEffect, useRef, useState } from "react";
import { typedAmount } from "./readableAmount";
import { request, type Recipe } from "./api";
import { yieldText } from "./ComponentLinks";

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
  food_proposals?: number;
  challenge_candidates?: number;
  dependent_conversions?: number;
  dependent_recipes?: Parent[];
  dependent_meals?: Array<{ id: string; name: string }>;
  dependent_cook_plans?: number;
  dependent_grocery_drafts?: number;
  variants: string[];
  preserved_imports: string[];
  preserved_images?: string[];
  dependent_prompt_exchanges: Array<{ id: string; state: string }>;
  confirmation: string;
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
  const [deps, setDeps] = useState<Dependencies | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const mounted = useRef(false);
  const pending = useRef<{ signature: string; id: string } | null>(null);
  const base = "/recipes/" + recipe.id;

  useEffect(() => {
    mounted.current = true;
    let active = true;
    request<History>(base + "/history")
      .then((data) => {
        if (active) setHistory(data);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
      mounted.current = false;
    };
  }, [base, recipe.revision_id]);

  async function run(fn: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  async function act(action: string, fields: object = {}) {
    const signature = JSON.stringify([
      recipe.id,
      action,
      recipe.revision_id,
      fields,
    ]);
    if (pending.current?.signature !== signature)
      pending.current = { signature, id: crypto.randomUUID() };
    const token = sessionStorage.getItem("platform-token");
    const result = await request<Recipe | { removed: string }>(
      base + "/" + action,
      "POST",
      {
        operation_id: pending.current.id,
        base_revision: recipe.revision_id,
        ...fields,
      },
    );
    if (!mounted.current || token !== sessionStorage.getItem("platform-token"))
      return;
    pending.current = null;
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

  function displayChanges(items: Change[]) {
    return items.length ? (
      <ul>
        {items.map((change, i) => (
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
        ))}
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
                const token = sessionStorage.getItem("platform-token");
                const latest = await request<Recipe>(base);
                if (
                  mounted.current &&
                  token === sessionStorage.getItem("platform-token")
                )
                  onChange(latest);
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
                    await request<Change[]>(
                      base +
                        "/compare?before=" +
                        encodeURIComponent(before) +
                        "&after=" +
                        encodeURIComponent(after),
                    ),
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
                  act("fork", {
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
            Restore to library
          </button>
        ) : (
          <>
            <button
              onClick={() =>
                void run(async () =>
                  setArchivePreview(
                    await request<Dependencies>(base + "/dependencies"),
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
                      These meals use it and will ask to restore, replace or
                      omit it.
                    </p>
                    {mealList(archivePreview.dependent_meals)}
                  </>
                )}
                {!!archivePreview.dependent_prompt_exchanges.length && (
                  <p>
                    Restore the recipe to resume editing its{" "}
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
                  setDeps(await request<Dependencies>(base + "/dependencies"));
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
                {!!deps.preserved_images?.length && (
                  <p>
                    Its source image and transcription stay until you remove
                    them.
                  </p>
                )}
                {!!deps.food_proposals && (
                  <p>
                    Its food and measurement reviews are removed with it (
                    {deps.food_proposals}).
                  </p>
                )}
                {!!deps.challenge_candidates && (
                  <p>
                    Its saved examples of unknown wording are removed with it (
                    {deps.challenge_candidates}).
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
                {!!deps.dependent_cook_plans && (
                  <p>
                    Cooking plans block removal ({deps.dependent_cook_plans}).
                    Discard them first.
                  </p>
                )}
                {!!deps.dependent_grocery_drafts && (
                  <p>
                    Grocery drafts block removal (
                    {deps.dependent_grocery_drafts}). Remove them first.
                  </p>
                )}
                {!!deps.variants.length && (
                  <p>
                    Removal is blocked while variants depend on this recipe.
                  </p>
                )}
                {!!deps.dependent_conversions && (
                  <p>
                    Open conversion reviews block removal (
                    {deps.dependent_conversions}). Finish or cancel them first.
                  </p>
                )}
                {!!deps.dependent_prompt_exchanges.length && (
                  <p>
                    Linked prompt exchanges block removal (
                    {deps.dependent_prompt_exchanges.length}).
                  </p>
                )}
                <label>
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />
                  Confirm permanent removal
                </label>
                <button
                  disabled={
                    !confirmed ||
                    !!deps.dependent_conversions ||
                    !!deps.dependent_recipes ||
                    !!deps.dependent_meals ||
                    !!deps.dependent_cook_plans ||
                    !!deps.dependent_grocery_drafts ||
                    !!deps.variants.length ||
                    !!deps.dependent_prompt_exchanges.length
                  }
                  onClick={() =>
                    void run(() =>
                      act("purge", { confirmation: deps.confirmation }),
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
