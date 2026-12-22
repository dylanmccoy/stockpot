import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
// First, so each component's own styles come after the shared ones.
import "./platform.css";
import {
  adoptIdentities,
  canonicalizeDraftGroups,
  reconcileDraftWithLatest,
  request,
  RequestError,
  SessionChangedError,
  type Document,
  type Recipe,
} from "./api";
import { CatalogPanel } from "./Catalog";
import { ConversionReview } from "./ConversionReview";
import {
  clearPrivateDrafts,
  readPrivateDraft,
  removePrivateDraft,
  writePrivateDraft,
} from "./draftStorage";
import { EvaluationPanel } from "./EvaluationPanel";
import { HistoryPanel } from "./HistoryPanel";
import { ImageReview } from "./ImageReview";
import { ImportWorkspace } from "./ImportWorkspace";
import { InterchangePanel, type InterchangeFormat } from "./InterchangePanel";
import { KitchenControls } from "./KitchenControls";
import { MealEditor } from "./MealEditor";
import { forgetMealDrafts } from "./mealDrafts";
import { PreferencesPanel } from "./PreferencesPanel";
import { PromoteGroup } from "./PromoteGroup";
import { RecipeEditor } from "./RecipeEditor";
import type { CookPlanView } from "./RecipeFormat";
import { RecipeLibrary, type LibraryPanel } from "./RecipeLibrary";
import { RecipePage } from "./RecipePage";
import { SignIn, type SignInInput } from "./SignIn";
import { StockPanel } from "./StockPanel";

type RecipeSavePayload = {
  operation_id: string;
  document: Document | null;
  base_revision: string | null;
  reason?: string;
};
type PendingSave = {
  signature: string;
  id: string;
  payload?: RecipeSavePayload;
};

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

/** The sign-in that started a request is over, so its outcome is not this page's to report. */
const sessionEnded = (e: unknown) =>
  e instanceof SessionChangedError ||
  (e instanceof RequestError && e.status === 401);

export function App() {
  const [signedIn, setSignedIn] = useState(
    !!sessionStorage.getItem("platform-token"),
  );
  const [livePlan, setLivePlan] = useState<{
    key: string;
    plan: CookPlanView;
  } | null>(null);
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
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
    };
  }, []);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [converting, setConverting] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [stockOpen, setStockOpen] = useState(false);
  const [mealsOpen, setMealsOpen] = useState(false);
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
    if (
      JSON.stringify(document) === JSON.stringify(base) &&
      !saveReason &&
      !pending.current
    )
      removePrivateDraft(cacheScope, cacheRevision);
    else
      writePrivateDraft(cacheScope, cacheRevision, token, {
        document,
        reason: saveReason,
        pending: pending.current,
        base: draftBase.current,
      });
  }, [
    signedIn,
    document,
    cacheRevision,
    cacheScope,
    token,
    current,
    saveReason,
  ]);
  const running = useRef(false);
  const pending = useRef<PendingSave | null>(null);
  // The saved document the draft's edits start from. It outlives the recipe on screen.
  const draftBase = useRef<Document | undefined>(undefined);
  const [importing, setImporting] = useState(false);
  const [importId, setImportId] = useState<string | null>(null);
  // An image source to open, or null for the list.
  const [images, setImages] = useState<{ id: string | null } | null>(null);
  const [kitchenView, setKitchenView] = useState(false);
  const [interchange, setInterchange] = useState<InterchangeView | null>(null);

  function clearDraft() {
    setKitchenView(false);
    setCacheRevision(null);
    setHistoryOpen(false);
    setConverting(false);
    setCatalogOpen(false);
    setStockOpen(false);
    setMealsOpen(false);
    setPreferencesOpen(false);
    setEvaluationsOpen(false);
    setSaveReason("");
    setDocument(null);
    setImporting(false);
    setImportId(null);
    setImages(null);
    setLatest(null);
    setInterchange(null);
    setError("");
    setNotice("");
    pending.current = null;
    draftBase.current = undefined;
  }

  function clearSession() {
    clearPrivateDrafts();
    forgetMealDrafts();
    sessionStorage.removeItem("platform-token");
    clearDraft();
    setSignedIn(false);
    setCurrent(null);
    setLivePlan(null);
    setRecipes([]);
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
      if (token !== sessionStorage.getItem("platform-token"))
        throw new Error("Session changed");
      return result;
    } catch (e) {
      if (
        token === sessionStorage.getItem("platform-token") &&
        signedIn &&
        e instanceof RequestError &&
        e.status === 401
      ) {
        clearSession();
        setError(e.message);
      }
      throw e;
    }
  }
  async function list() {
    setRecipes(
      await request<Recipe[]>(
        "/recipes" + (includeArchived ? "?include_archived=true" : ""),
      ),
    );
    setLoaded(true);
  }
  async function login({ username, password, code }: SignInInput) {
    const register = code !== undefined;
    const result = await request<{ token: string }>(
      register ? "/register" : "/login",
      "POST",
      { username, password },
      code,
    );
    clearPrivateDrafts();
    sessionStorage.setItem("platform-token", result.token);
    setSignedIn(true);
    await list();
  }
  function openEditor(recipe: Recipe | null, proposed?: Document, reason = "") {
    clearDraft();
    setCurrent(recipe);
    const revision = recipe?.revision_id ?? "new";
    const cached = readPrivateDraft<{
      document: Document;
      reason: string;
      pending?: PendingSave | null;
      base?: Document;
    }>("recipe:" + (recipe?.id ?? "new"), revision, token);
    draftBase.current = cached ? cached.value.base : recipe?.document;
    setCacheRevision(cached?.revision ?? revision);
    setDocument(
      cached?.value.document ?? proposed ?? recipe?.document ?? empty(),
    );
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
    if (latest)
      throw new Error("Review the latest revision before saving your draft.");
    if (window.document.querySelector("[data-ingredient-review-open]")) {
      throw new Error(
        "Apply or cancel the open ingredient review before saving.",
      );
    }
    const normalizedDocument = document
      ? canonicalizeDraftGroups(document)
      : null;
    const signature = JSON.stringify([
      current?.id,
      current?.revision_id,
      normalizedDocument,
      saveReason,
    ]);
    const retryPrevious =
      !!pending.current?.payload && pending.current.signature !== signature;
    if (
      !pending.current ||
      (!pending.current.payload && pending.current.signature !== signature)
    )
      pending.current = { signature, id: crypto.randomUUID() };
    const operation = pending.current;
    const payload = operation.payload ?? {
      operation_id: operation.id,
      document: normalizedDocument,
      ...(saveReason ? { reason: saveReason } : {}),
      base_revision: current?.revision_id ?? null,
    };
    operation.payload = payload;
    if (cacheRevision && document)
      writePrivateDraft(cacheScope, cacheRevision, token, {
        document,
        reason: saveReason,
        pending: operation,
        base: draftBase.current,
      });
    let saved: Recipe;
    try {
      saved = await request<Recipe>(
        current ? "/recipes/" + current.id : "/recipes",
        current ? "PUT" : "POST",
        payload,
      );
    } catch (error) {
      if (
        error instanceof RequestError &&
        error.status >= 400 &&
        error.status < 500
      ) {
        pending.current = null;
        if (cacheRevision && document)
          writePrivateDraft(cacheScope, cacheRevision, token, {
            document,
            reason: saveReason,
            base: draftBase.current,
          });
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
      if (sent)
        setDocument(
          (draft) => draft && adoptIdentities(draft, sent, saved.document),
        );
      setCurrent(saved);
      setCacheRevision(saved.revision_id);
      setLatest(saved);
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
    await list().catch((failed) => {
      if (!stay || sessionEnded(failed)) throw failed;
      setError("The recipe was saved, but the library could not reload.");
    });
    return stay ? saved : undefined;
  }
  async function saveAndStay() {
    let saved: Recipe | null = null;
    await run(async () => {
      saved = (await save(true)) ?? null;
    });
    return saved;
  }
  const unsaved =
    !!document &&
    !!current &&
    (!!saveReason ||
      JSON.stringify(document) !== JSON.stringify(current.document));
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
  function keepDraft() {
    if (!document || !latest || latest.id !== current?.id) return;
    setDocument(
      reconcileDraftWithLatest(document, latest.document, draftBase.current),
    );
    draftBase.current = latest.document;
    if (cacheRevision) removePrivateDraft(cacheScope, cacheRevision);
    setCacheRevision(latest.revision_id);
    setCurrent(latest);
    setLatest(null);
    setError("");
  }
  function openRecipe(id: string) {
    void run(async () => {
      setCurrent(await request<Recipe>("/recipes/" + id));
    });
  }
  function showArchived(include: boolean) {
    setIncludeArchived(include);
    void run(async () => {
      setRecipes(
        await request<Recipe[]>(
          "/recipes" + (include ? "?include_archived=true" : ""),
        ),
      );
    });
  }
  function openPanel(panel: LibraryPanel) {
    ({
      meals: setMealsOpen,
      catalog: setCatalogOpen,
      stock: setStockOpen,
      preferences: setPreferencesOpen,
      evaluations: setEvaluationsOpen,
    })[panel](true);
  }
  // A plan belongs to the revision it was made for.
  const planKey = current ? current.id + ":" + current.revision_id : "";
  // The recipe itself is on screen, not an editor or another panel.
  const reading =
    signedIn &&
    !!current &&
    !evaluationsOpen &&
    !preferencesOpen &&
    !stockOpen &&
    !catalogOpen &&
    !mealsOpen &&
    !images &&
    !importing &&
    !interchange &&
    !document &&
    !converting &&
    !historyOpen;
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
      {signedIn && (offline || connectionFailed) && (
        <p role="status">
          Connection interrupted. Loaded content remains available. Unsaved
          changes are unsynced.{" "}
          <button type="button" onClick={() => void run(list)}>
            Retry connection
          </button>
        </p>
      )}
      {!signedIn ? (
        <SignIn
          busy={busy}
          onSignIn={(input) => void run(() => login(input))}
        />
      ) : (
        <>
          {/* Outside the fieldset, so exit works while a request is pending. */}
          {reading && current && (
            <KitchenControls
              key={current.id}
              open={kitchenView}
              onOpenChange={setKitchenView}
              onUnauthorized={clearSession}
            />
          )}
          <fieldset disabled={busy} className="session">
            <button hidden={kitchen} onClick={() => void run(signOut)}>
              Sign out
            </button>
            {!loaded && !kitchen && (
              <button onClick={() => void run(list)}>Load library</button>
            )}
            {evaluationsOpen ? (
              <EvaluationPanel
                onClose={() => setEvaluationsOpen(false)}
                onUnauthorized={clearSession}
              />
            ) : preferencesOpen ? (
              <PreferencesPanel
                onClose={() => setPreferencesOpen(false)}
                onUnauthorized={clearSession}
              />
            ) : stockOpen ? (
              <StockPanel onClose={() => setStockOpen(false)} />
            ) : mealsOpen ? (
              <MealEditor
                onClose={() => setMealsOpen(false)}
                onUnauthorized={clearSession}
                onOpenRecipe={(id) => {
                  setMealsOpen(false);
                  openRecipe(id);
                }}
              />
            ) : catalogOpen ? (
              <CatalogPanel
                onClose={() => setCatalogOpen(false)}
                onRecipe={(id) =>
                  void run(async () => {
                    const recipe = await request<Recipe>("/recipes/" + id);
                    clearDraft();
                    setCurrent(recipe);
                  })
                }
              />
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
                onClose={() => {
                  setImages(null);
                  void run(list);
                }}
                onManual={() => openEditor(null)}
                onRecipe={(id, convert) =>
                  void run(async () => {
                    setCurrent(await request<Recipe>("/recipes/" + id));
                    setImages(null);
                    setConverting(convert);
                  })
                }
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
              <RecipeEditor
                recipe={current}
                document={document}
                latest={latest}
                reason={saveReason}
                busy={busy}
                stored={!!cacheRevision}
                promote={
                  <PromoteGroup
                    document={document}
                    recipe={current}
                    dirty={unsaved}
                    awaitingReview={!!latest}
                    onSave={saveAndStay}
                    onRun={run}
                    onPromoted={promoted}
                    onReload={() => void run(reloadParent)}
                    onUnauthorized={clearSession}
                  />
                }
                onChange={setDocument}
                onReason={setSaveReason}
                onError={setError}
                onKeepDraft={keepDraft}
                onSave={() =>
                  void run(async () => {
                    await save();
                  })
                }
                onCancel={discardEditor}
                onUnauthorized={clearSession}
              />
            ) : current && converting ? (
              <ConversionReview
                key={current.id}
                recipe={current}
                onUnauthorized={clearSession}
                onClose={() =>
                  void run(async () => {
                    setCurrent(await request<Recipe>("/recipes/" + current.id));
                    setConverting(false);
                  })
                }
                onApproved={(saved) => {
                  setCurrent(saved);
                  setConverting(false);
                  void run(list);
                }}
              />
            ) : current && historyOpen ? (
              <HistoryPanel
                key={
                  current.id + current.revision_id + String(current.archived)
                }
                recipe={current}
                onChange={(r) => {
                  setCurrent(r);
                  setHistoryOpen(false);
                  void run(list);
                }}
                onRemoved={() => {
                  setCurrent(null);
                  setHistoryOpen(false);
                  void run(list);
                }}
                onClose={() => setHistoryOpen(false)}
                onOpen={(id) =>
                  void run(async () => {
                    setCurrent(await request<Recipe>("/recipes/" + id));
                    setHistoryOpen(false);
                  })
                }
              />
            ) : current ? (
              <RecipePage
                recipe={current}
                kitchen={kitchen}
                plan={livePlan?.key === planKey ? livePlan.plan : null}
                onPlan={(plan) => setLivePlan(plan && { key: planKey, plan })}
                onChange={setCurrent}
                onReload={() => openRecipe(current.id)}
                onOpen={openRecipe}
                onEdit={({ draft, reason, focus } = {}) => {
                  openEditor(current, draft, reason);
                  if (focus !== undefined) setEditFocus(focus);
                }}
                onConvert={() => setConverting(true)}
                onHistory={() => setHistoryOpen(true)}
                onInterchange={(mode, format) =>
                  void run(async () => {
                    const exported = await request<{
                      format: InterchangeFormat;
                      content: string;
                    }>(`/recipes/${current.id}/export?format=${format}`);
                    setInterchange({
                      mode,
                      format: exported.format,
                      content: exported.content,
                    });
                  })
                }
                onImport={(id) => {
                  clearDraft();
                  setCurrent(null);
                  setImportId(id);
                  setImporting(true);
                }}
                onImage={(id) => {
                  clearDraft();
                  setCurrent(null);
                  setImages({ id });
                }}
                onLibrary={() => {
                  clearDraft();
                  setCurrent(null);
                  void run(list);
                }}
                onUnauthorized={clearSession}
              />
            ) : (
              <RecipeLibrary
                recipes={recipes}
                includeArchived={includeArchived}
                onArchived={showArchived}
                onPanel={openPanel}
                onOpen={openRecipe}
                onNew={() => openEditor(null)}
                onImport={() => {
                  clearDraft();
                  setImporting(true);
                }}
                onImage={() => {
                  clearDraft();
                  setImages({ id: null });
                }}
                onInterchange={() => {
                  clearDraft();
                  setCurrent(null);
                  setInterchange({
                    mode: "import",
                    format: "yaml",
                    content: "",
                  });
                }}
              />
            )}
          </fieldset>
        </>
      )}
    </main>
  );
}

const root = window.document.getElementById("root");
if (root) createRoot(root).render(<App />);
