import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { IngredientReview } from "./IngredientReview";
import { CatalogPanel } from "./Catalog";
import { StockPanel } from "./StockPanel";
import { PreferencesPanel } from "./PreferencesPanel";
import { EvaluationPanel } from "./EvaluationPanel";
import { InterchangePanel, type InterchangeFormat } from "./InterchangePanel";
import "./platform.css";
import {
  canonicalizeDraftGroups,
  groupTitle,
  reconcileDraftWithLatest,
  adoptIdentities,
  request,
  RequestError,
  SessionChangedError,
  updateLineGroup,
  type Document,
  type Recipe,
  type Line,
} from "./api";
import { ImportWorkspace } from "./ImportWorkspace";
import { ImageOrigin, ImageReview } from "./ImageReview";
import { HistoryPanel } from "./HistoryPanel";
import { RefreshPanel } from "./RefreshPanel";
import { MeasurementPanel } from "./MeasurementPanel";
import { QuickQuantity } from "./QuickQuantity";
import { clearPrivateDrafts, readPrivateDraft, removePrivateDraft, writePrivateDraft } from "./draftStorage";
import { CookPlanPanel } from "./CookPlanPanel";
import { RecipeFormat, type CookPlanView } from "./RecipeFormat";
import { EngineeringEditor, EngineeringSummary } from "./EngineeringEditor";
import { ConversionReview } from "./ConversionReview";
import { FoodResolutionPanel } from "./FoodResolutionPanel";
import { ComponentLinks, ComponentSummary } from "./ComponentLinks";
import { KitchenControls } from "./KitchenControls";
import { PromoteGroup } from "./PromoteGroup";

type RecipeSavePayload = { operation_id: string; document: Document | null; base_revision: string | null; reason?: string };
type PendingSave = { signature: string; id: string; payload?: RecipeSavePayload };

type InterchangeView = {
  mode: "import" | "edit" | "export";
  format: InterchangeFormat;
  content: string;
};

const empty = (): Document => ({
  version: 1,
  title: "",
  ingredients: [],
  steps: [],
});

function groupRecipes(recipes: Recipe[]) {
  const groups = new Map<string, { title: string; recipes: Recipe[] }>();
  for (const recipe of recipes) {
    const id = recipe.family_id ?? recipe.id;
    const group = groups.get(id) ?? { title: recipe.family_title ?? recipe.document.title, recipes: [] };
    group.recipes.push(recipe);
    groups.set(id, group);
  }
  return [...groups.entries()];
}

/** The sign-in that started a request is over, so its outcome is not this page's to report. */
const sessionEnded = (e: unknown) =>
  e instanceof SessionChangedError || (e instanceof RequestError && e.status === 401);

export function App() {
  const [signedIn, setSignedIn] = useState(
    !!sessionStorage.getItem("platform-token"),
  );
  const [livePlan, setLivePlan] = useState<{ key: string; plan: CookPlanView } | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [current, setCurrent] = useState<Recipe | null>(null);
  const [document, setDocument] = useState<Document | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [latest, setLatest] = useState<Recipe | null>(null);
  const [busy, setBusy] = useState(false);
  const [offline, setOffline] = useState(() => !navigator.onLine);
  const [connectionFailed, setConnectionFailed] = useState(false);
  useEffect(() => {
    const online = () => setOffline(false);
    const offline = () => setOffline(true);
    window.addEventListener("online", online); window.addEventListener("offline", offline);
    return () => { window.removeEventListener("online", online); window.removeEventListener("offline", offline); };
  }, []);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [converting, setConverting] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [stockOpen, setStockOpen] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [evaluationsOpen, setEvaluationsOpen] = useState(false);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [saveReason, setSaveReason] = useState("");
  const [cacheRevision, setCacheRevision] = useState<string | null>(null);
  const [editFocus, setEditFocus] = useState<number | null>(null);
  useEffect(() => {
    if (document && editFocus !== null) {
      window.document.getElementById("ingredient-edit-" + editFocus)?.focus();
      setEditFocus(null);
    }
  }, [document, editFocus]);
  const token = sessionStorage.getItem("platform-token");
  const cacheScope = "recipe:" + (current?.id ?? "new");
  useEffect(() => {
    if (!signedIn || !document || !cacheRevision) return;
    const base = current?.document ?? empty();
    if (JSON.stringify(document) === JSON.stringify(base) && !saveReason && !pending.current) removePrivateDraft(cacheScope, cacheRevision);
    else writePrivateDraft(cacheScope, cacheRevision, token, { document, reason: saveReason, pending: pending.current, base: draftBase.current });
  }, [signedIn, document, cacheRevision, cacheScope, token, current, saveReason]);
  const running = useRef(false);
  const pending = useRef<PendingSave | null>(null);
  // The saved document the draft's edits start from. It outlives the recipe on screen.
  const draftBase = useRef<Document | undefined>(undefined);
  const [importing, setImporting] = useState(false);
  const [importId, setImportId] = useState<string | null>(null);
  // An image source to open, or null for the list.
  const [images, setImages] = useState<{ id: string | null } | null>(null);
  const [paste, setPaste] = useState<"ingredients" | "steps" | null>(null);
  const [kitchenView, setKitchenView] = useState(false);
  const [lines, setLines] = useState("");
  const [interchange, setInterchange] = useState<InterchangeView | null>(null);

  function clearDraft() {
    setKitchenView(false);
    setCacheRevision(null);
    setHistoryOpen(false);
    setConverting(false);
    setCatalogOpen(false);
    setPreferencesOpen(false);
    setEvaluationsOpen(false);
    setSaveReason("");
    setDocument(null);
    setImporting(false);
    setImportId(null);
    setImages(null);
    setLatest(null);
    setPaste(null);
    setLines("");
    setInterchange(null);
    setError("");
    setNotice("");
    pending.current = null;
    draftBase.current = undefined;
  }

  function clearSession() {
    clearPrivateDrafts();
    sessionStorage.removeItem("platform-token");
    clearDraft();
    setSignedIn(false);
    setCurrent(null);
    setLivePlan(null);
    setRecipes([]);
    setUsername("");
    setPassword("");
    setCode("");
    setLoaded(false);
    setIncludeArchived(false);
  }

  async function signOut() {
    try {
      await request("/logout", "POST");
    } catch {
      throw new Error(
        "Signed out on this device. Server session revocation could not be confirmed.",
      );
    } finally {
      clearSession();
    }
  }

  async function run(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setError("");
    setBusy(true);
    try {
      await action();
      setConnectionFailed(false);
    } catch (e) {
      // Whoever is signed in now did not start this.
      if (e instanceof SessionChangedError) return;
      if (e instanceof TypeError) setConnectionFailed(true);
      if (signedIn && e instanceof RequestError && e.status === 401)
        clearSession();
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  async function interchangeRequest<T>(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<T> {
    const token = sessionStorage.getItem("platform-token");
    try {
      const result = await request<T>(path, method, body);
      if (token !== sessionStorage.getItem("platform-token")) throw new Error("Session changed");
      return result;
    } catch (e) {
      if (token === sessionStorage.getItem("platform-token") && signedIn && e instanceof RequestError && e.status === 401) {
        clearSession();
        setError(e.message);
      }
      throw e;
    }
  }
  async function list() {
    setRecipes(await request<Recipe[]>("/recipes" + (includeArchived ? "?include_archived=true" : "")));
    setLoaded(true);
  }
  async function login(register: boolean) {
    const result = await request<{ token: string }>(
      register ? "/register" : "/login",
      "POST",
      { username, password },
      register ? code : undefined,
    );
    clearPrivateDrafts();
    sessionStorage.setItem("platform-token", result.token);
    setPassword("");
    setSignedIn(true);
    await list();
  }
  function openEditor(recipe: Recipe | null, proposed?: Document, reason = "") {
    clearDraft();
    setCurrent(recipe);
    const revision = recipe?.revision_id ?? "new";
    const cached = readPrivateDraft<{ document: Document; reason: string; pending?: PendingSave | null; base?: Document }>("recipe:" + (recipe?.id ?? "new"), revision, token);
    draftBase.current = cached ? cached.value.base : recipe?.document;
    setCacheRevision(cached?.revision ?? revision);
    setDocument(cached?.value.document ?? proposed ?? recipe?.document ?? empty());
    setSaveReason(cached?.value.reason ?? reason);
    pending.current = cached?.value.pending ?? null;
    if (cached && cached.revision !== revision && recipe) setLatest(recipe);
  }
  function discardEditor() {
    if (cacheRevision) removePrivateDraft(cacheScope, cacheRevision);
    clearDraft();
  }
  /** Resolves to the saved recipe only when `stay` kept the editor open on it. */
  async function save(stay = false) {
    if (latest) throw new Error("Review the latest revision before saving your draft.");
    if (window.document.querySelector("[data-ingredient-review-open]")) {
      throw new Error("Apply or cancel the open ingredient review before saving.");
    }
    const normalizedDocument = document
      ? canonicalizeDraftGroups(document)
      : null;
    const signature = JSON.stringify([
      current?.id,
      current?.revision_id,
      normalizedDocument, saveReason,
    ]);
    const retryPrevious = !!pending.current?.payload && pending.current.signature !== signature;
    if (!pending.current || (!pending.current.payload && pending.current.signature !== signature))
      pending.current = { signature, id: crypto.randomUUID() };
    const operation = pending.current;
    const payload = operation.payload ?? {
      operation_id: operation.id,
      document: normalizedDocument,
      ...(saveReason ? { reason: saveReason } : {}),
      base_revision: current?.revision_id ?? null,
    };
    operation.payload = payload;
    if (cacheRevision && document) writePrivateDraft(cacheScope, cacheRevision, token, { document, reason: saveReason, pending: operation, base: draftBase.current });
    let saved: Recipe;
    try {
      saved = await request<Recipe>(
        current ? "/recipes/" + current.id : "/recipes",
        current ? "PUT" : "POST",
        payload,
      );
    } catch (error) {
      if (error instanceof RequestError && error.status >= 400 && error.status < 500) {
        pending.current = null;
        if (cacheRevision && document) writePrivateDraft(cacheScope, cacheRevision, token, { document, reason: saveReason, base: draftBase.current });
      }
      if (current && error instanceof RequestError && error.status === 409) {
        setLatest(await request<Recipe>("/recipes/" + current.id));
      }
      throw error;
    }
    if (cacheRevision) removePrivateDraft(cacheScope, cacheRevision);
    pending.current = null;
    if (retryPrevious) {
      draftBase.current = saved.document;
      const sent = payload.document;
      if (sent) setDocument(draft => draft && adoptIdentities(draft, sent, saved.document));
      setCurrent(saved); setCacheRevision(saved.revision_id); setLatest(saved);
      await list();
      return;
    }
    pending.current = null;
    setSaveReason("");
    setLatest(null);
    setCurrent(saved);
    if (stay) {
      draftBase.current = saved.document;
      setDocument(saved.document);
      setCacheRevision(saved.revision_id);
    } else {
      setCacheRevision(null);
      setDocument(null);
    }
    await list().catch(failed => {
      if (!stay || sessionEnded(failed)) throw failed;
      setError("The recipe was saved, but the library could not reload.");
    });
    return stay ? saved : undefined;
  }
  async function saveAndStay() {
    let saved: Recipe | null = null;
    await run(async () => { saved = (await save(true)) ?? null; });
    return saved;
  }
  const unsaved = !!document && !!current &&
    (!!saveReason || JSON.stringify(document) !== JSON.stringify(current.document));
  async function promoted(id: string) {
    discardEditor();
    setCurrent(null);
    setNotice("Group promoted into a linked recipe.");
    try {
      setCurrent(await request<Recipe>("/recipes/" + id));
      await list();
    } catch (e) {
      if (sessionEnded(e)) throw e;
      setError("The group was promoted, but this page could not reload it.");
    }
  }
  async function reloadParent() {
    if (!current) return;
    const saved = await request<Recipe>("/recipes/" + current.id);
    if (unsaved) {
      setLatest(saved);
      return;
    }
    draftBase.current = saved.document;
    setCurrent(saved);
    setDocument(saved.document);
    setCacheRevision(saved.revision_id);
  }
  function changeLine(
    field: "ingredients" | "steps",
    index: number,
    value: string,
  ) {
    if (!document) return;
    setDocument({
      ...document,
      [field]: document[field].map((line, i) =>
        i === index ? { ...line, text: value } : line,
      ),
    });
  }
  function reviewBlocksChange() {
    if (!window.document.querySelector("[data-ingredient-review-open]")) return false;
    setError("Apply or cancel the open ingredient review before moving or removing lines.");
    return true;
  }
  function move(field: "ingredients" | "steps", index: number, offset: number) {
    if (!document) return;
    if (reviewBlocksChange()) return;
    const lines = [...document[field]];
    [lines[index], lines[index + offset]] = [
      lines[index + offset],
      lines[index],
    ];
    setDocument({ ...document, [field]: lines });
  }
  // The recipe itself is on screen, not an editor or another panel.
  const reading = signedIn && !!current && !evaluationsOpen && !preferencesOpen && !stockOpen && !catalogOpen
    && !images && !importing && !interchange && !document && !converting && !historyOpen;
  // Kitchen view hides these rather than unmounting them, so unsaved work stays.
  const kitchen = reading && kitchenView;
  useEffect(() => {
    if (!reading) setKitchenView(false);
  }, [reading]);
  return (
    <main>
      <h1 hidden={kitchen}>Stockpot</h1>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {signedIn && (offline || connectionFailed) && <p role="status">Connection interrupted. Loaded content remains available. Unsaved changes are unsynced.{" "}
        <button type="button" onClick={() => void run(list)}>Retry connection</button></p>}
      {!signedIn ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => login(false));
          }}
        >
          <h2>Sign in</h2>
          <label>
            Username
            <input
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </label>
          <label>
            Password
            <input
              required
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <label>
            Registration code
            <input
              type="password"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
          <button disabled={busy}>Sign in</button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(() => login(true))}
          >
            Register
          </button>
        </form>
      ) : (
        <>
        {/* Outside the fieldset, so exit works while a request is pending. */}
        {reading && current && (
          <KitchenControls key={current.id} open={kitchenView} onOpenChange={setKitchenView}
            onUnauthorized={clearSession} />
        )}
        <fieldset disabled={busy} className="session">
          <button hidden={kitchen} onClick={() => void run(signOut)}>Sign out</button>
          {!loaded && !kitchen && (
            <button onClick={() => void run(list)}>Load library</button>
          )}
          {evaluationsOpen ? (
            <EvaluationPanel onClose={() => setEvaluationsOpen(false)} onUnauthorized={clearSession} />
          ) : preferencesOpen ? (
            <PreferencesPanel onClose={() => setPreferencesOpen(false)} onUnauthorized={clearSession} />
          ) : stockOpen ? (
            <StockPanel onClose={() => setStockOpen(false)} />
          ) : catalogOpen ? (
            <CatalogPanel onClose={() => setCatalogOpen(false)} onRecipe={id => void run(async () => {
              const recipe = await request<Recipe>("/recipes/" + id);
              clearDraft(); setCurrent(recipe);
            })} />
          ) : importing ? (
            <ImportWorkspace
              initialId={importId}
              onClose={() => {
                setImporting(false);
                setImportId(null);
                void run(list);
              }}
            />
          ) : images ? (
            <ImageReview
              key={images.id ?? "all"}
              initialId={images.id}
              onUnauthorized={clearSession}
              onClose={() => { setImages(null); void run(list); }}
              onManual={() => openEditor(null)}
              onRecipe={(id, convert) => void run(async () => {
                setCurrent(await request<Recipe>("/recipes/" + id));
                setImages(null);
                setConverting(convert);
              })}
            />
          ) : interchange ? (
            <InterchangePanel<Recipe>
              mode={interchange.mode}
              initialFormat={interchange.format}
              initialContent={interchange.content}
              recipeId={current?.id}
              baseRevision={current?.revision_id}
              recipeTitle={current?.document.title}
              requestFn={interchangeRequest}
              onSaved={async (saved) => {
                setInterchange(null);
                setCurrent(saved);
                void run(list);
              }}
              onCancel={() => setInterchange(null)}
            />
          ) : document ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => { await save(); });
              }}
            >
              <h2>{current ? "Edit recipe" : "New recipe"}</h2>
              <label>
                Title
                <input
                  required
                  maxLength={300}
                  value={document.title}
                  onChange={(e) =>
                    setDocument({ ...document, title: e.target.value })
                  }
                />
              </label>
              <label>Source measurement convention<select value={document.convention ?? ""}
                onChange={e => setDocument({ ...document, convention: (e.target.value || null) as Document["convention"] })}>
                <option value="">Unknown</option><option value="us_customary">US customary</option>
                <option value="metric">Metric</option><option value="uk">UK imperial</option>
              </select></label>
              {(["ingredients", "steps"] as const).map((field) => (
                <fieldset key={field}>
                  <legend>
                    {field === "ingredients" ? "Ingredients" : "Steps"}
                  </legend>
                  {document[field].map((line, index) => (
                    <div key={line.id ?? "new-" + index}>
                      <label>
                        {field === "ingredients" ? "Ingredient" : "Step"}{" "}
                        {index + 1}
                        <textarea
                          id={field === "ingredients" ? "ingredient-edit-" + index : undefined}
                          required
                          value={line.text}
                          onChange={(e) =>
                            changeLine(field, index, e.target.value)
                          }
                        />
                      </label>
                      <label>
                        Group (optional)
                        <input
                          value={groupTitle(document, field, line)}
                          maxLength={300}
                          onChange={(e) =>
                            setDocument(
                              updateLineGroup(
                                document,
                                field,
                                index,
                                e.target.value,
                              ),
                            )
                          }
                        />
                      </label>
                      {field === "ingredients" && <IngredientReview line={line} onApply={interpretation =>
                        setDocument({ ...document, ingredients: document.ingredients.map((item, i) => i === index ? { ...item, interpretation } : item) })
                      } />}
                      <button
                        type="button"
                        disabled={index === 0}
                        onClick={() => move(field, index, -1)}
                      >
                        Move up
                      </button>
                      <button
                        type="button"
                        disabled={index === document[field].length - 1}
                        onClick={() => move(field, index, 1)}
                      >
                        Move down
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (reviewBlocksChange()) return;
                          const removed = document[field][index].id;
                          const graph = document.engineering;
                          const affected = graph?.actions.filter(a => field === "steps" ? a.step_id === removed
                            : a.inputs.some(i => i.source === "ingredient" && i.source_id === removed)) ?? [];
                          const allocations = affected.flatMap(a => a.inputs
                            .filter(i => i.source === "ingredient" && (field === "steps" || i.source_id === removed))
                            .map(i => a.label + " · " + (document.ingredients.find(l => l.id === i.source_id)?.text ?? "missing ingredient")));
                          if (affected.length && !window.confirm("Affected actions: " + affected.map(a => a.label).join(", ")
                            + (allocations.length ? "; allocations: " + allocations.join(", ") : "") + ". Keep as draft for repair?")) return;
                          setDocument({
                            ...document,
                            ...(graph && affected.length ? { engineering: { ...graph, complete: false } } : {}),
                            [field]: document[field].filter(
                              (_, i) => i !== index,
                            ),
                          });
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                  {paste === field ? (
                    <div>
                      <label>
                        One item per line
                        <textarea
                          value={lines}
                          onChange={(e) => setLines(e.target.value)}
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setDocument({
                            ...document,
                            [field]: [
                              ...document[field],
                              ...lines
                                .split(/\r?\n/)
                                .filter((l) => l.trim())
                                .map((text) => ({ id: null, text })),
                            ],
                          });
                          setLines("");
                          setPaste(null);
                        }}
                      >
                        Insert lines
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setLines("");
                          setPaste(null);
                        }}
                      >
                        Cancel paste
                      </button>
                    </div>
                  ) : (
                    <button type="button" onClick={() => setPaste(field)}>
                      Paste {field}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setDocument({
                        ...document,
                        [field]: [...document[field], { id: null, text: "" }],
                      })
                    }
                  >
                    Add {field === "ingredients" ? "ingredient" : "step"}
                  </button>
                </fieldset>
              ))}
              {latest && (
                <section aria-label="Latest saved revision">
                  <h3>Latest saved revision {latest.number}</h3>
                  <p>{latest.document.title}</p>
                  <h4>Ingredients</h4>
                  <ul>
                    {latest.document.ingredients.map((line) => {
                      const label = groupTitle(
                        latest.document,
                        "ingredients",
                        line,
                      );
                      return (
                        <li key={line.id}>
                          {label && <strong>{label} · </strong>}
                          {line.text}
                        </li>
                      );
                    })}
                  </ul>
                  <h4>Steps</h4>
                  <ol>
                    {latest.document.steps.map((line) => {
                      const label = groupTitle(latest.document, "steps", line);
                      return (
                        <li key={line.id}>
                          {label && <strong>{label} · </strong>}
                          {line.text}
                        </li>
                      );
                    })}
                  </ol>
                  <button
                    type="button"
                    onClick={() => {
                      if (!document || latest.id !== current?.id) return;
                      setDocument(
                        reconcileDraftWithLatest(document, latest.document, draftBase.current),
                      );
                      draftBase.current = latest.document;
                      if (cacheRevision) removePrivateDraft(cacheScope, cacheRevision);
                      setCacheRevision(latest.revision_id);
                      setCurrent(latest);
                      setLatest(null);
                      setError("");
                    }}
                  >
                    Keep my draft against this revision
                  </button>
                </section>
              )}
              <EngineeringEditor document={document} onChange={setDocument} />
              <ComponentLinks key={current?.id ?? "new"} document={document} recipeId={current?.id}
                onChange={setDocument} onUnauthorized={clearSession}
                promote={<PromoteGroup document={document} recipe={current} dirty={unsaved} awaitingReview={!!latest}
                  onSave={saveAndStay} onRun={run} onPromoted={promoted} onReload={() => void run(reloadParent)}
                  onUnauthorized={clearSession} />} />
              <label>Revision reason (optional)<input value={saveReason} onChange={e => setSaveReason(e.target.value)} /></label>
              {cacheRevision && <p role="status">{latest ? "Unsynced draft needs revision review." : "Draft changes are stored in this tab until saved."}</p>}
              <button disabled={busy || !!latest}>Save recipe</button>
              <button type="button" onClick={discardEditor}>
                Cancel
              </button>
            </form>
          ) : current && converting ? (
            <ConversionReview key={current.id} recipe={current} onUnauthorized={clearSession}
              onClose={() => void run(async () => {
                setCurrent(await request<Recipe>("/recipes/" + current.id));
                setConverting(false);
              })}
              onApproved={saved => { setCurrent(saved); setConverting(false); void run(list); }} />
          ) : current && historyOpen ? (
            <HistoryPanel key={current.id + current.revision_id + String(current.archived)} recipe={current}
              onChange={r => { setCurrent(r); setHistoryOpen(false); void run(list); }}
              onRemoved={() => { setCurrent(null); setHistoryOpen(false); void run(list); }}
              onClose={() => setHistoryOpen(false)}
              onOpen={id => void run(async () => {
                setCurrent(await request<Recipe>("/recipes/" + id));
                setHistoryOpen(false);
              })} />
          ) : current ? (
            <article>
              <h2>{current.document.title}</h2>
              <p>Revision {current.number}</p>
              <RecipeFormat recipe={current} onUnauthorized={clearSession} onRecipeRefresh={() => void run(async () => { setCurrent(await request<Recipe>("/recipes/" + current.id)); })}
                plan={livePlan?.key === current.id + ":" + current.revision_id ? livePlan.plan : null}
                onRepair={current.archived ? undefined : () => openEditor(current)}>
              {planNote => <>
              <h3>Ingredients</h3>
              {(() => {
                const groups = current.document.ingredient_groups ?? [];
                const groupMap = new Map(groups.map((g) => [g.id, g.title]));
                const renderItem = (l: Line) => (
                  <li key={l.id}>
                    {l.text}
                    {l.id && planNote(l.id)}
                    {l.id && !l.unresolved && !l.interpretation?.needs_review &&
                      (!l.interpretation?.source_text || l.interpretation.source_text === l.text) && !!l.interpretation?.requirements.length &&
                      <QuickQuantity key={current.revision_id + ":" + l.id} line={l} index={current.document.ingredients.findIndex(item => item.id === l.id)} recipe={current}
                        onUnauthorized={clearSession} onRefresh={() => void run(async () => { setCurrent(await request<Recipe>("/recipes/" + current.id)); })} />}
                    {(l.interpretation?.needs_review || (l.interpretation?.source_text && l.interpretation.source_text !== l.text)) &&
                      <span className="unresolved-tag"> (interpretation needs review)</span>}
                    {!!l.interpretation?.unresolved.length && <span className="unresolved-tag"> (partial interpretation)</span>}
                    {(l.unresolved || l.interpretation?.needs_review || !!l.interpretation?.unresolved.length ||
                      (l.interpretation?.source_text && l.interpretation.source_text !== l.text)) &&
                      <button type="button" hidden={kitchen} disabled={!!current.archived} onClick={() => {
                        openEditor(current); setEditFocus(current.document.ingredients.findIndex(item => item.id === l.id));
                      }}>Review ingredient</button>}
                    {l.unresolved && (
                      <span className="unresolved-tag">
                        {" "}
                        (unresolved — excluded from calculations)
                      </span>
                    )}
                    {l.id && <FoodResolutionPanel key={"food:" + current.id + ":" + current.revision_id + ":" + l.id}
                      recipe={current} line={l} hideActions={kitchen} onChange={setCurrent} onUnauthorized={clearSession}
                      onEdit={() => {
                        openEditor(current); setEditFocus(current.document.ingredients.findIndex(item => item.id === l.id));
                      }} />}
                  </li>
                );
                if (groups.length === 0) {
                  return <ul>{current.document.ingredients.map(renderItem)}</ul>;
                }
                const ungrouped = current.document.ingredients.filter(
                  (l) => !l.group || !groupMap.has(l.group),
                );
                return (
                  <>
                    {groups.map((g) => (
                      <div key={g.id}>
                        <h4>{g.title}</h4>
                        <ul>
                          {current.document.ingredients
                            .filter((l) => l.group === g.id)
                            .map(renderItem)}
                        </ul>
                      </div>
                    ))}
                    {ungrouped.length > 0 && (
                      <ul>{ungrouped.map(renderItem)}</ul>
                    )}
                  </>
                );
              })()}
              <h3>Steps</h3>
              {!current.document.steps.length && (
                <p role="status">Incomplete recipe · Steps are missing.</p>
              )}
              {(() => {
                const groups = current.document.instruction_groups ?? [];
                const groupMap = new Map(groups.map((g) => [g.id, g.title]));
                const renderStep = (l: Line) => (
                  <li key={l.id}>
                    {l.text}
                    {l.optional && (
                      <span className="optional-tag"> (optional)</span>
                    )}
                  </li>
                );
                if (groups.length === 0) {
                  return <ol>{current.document.steps.map(renderStep)}</ol>;
                }
                const ungrouped = current.document.steps.filter(
                  (l) => !l.group || !groupMap.has(l.group),
                );
                return (
                  <>
                    {groups.map((g) => (
                      <div key={g.id}>
                        <h4>{g.title}</h4>
                        <ol>
                          {current.document.steps
                            .filter((l) => l.group === g.id)
                            .map(renderStep)}
                        </ol>
                      </div>
                    ))}
                    {ungrouped.length > 0 && (
                      <ol>{ungrouped.map(renderStep)}</ol>
                    )}
                  </>
                );
              })()}
              </>}
              </RecipeFormat>
              <EngineeringSummary document={current.document} />
              <div className="linked-recipes">
              <ComponentSummary key={"links:" + current.id + ":" + current.revision_id} document={current.document}
                onUnauthorized={clearSession}
                onOpen={id => void run(async () => { setCurrent(await request<Recipe>("/recipes/" + id)); })} />
              </div>
              <div hidden={kitchen}>
              <CookPlanPanel key={"plan:" + current.id + ":" + current.revision_id} recipe={current} onUnauthorized={clearSession} onPlan={plan => setLivePlan(plan && { key: current.id + ":" + current.revision_id, plan })}
                onPropose={(draft, reason) => openEditor(current, draft, reason)} />
              <MeasurementPanel key={"measure:" + current.id + ":" + current.revision_id} recipe={current} onUnauthorized={clearSession}
                onRefresh={() => void run(async () => { setCurrent(await request<Recipe>("/recipes/" + current.id)); })} />
              {current.source_import_id && !current.archived && (
                <RefreshPanel key={"refresh:" + current.id} recipe={current}
                  onChange={r => setCurrent(r)} />
              )}
              {current.source_import_id && (
                <button
                  onClick={() => {
                    const id = current.source_import_id ?? null;
                    clearDraft();
                    setCurrent(null);
                    setImportId(id);
                    setImporting(true);
                  }}
                >
                  View import evidence
                </button>
              )}
              {current.source_image_id && <ImageOrigin key={current.source_image_id} id={current.source_image_id}
                onUnauthorized={clearSession} onOpen={() => {
                  const id = current.source_image_id ?? null;
                  clearDraft();
                  setCurrent(null);
                  setImages({ id });
                }} />}
              <button disabled={!!current.archived} onClick={() => setConverting(true)}>Convert to engineering</button>
              <button onClick={() => setHistoryOpen(true)}>History and lifecycle</button>
              <button
                disabled={!!current.archived}
                onClick={() => {
                  openEditor(current);
                }}
              >
                <span aria-hidden="true">✎ </span>Edit recipe
              </button>
              <details className="secondary-actions"><summary>⋯ More recipe actions</summary>
              <button
                disabled={!!current.archived}
                onClick={() =>
                  void run(async () => {
                    const exported = await request<{
                      format: InterchangeFormat;
                      content: string;
                    }>(`/recipes/${current.id}/export?format=yaml`);
                    setInterchange({
                      mode: "edit",
                      format: exported.format,
                      content: exported.content,
                    });
                  })
                }
              >
                Edit YAML / JSON
              </button>
              <button
                onClick={() =>
                  void run(async () => {
                    const exported = await request<{
                      format: InterchangeFormat;
                      content: string;
                    }>(`/recipes/${current.id}/export?format=yaml`);
                    setInterchange({
                      mode: "export",
                      format: exported.format,
                      content: exported.content,
                    });
                  })
                }
              >
                Export YAML
              </button>
              <button
                onClick={() =>
                  void run(async () => {
                    const exported = await request<{
                      format: InterchangeFormat;
                      content: string;
                    }>(`/recipes/${current.id}/export?format=json`);
                    setInterchange({
                      mode: "export",
                      format: exported.format,
                      content: exported.content,
                    });
                  })
                }
              >
                Export JSON
              </button>
              </details>
              <button
                onClick={() => {
                  clearDraft();
                  setCurrent(null);
                  void run(list);
                }}
              >
                Library
              </button>
              </div>
            </article>
          ) : (
            <section>
              <h2>Recipe library</h2>
              <button type="button" onClick={() => setCatalogOpen(true)}>Food catalog</button>
              <button type="button" onClick={() => setStockOpen(true)}>Food stock</button>
              <button type="button" onClick={() => setPreferencesOpen(true)}>Learning preferences</button>
              <button type="button" onClick={() => setEvaluationsOpen(true)}>Evaluation runs</button>
              <label><input type="checkbox" checked={includeArchived} onChange={e => {
                const checked = e.target.checked;
                setIncludeArchived(checked);
                void run(async () => {
                  setRecipes(await request<Recipe[]>("/recipes" + (checked ? "?include_archived=true" : "")));
                });
              }} /> Show archived recipes</label>
              <button
                onClick={() => {
                  openEditor(null);
                }}
              >
                New recipe
              </button>
              <button
                onClick={() => {
                  clearDraft();
                  setImporting(true);
                }}
              >
                Import recipe
              </button>
              <button type="button" onClick={() => { clearDraft(); setImages({ id: null }); }}>Recipe from an image</button>
              <details className="secondary-actions"><summary>⋯ Advanced import</summary>
              <button onClick={() => {
                clearDraft();
                setCurrent(null);
                setInterchange({ mode: "import", format: "yaml", content: "" });
              }}>Import YAML / JSON</button>
              </details>
              {groupRecipes(recipes).map(([id, group]) => <section key={id}>
                {(group.recipes.length > 1 || group.recipes[0].source_revision_id) && <h3>{group.title} family</h3>}
                <ul>{group.recipes.map(r => <li key={r.id}>
                  <button onClick={() => void run(async () =>
                    setCurrent(await request<Recipe>("/recipes/" + r.id))
                  )}>{r.document.title}{r.archived ? " (archived)" : ""}</button>
                </li>)}</ul>
              </section>)}
            </section>
          )}
        </fieldset>
        </>
      )}
    </main>
  );
}

const root = window.document.getElementById("root");
if (root) createRoot(root).render(<App />);
