import { useEffect, useRef, useState } from "react";
import { request, RequestError, SessionChangedError, type Recipe } from "./api";
import { readPrivateDraft, removePrivateDraft, writePrivateDraft } from "./draftStorage";
import { newDishId, planOf, reviewPlan, type MealDish, type MealPlan, type MealSelection, type MealSummary,
  type Requirement, type Review, type ReviewedDish, type SavedMeal, type StoredMeal } from "./mealApi";
import "./MealEditor.css";

/** A save that was sent and not yet acknowledged. Its key replays it. */
type Pending = { signature: string; method: "POST" | "PUT"; path: string;
  body: MealPlan & { operation_id: string; version?: number };
  /** The draft's dish IDs, by position, when this was sent. Save as sends new ones. */
  from: string[] };
type Working = MealPlan & { id: string | null; version: number };
type Stored = { draft: Working; saved: SavedMeal | null; pending: Pending | null };
type Change = { kind: string; field?: string; before?: unknown; after?: unknown };

const blank = (): Working => ({ id: null, version: 0, name: "", multiplier: "1", dishes: [] });
const scopeOf = (id: string | null) => "meal:" + (id ?? "new");
/** The server stores every field of a choice, in its own order, so fill both sides before comparing. */
const unchosen = { included: true, inclusion_explicit: false, explicit: false, stock_food_id: null, substitute: null,
  substitution_factor: "1", scale_mode: "normal", custom_factor: "1", measurement_context: "" };
const comparable = (plan: MealPlan) => JSON.stringify({ ...planOf(plan), dishes: planOf(plan).dishes.map(dish => ({
  ...dish, selections: Object.keys(dish.selections).sort()
    .map(id => [id, { ...unchosen, ...dish.selections[id] }]) })) });
const samePlan = (a: MealPlan, b: MealPlan) => comparable(a) === comparable(b);
/** Whether `stored` is what the unacknowledged replacement `sent` would have written. */
function wrote(sent: Pending, stored: StoredMeal) {
  if (sent.method !== "PUT" || stored.version !== sent.body.version! + 1) return false;
  return samePlan(stored, { ...sent.body, name: sent.body.name.trim(), dishes: sent.body.dishes.map((dish, i) =>
    dish.id.startsWith("temp:") ? { ...dish, id: stored.dishes[i]?.id } : dish) });
}
/** The draft, now standing on an acknowledged save of `sent`. */
function adopt(working: Working, sent: Pending, result: SavedMeal): Working {
  const names = new Map(sent.from.map((id, i) => [id, result.dishes[i].id]));
  return { ...working, id: result.id, version: result.version,
    dishes: working.dishes.map(d => ({ ...d, id: names.get(d.id) ?? d.id })) };
}
const wording = (value: unknown) => {
  if (!value || typeof value !== "object") return value === undefined ? "" : String(value);
  const item = value as { text?: string; title?: string; label?: string };
  return item.text ?? item.title ?? item.label ?? "";
};

export function MealEditor({ onClose, onOpenRecipe, onUnauthorized }: {
  onClose: () => void; onOpenRecipe: (id: string) => void; onUnauthorized: () => void;
}) {
  const [meals, setMeals] = useState<MealSummary[]>([]);
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [draft, setDraft] = useState<Working | null>(null);
  const [saved, setSaved] = useState<SavedMeal | null>(null);
  const [conflict, setConflict] = useState<StoredMeal | null>(null);
  const [review, setReview] = useState<{ plan: string; result: Review } | null>(null);
  // The last known state of each dish, so its controls stay while a newer review is on its way.
  const [known, setKnown] = useState<Record<string, ReviewedDish>>({});
  const [changes, setChanges] = useState<{ dish: string; items: Change[] } | null>(null);
  const [replacing, setReplacing] = useState<string | null>(null);
  const [reviewRound, setReviewRound] = useState(0);
  const [unstored, setUnstored] = useState(false);
  const [error, setError] = useState("");
  // Kept apart from a refused save, which a later review must not erase.
  const [reviewError, setReviewError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<Pending | null>(null);
  const restoreKeys = useRef<Record<string, string>>({});
  const running = useRef(false);
  const mounted = useRef(true);
  const token = sessionStorage.getItem("platform-token");

  const current = () => mounted.current && token === sessionStorage.getItem("platform-token");
  function fail(e: unknown, report = setError) {
    if (e instanceof SessionChangedError || !current()) return;
    if (e instanceof RequestError && e.status === 401) onUnauthorized();
    report(e instanceof Error ? e.message : "Request failed");
  }
  async function perform(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true; setBusy(true); setError(""); setMessage("");
    try { await action(); } catch (e) { fail(e); }
    finally { running.current = false; if (mounted.current) setBusy(false); }
  }
  async function load() {
    const [list, library] = await Promise.all([request<MealSummary[]>("/meals"), request<Recipe[]>("/recipes")]);
    if (!current()) return;
    setMeals(list); setRecipes(library);
  }
  useEffect(() => {
    mounted.current = true;
    void load().catch(e => fail(e));
    const kept = readPrivateDraft<Stored>(scopeOf(null), "0", token);
    if (kept) show(kept.value);
    return () => { mounted.current = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function show(next: Stored, latest: StoredMeal | null = null) {
    pending.current = next.pending;
    setDraft(next.draft); setSaved(next.saved); setConflict(latest);
    setReview(null); setKnown({}); setChanges(null); setReplacing(null); setUnstored(false); setReviewError("");
    // The plan may read the same as the last one reviewed.
    setReviewRound(n => n + 1);
  }

  const dirty = !!draft && !samePlan(draft, saved ?? blank());
  // Keep unsaved work in this tab, and say so when the tab cannot.
  useEffect(() => {
    if (!draft) return;
    const scope = scopeOf(draft.id);
    if (!dirty && !pending.current) {
      removePrivateDraft(scope, String(draft.version));
      setUnstored(false);
      return;
    }
    setUnstored(!writePrivateDraft<Stored>(scope, String(draft.version), token,
      { draft, saved, pending: pending.current }));
  }, [draft, saved, dirty, token]);

  const plan = draft ? JSON.stringify([draft.multiplier, draft.dishes]) : "";
  useEffect(() => {
    if (!draft) return;
    let active = true;
    reviewPlan(draft.multiplier, draft.dishes).then(result => {
      if (!active || !current()) return;
      setReview({ plan, result });
      setKnown(before => ({ ...before, ...Object.fromEntries(result.dishes.map(d => [d.id, d])) }));
      setReviewError("");
    }).catch(e => { if (active) fail(e, setReviewError); });
    return () => { active = false; };
  }, [plan, reviewRound]); // eslint-disable-line react-hooks/exhaustive-deps

  function forget(meal: Working) {
    removePrivateDraft(scopeOf(meal.id), String(meal.version));
  }

  async function open(id: string) {
    const stored = await request<StoredMeal>("/meals/" + id);
    if (!current()) return;
    const meal: SavedMeal = { id: stored.id, version: stored.version, ...planOf(stored) };
    const kept = readPrivateDraft<Stored>(scopeOf(id), String(stored.version), token);
    if (!kept) return show({ draft: meal, saved: meal, pending: null });
    const lost = kept.value.pending;
    // Our own save, whose reply never arrived. Later edits stay on top of it.
    if (lost && wrote(lost, stored)) {
      removePrivateDraft(scopeOf(id), kept.revision);
      return show({ draft: adopt(kept.value.draft, lost, meal), saved: meal, pending: null });
    }
    // A draft of an older version stays as it is until the user chooses.
    show(kept.value, kept.revision === String(stored.version) ? null : stored);
  }

  function update(fields: Partial<MealPlan>) {
    setMessage("");
    setDraft(before => before && { ...before, ...fields });
  }
  function updateDish(id: string, fields: Partial<MealDish>) {
    setMessage("");
    setDraft(before => before && { ...before, dishes: before.dishes.map(d => d.id === id ? { ...d, ...fields } : d) });
  }
  function move(index: number, step: number) {
    if (!draft) return;
    const dishes = [...draft.dishes];
    [dishes[index], dishes[index + step]] = [dishes[index + step], dishes[index]];
    update({ dishes });
  }
  function pinned(recipeId: string) {
    const recipe = recipes.find(r => r.id === recipeId);
    return recipe && { recipe_id: recipe.id, revision_id: recipe.revision_id };
  }
  function add(recipeId: string) {
    const recipe = pinned(recipeId);
    if (!draft || !recipe) return;
    update({ dishes: [...draft.dishes,
      { id: newDishId(), ...recipe, included: true, factor: "1", selections: {} }] });
  }
  /** Requirement IDs belong to one recipe, so another recipe keeps none of the choices. */
  function replace(id: string, recipeId: string) {
    const recipe = pinned(recipeId);
    if (!recipe) return;
    setReplacing(null); setChanges(null);
    updateDish(id, { ...recipe, selections: {} });
  }
  function choose(dish: MealDish, requirement: Requirement, fields: Partial<MealSelection>) {
    const before = dish.selections[requirement.id] ?? { choice_id: requirement.choices[0].id };
    updateDish(dish.id, { selections: { ...dish.selections, [requirement.id]: { ...before, ...fields } } });
  }

  async function compare(dish: ReviewedDish) {
    const items = await request<Change[]>(`/recipes/${dish.recipe_id}/compare?before=` +
      `${encodeURIComponent(dish.revision_id)}&after=${encodeURIComponent(dish.current!.revision_id)}`);
    if (current()) setChanges({ dish: dish.id, items });
  }
  async function accept(dish: MealDish, state: ReviewedDish) {
    const moved = { ...dish, revision_id: state.current!.revision_id };
    const result = await reviewPlan("1", [{ ...moved, factor: "1" }]);
    if (!current()) return;
    const gone = result.dishes[0].incompatible;
    updateDish(dish.id, { revision_id: moved.revision_id,
      selections: Object.fromEntries(Object.entries(dish.selections).filter(([id]) => !gone.includes(id))) });
    setChanges(null);
    if (gone.length) setMessage("Cleared choices that no longer fit: " +
      gone.map(id => state.requirements.find(r => r.id === id)?.original ?? id).join(", "));
  }
  async function restore(state: ReviewedDish) {
    const revision = state.current!.revision_id;
    const key = restoreKeys.current[state.recipe_id + revision] ??= crypto.randomUUID();
    await request(`/recipes/${state.recipe_id}/unarchive`, "POST", { operation_id: key, base_revision: revision });
    delete restoreKeys.current[state.recipe_id + revision];
    if (current()) { setReviewRound(n => n + 1); await load(); }
  }

  /**
   * Updates the draft this tab holds after `sending` is answered. This screen may have closed
   * and another taken over, so anything it did not send stays as it is.
   */
  function settle(sending: Pending, working: Working, drop: boolean) {
    const scope = scopeOf(working.id), version = String(working.version);
    const held = readPrivateDraft<Stored>(scope, version, token);
    if (held?.revision !== version || held.value.pending?.body.operation_id !== sending.body.operation_id) return;
    if (!drop) writePrivateDraft<Stored>(scope, version, token, { ...held.value, pending: null });
    // Later edits stay, with the request, so the next save replays it and then sends them.
    else if (samePlan(held.value.draft, working)) removePrivateDraft(scope, version);
  }

  /** `keep` leaves the draft in the tab, for edits this request did not carry. */
  async function send(sending: Pending, working: Working, keep = false) {
    pending.current = sending;
    writePrivateDraft<Stored>(scopeOf(working.id), String(working.version), token,
      { draft: working, saved, pending: sending });
    let result: SavedMeal;
    try {
      result = await request<SavedMeal>(sending.path, sending.method, sending.body);
    } catch (e) {
      if (e instanceof RequestError && e.status >= 400 && e.status < 500) {
        pending.current = null;
        settle(sending, working, false);
        const moved = (e.detail as { version?: number } | undefined)?.version;
        if (e.status === 409 && moved && working.id) {
          const latest = await request<StoredMeal>("/meals/" + working.id);
          if (current()) setConflict(latest);
        }
      }
      throw e;
    }
    pending.current = null;
    settle(sending, working, !keep);
    return current() ? result : null;
  }

  async function save(asNew: boolean) {
    if (!draft) return;
    let working = draft;
    if (!working.name.trim()) throw new Error("Name the meal before saving.");
    const build = (from: Working, copy: boolean): Pending => {
      const create = copy || !from.id;
      const sent = planOf(from);
      if (copy) sent.dishes = sent.dishes.map(d => ({ ...d, id: newDishId() }));
      return { signature: JSON.stringify([create, from.id, from.version, planOf(from)]),
        method: create ? "POST" : "PUT", path: create ? "/meals" : "/meals/" + from.id,
        from: from.dishes.map(d => d.id),
        body: { operation_id: crypto.randomUUID(), ...sent, ...(create ? {} : { version: from.version }) } };
    };
    let copy = asNew && !!working.id;
    const lost = pending.current;
    if (lost && lost.signature !== build(working, copy).signature) {
      // A lost Save as leaves the open meal as it was. Only another Save as moves on to the copy.
      const aside = lost.method === "POST" && !!working.id && !asNew;
      const result = await send(lost, working, true);
      if (!result) return;
      if (!aside) {
        forget(working);
        working = adopt(working, lost, result);
        setSaved(result); setDraft(working);
        // A lost create already made the meal these edits were meant for.
        if (lost.method === "POST") copy = false;
        if (!copy && samePlan(working, result)) { forget(working); return finish(result); }
      }
    }
    const next = pending.current ?? build(working, copy);
    const result = await send(next, working);
    if (result) await finish(result);
  }
  async function finish(result: SavedMeal) {
    show({ draft: result, saved: result, pending: null });
    setMessage("Meal saved.");
    await load().catch(e => fail(e, () => setError("The meal was saved, but the list could not reload.")));
  }

  function keepDraft() {
    if (!draft || !conflict) return;
    forget(draft);
    // The request that met the conflict was refused. A recovered one is out of date too.
    pending.current = null;
    const held = new Set(conflict.dishes.map(d => d.id));
    setDraft({ ...draft, version: conflict.version,
      dishes: draft.dishes.map(d => held.has(d.id) || d.id.startsWith("temp:") ? d : { ...d, id: newDishId() }) });
    setSaved({ id: conflict.id, version: conflict.version, ...planOf(conflict) });
    setConflict(null); setError("");
  }
  function takeSaved() {
    if (!draft || !conflict) return;
    forget(draft);
    const meal = { id: conflict.id, version: conflict.version, ...planOf(conflict) };
    show({ draft: meal, saved: meal, pending: null });
    setError("");
  }
  function discard() {
    if (!draft) return;
    // The saved meal to go back to is the newer one.
    if (conflict) return takeSaved();
    forget(draft);
    pending.current = null;
    if (saved) show({ draft: saved, saved, pending: null });
    else setDraft(null);
  }

  const title = (dish: MealDish) => {
    const state = known[dish.id];
    if (state?.recipe_id === dish.recipe_id) return (state.current ?? state.reviewed)?.title ?? "Missing recipe";
    return recipes.find(r => r.id === dish.recipe_id)?.document.title ?? "Recipe";
  };
  const fresh = review?.plan === plan ? review.result : null;
  const problems = fresh && !fresh.ready ? fresh.dishes.flatMap((dish, i) => !dish.included ? [] : [
    ...dish.flags.map(flag => `dish ${i + 1}: ${title(dish)} ` + (flag === "changed" ? "needs its changes reviewed"
      : flag === "archived" ? "needs restoring, replacing or omitting" : "needs replacing or omitting")),
    ...(dish.incompatible.length ? [`dish ${i + 1}: ${title(dish)} needs a new choice`] : []),
  ]) : [];
  if (fresh && !fresh.ready && !fresh.dishes.some(d => d.included)) problems.push("include at least one dish");

  const picker = (label: string, onPick: (id: string) => void) => <label>{label}
    <select value="" onChange={e => onPick(e.target.value)}>
      <option value="">Choose a recipe</option>
      {recipes.map(r => <option key={r.id} value={r.id}>{r.document.title}</option>)}
    </select>
  </label>;

  return <section aria-label="Meals" className="meal-editor">
    <h2>Meals</h2>
    <button type="button" onClick={onClose}>Back to library</button>
    {error && <p role="alert">{error}</p>}
    {reviewError && <p role="alert">{reviewError}</p>}
    {message && <p role="status">{message}</p>}
    <fieldset disabled={busy} className="session">
      {!draft ? <>
        <button type="button" onClick={() => show(readPrivateDraft<Stored>(scopeOf(null), "0", token)?.value
          ?? { draft: blank(), saved: null, pending: null })}>New meal</button>
        <h3>Saved meals</h3>
        {meals.length ? <ul>{meals.map(m => <li key={m.id}>
          <button type="button" onClick={() => void perform(() => open(m.id))}>
            {m.name} ({m.dish_count} {m.dish_count === 1 ? "dish" : "dishes"})
          </button>
        </li>)}</ul> : <p>No saved meals.</p>}
      </> : <>
        <button type="button" onClick={() => { setDraft(null); setError(""); setReviewError(""); void load().catch(e => fail(e)); }}>All meals</button>
        <h3>{saved ? "Saved meal" : "One-off meal"}</h3>
        {(dirty || !saved) && <p>Not saved to the household{dirty ? " · unsaved changes" : ""}.</p>}
        {unstored && <p role="alert">This tab cannot keep a copy. The plan is unsaved and will be lost if you leave.</p>}
        {conflict && <section aria-label="Saved version" className="meal-conflict">
          <p>This meal was saved elsewhere. Your draft is unchanged. The saved version is:</p>
          <p>{conflict.name} · meal × {conflict.multiplier}</p>
          <ol>{conflict.dishes.map(d => <li key={d.id}>
            {(d.current ?? d.reviewed)?.title ?? "Missing recipe"} × {d.factor}{d.included ? "" : " (omitted)"}
          </li>)}</ol>
          <button type="button" onClick={keepDraft}>Keep my draft</button>
          <button type="button" onClick={takeSaved}>Use the saved meal</button>
        </section>}
        <label>Meal name<input value={draft.name} maxLength={300}
          onChange={e => update({ name: e.target.value })} /></label>
        <label>Meal multiplier<input value={draft.multiplier} maxLength={20}
          onChange={e => update({ multiplier: e.target.value })} /></label>
        <ol className="meal-dishes">{draft.dishes.map((dish, index) => {
          const name = `dish ${index + 1}: ${title(dish)}`;
          const state = known[dish.id]?.recipe_id === dish.recipe_id && known[dish.id].revision_id === dish.revision_id
            ? known[dish.id] : undefined;
          const counted = fresh?.dishes[index];
          return <li key={dish.id}>
            <h4>{title(dish)}</h4>
            {!dish.included && <p>Omitted from this meal.</p>}
            {state?.flags.includes("missing") && <p className="meal-flag">Missing recipe. Replace or omit it.</p>}
            {state?.flags.includes("changed") && <p className="meal-flag">
              Changed: revision {state.current?.number} is newer than the reviewed revision {state.reviewed?.number}.
              <button type="button" onClick={() => void perform(() => compare(state))}>Review changes to {name}</button>
            </p>}
            {changes?.dish === dish.id && state?.current && <section aria-label={"Changes to " + name}>
              <ul>{changes.items.map((change, i) => <li key={i}>{change.kind} {change.field} {wording(change.before)}
                {change.after !== undefined && " → " + wording(change.after)}</li>)}</ul>
              <button type="button" onClick={() => void perform(() => accept(dish, state))}>
                Use current revision for {name}
              </button>
            </section>}
            {state?.flags.includes("archived") && <p className="meal-flag">
              Archived recipe.
              <button type="button" onClick={() => void perform(() => restore(state))}>Restore recipe for {name}</button>
            </p>}
            <label><input type="checkbox" checked={dish.included}
              onChange={e => updateDish(dish.id, { included: e.target.checked })} /> Include {name}</label>
            <label>Factor for {name}<input value={dish.factor} maxLength={20}
              onChange={e => updateDish(dish.id, { factor: e.target.value })} /></label>
            {counted && <p>Effective factor {counted.effective_factor}×</p>}
            {state?.requirements.map(requirement => {
              const selection = dish.selections[requirement.id];
              return <div key={requirement.id}>
                {state.incompatible.includes(requirement.id) && <p className="meal-flag">
                  The choice for {requirement.original} no longer fits. Choose again.
                </p>}
                {requirement.choices.length > 1 && <label>Choice for {requirement.original} in {name}
                  <select value={selection?.choice_id ?? requirement.choices[0].id}
                    onChange={e => choose(dish, requirement, { choice_id: e.target.value, explicit: true })}>
                    {requirement.choices.map(c => <option key={c.id} value={c.id}>{c.food}</option>)}
                  </select>
                </label>}
                {requirement.optional && <label><input type="checkbox" checked={selection?.included ?? true}
                  onChange={e => choose(dish, requirement,
                    { included: e.target.checked, inclusion_explicit: true })} /> Include
                  optional {requirement.original} in {name}</label>}
              </div>;
            })}
            <button type="button" disabled={index === 0} onClick={() => move(index, -1)}>Move up {name}</button>
            <button type="button" disabled={index === draft.dishes.length - 1}
              onClick={() => move(index, 1)}>Move down {name}</button>
            <button type="button" aria-expanded={replacing === dish.id}
              onClick={() => setReplacing(replacing === dish.id ? null : dish.id)}>Replace {name}</button>
            <button type="button" onClick={() => update({ dishes: draft.dishes.filter(d => d.id !== dish.id) })}>
              Remove {name}
            </button>
            {!state?.flags.includes("missing") &&
              <button type="button" onClick={() => onOpenRecipe(dish.recipe_id)}>Open recipe for {name}</button>}
            {replacing === dish.id && picker("Replacement for " + name, id => replace(dish.id, id))}
          </li>;
        })}</ol>
        {picker("Add a dish", add)}
        {fresh && <p role="status">{fresh.ready ? "Ready to use." : "Not ready: " + problems.join("; ") + "."}</p>}
        <button type="button" onClick={() => void perform(() => save(false))}>Save meal</button>
        {draft.id && <button type="button" onClick={() => void perform(() => save(true))}>Save as new meal</button>}
        {dirty && <button type="button" onClick={discard}>Discard changes</button>}
      </>}
    </fieldset>
  </section>;
}
