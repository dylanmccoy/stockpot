import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
// First, because it sets the order of the layers.
import "./parts/theme.css";
// Next, so each component's own styles come after the shared ones.
import "./platform.css";
import { AccountPanel } from "./AccountPanel";
import {
  adoptIdentities,
  prepareDraft,
  reconcileDraftWithLatest,
  request,
  RequestError,
  revokeSignIn,
  SessionChangedError,
  withFacts,
  type Document,
  type Recipe,
  type RecipeSummary,
} from "./api";
import { CatalogPanel } from "./Catalog";
import { ConversionReview } from "./ConversionReview";
import { CookSession } from "./CookSession";
import { CookSessionList } from "./CookSessionList";
import { clearPrivateDrafts } from "./draftStorage";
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
import {
  endSignIn,
  followSignIn,
  followSoon,
  outOfDate,
  startSignIn,
  tabToken,
  watchSignIn,
} from "./signIn";
import { SignIn, type SignInInput } from "./SignIn";
import { useSteadyPage } from "./steadyPage";
import { StockPanel } from "./StockPanel";
import { SignOutContext, whyRefused } from "./usePanelRequest";
import { useRecoverableDraft, type DraftKind } from "./useRecoverableDraft";

/** What fills the page. "recipes" is the library, the open recipe or its editor. */
type Screen =
  | { at: "recipes" | LibraryPanel | "convert" | "history" }
  | { at: "import"; id: string | null }
  // An image source to open, or null for the list.
  | { at: "images"; id: string | null }
  // The cook session on screen, or null for those that can be resumed.
  | { at: "cooking"; id: string | null }
  | {
      at: "interchange";
      mode: "import" | "edit" | "export";
      format: InterchangeFormat;
      content: string;
    };

const empty = (): Document => ({
  version: 1,
  title: "",
  servings: null,
  total_minutes: null,
  convention: null,
  ingredient_groups: [],
  ingredients: [],
  instruction_groups: [],
  steps: [],
  engineering: null,
  outputs: [],
  components: [],
});

/** A new recipe has no record yet, so its draft starts from null. */
type RecipeDraft = { document: Document; reason: string };
const recipeDraft: DraftKind<Recipe | null, RecipeDraft> = {
  scope: (recipe) => "recipe:" + (recipe?.id ?? "new"),
  revision: (recipe) => recipe?.revision_id ?? "new",
  value: (recipe) => ({
    document: recipe ? withFacts(recipe.document) : empty(),
    reason: "",
  }),
  prepare: (draft) => ({ ...draft, document: prepareDraft(draft.document) }),
  adopt: (draft, sent, saved) => ({
    ...draft,
    document: adoptIdentities(draft.document, sent.document, saved.document),
  }),
  merge: (draft, latest, base) => ({
    ...draft,
    document: reconcileDraftWithLatest(
      draft.document,
      latest?.document ?? empty(),
      base.document,
    ),
  }),
  send: ({ id, revision, value }, recipe) =>
    request<Recipe>(
      recipe ? "/recipes/" + recipe.id : "/recipes",
      recipe ? "PUT" : "POST",
      {
        operation_id: id,
        document: value.document,
        ...(value.reason ? { reason: value.reason } : {}),
        base_revision: recipe ? revision : null,
      },
    ),
};

/** The sign-in that started a request is over, so its outcome is not this page's to report. */
const sessionEnded = (e: unknown) =>
  e instanceof SessionChangedError ||
  (e instanceof RequestError && e.status === 401);

type ChangePerson = (change: () => void, next?: Partial<Opening>) => void;
/** How the page opens for a person. */
type Opening = {
  error: string;
  load: boolean;
  /** The sign-out just made. */
  revoked?: Promise<boolean>;
};

/** Shows one person at a time. Whatever the last one had open goes with their `key`. */
export function App() {
  const [visit, setVisit] = useState<Opening & { number: number }>(() => {
    // Another tab changed the sign-in while this one was closed.
    if (outOfDate()) {
      clearPrivateDrafts();
      followSignIn();
    }
    return { number: 0, error: "", load: false };
  });
  const changePerson = useCallback<ChangePerson>((change, next) => {
    clearPrivateDrafts();
    forgetMealDrafts();
    change();
    // At once, or a press meant for the last person could still reach their screen.
    flushSync(() =>
      setVisit(({ number }) => ({
        number: number + 1,
        error: "",
        load: false,
        ...next,
      })),
    );
  }, []);
  useLayoutEffect(
    () => watchSignIn(() => changePerson(followSignIn)),
    [changePerson],
  );
  return (
    <Visit key={visit.number} opening={visit} changePerson={changePerson} />
  );
}

function Visit({
  opening,
  changePerson,
}: {
  opening: Opening;
  changePerson: ChangePerson;
}) {
  const signedIn = !!tabToken();
  const [livePlan, setLivePlan] = useState<{
    key: string;
    plan: CookPlanView;
  } | null>(null);
  const [recipes, setRecipes] = useState<RecipeSummary[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [current, setCurrent] = useState<Recipe | null>(null);
  const draft = useRecoverableDraft(recipeDraft);
  const document = draft.value?.document ?? null;
  const [error, setError] = useState(opening.error);
  const [notice, setNotice] = useState("");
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
  const [screen, setScreen] = useState<Screen>({ at: "recipes" });
  const [includeArchived, setIncludeArchived] = useState(false);
  const [editFocus, setEditFocus] = useState<number | null>(null);
  useEffect(() => {
    if (document && editFocus !== null) {
      window.document.getElementById("ingredient-edit-" + editFocus)?.focus();
      setEditFocus(null);
    }
  }, [document, editFocus]);
  const running = useRef(false);
  const [openMeal, setOpenMeal] = useState<string | null>(null);
  // What kitchen view was opened for. It never carries over to anything else.
  const [kitchenFor, setKitchenFor] = useState<string | null>(null);
  // Until the page reloads, a refused or lost wake lock is not asked for again.
  const [keepAwake, setKeepAwake] = useState(true);

  /** Names the screen to leave, so a late reply cannot close the one opened since. */
  function leave(at: Screen["at"]) {
    setScreen((now) => (now.at === at ? { at: "recipes" } : now));
  }

  function clearDraft() {
    setKitchenFor(null);
    setScreen({ at: "recipes" });
    draft.close();
    setError("");
    setNotice("");
  }

  /** The server refused the sign-in of this tab. */
  const expireSession = () =>
    changePerson(endSignIn, { error: "Sign in required" });

  /** Clears this browser at once. A server out of reach may take minutes to say so. */
  function signOut() {
    // Another tab ended this sign-in first, so this one only follows it.
    if (outOfDate()) return followSoon();
    const revoked = revokeSignIn(tabToken()!);
    changePerson(endSignIn, { revoked });
  }
  useEffect(() => {
    // Whoever signs in meanwhile gets a page of their own and never sees this.
    void opening.revoked?.then((confirmed) => {
      if (!confirmed)
        setError(
          "Signed out on this device. Server session revocation could not be confirmed.",
        );
    });
  }, [opening.revoked]);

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
        return expireSession();
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  async function list() {
    setRecipes(
      (
        await request<{ recipes: RecipeSummary[] }>(
          "/recipes" + (includeArchived ? "?include_archived=true" : ""),
        )
      ).recipes,
    );
    setLoaded(true);
  }
  useEffect(() => {
    if (opening.load) void run(list);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function login({ username, password, register }: SignInInput) {
    const { token } = await request<{ token: string }>(
      register ? "/register" : "/login",
      "POST",
      {
        username,
        password,
        ...(register?.joinCode && { join_code: register.joinCode }),
      },
      register?.registrationCode,
    );
    changePerson(() => startSignIn(token), { load: true });
  }
  function openEditor(recipe: Recipe | null, proposed?: Document, reason = "") {
    clearDraft();
    setCurrent(recipe);
    const confirming = draft.open(
      recipe,
      proposed || reason
        ? { document: proposed ?? recipe?.document ?? empty(), reason }
        : undefined,
    );
    if (confirming) void run(async () => void (await confirming));
  }
  function discardEditor() {
    draft.discard();
    clearDraft();
  }
  /** Refuses while the editor holds text that is not in the draft and would be lost. */
  function checkOpenText() {
    if (window.document.querySelector("[data-ingredient-review-open]")) {
      throw new Error(
        "Apply or cancel the open ingredient review before saving.",
      );
    }
    if (window.document.querySelector("[data-pasted-lines]")) {
      throw new Error("Insert or cancel the pasted lines before saving.");
    }
  }
  /** Resolves to the saved recipe only when `stay` kept the editor open on it. */
  async function save(stay = false) {
    checkOpenText();
    let outcome: Awaited<ReturnType<typeof draft.save>>;
    try {
      outcome = await draft.save();
    } catch (error) {
      if (current && whyRefused(error)?.stale) {
        draft.review(await request<Recipe>("/recipes/" + current.id));
      }
      throw error;
    }
    if (!outcome) return;
    const { saved, edited } = outcome;
    setCurrent(saved);
    if (edited) {
      await list();
      return;
    }
    if (!stay) draft.close();
    await list().catch((failed) => {
      if (!stay || sessionEnded(failed)) throw failed;
      setError("The recipe was saved, but the library could not reload.");
    });
    return stay ? (saved ?? undefined) : undefined;
  }
  async function saveAndStay() {
    let saved: Recipe | null = null;
    await run(async () => {
      saved = (await save(true)) ?? null;
    });
    return saved;
  }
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
    if (draft.changed) {
      draft.review(saved);
      return;
    }
    setCurrent(saved);
    draft.start(saved);
  }
  function keepDraft() {
    const latest = draft.keep();
    if (!latest) return;
    setCurrent(latest);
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
        (
          await request<{ recipes: RecipeSummary[] }>(
            "/recipes" + (include ? "?include_archived=true" : ""),
          )
        ).recipes,
      );
    });
  }
  // A plan belongs to the revision it was made for.
  const planKey = current ? current.id + ":" + current.revision_id : "";
  // The recipe itself, or a meal opened to read, is on screen, not an editor or another panel.
  const reading = !signedIn
    ? null
    : current && screen.at === "recipes" && !document
      ? "recipe:" + current.id
      : openMeal && screen.at === "meals"
        ? "meal:" + openMeal
        : null;
  // Kitchen view hides these rather than unmounting them, so unsaved work stays.
  const kitchen = !!reading && kitchenFor === reading;
  useSteadyPage(reading);
  useEffect(() => setKitchenFor(null), [reading]);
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
        <SignOutContext.Provider value={expireSession}>
          {/* Outside the fieldset, so exit works while a request is pending. */}
          {reading && (
            <KitchenControls
              key={reading}
              open={kitchen}
              onOpenChange={(open) => setKitchenFor(open ? reading : null)}
            />
          )}
          <fieldset disabled={busy} className="session">
            <button hidden={kitchen} onClick={signOut}>
              Sign out
            </button>
            {!loaded && !kitchen && (
              <button onClick={() => void run(list)}>Load library</button>
            )}
            {screen.at === "account" ? (
              <AccountPanel onClose={() => leave("account")} />
            ) : screen.at === "evaluations" ? (
              <EvaluationPanel onClose={() => leave("evaluations")} />
            ) : screen.at === "preferences" ? (
              <PreferencesPanel onClose={() => leave("preferences")} />
            ) : screen.at === "stock" ? (
              <StockPanel onClose={() => leave("stock")} />
            ) : screen.at === "meals" ? (
              <MealEditor
                onClose={() => leave("meals")}
                onOpenRecipe={(id) => {
                  leave("meals");
                  openRecipe(id);
                }}
                onCook={(id) => setScreen({ at: "cooking", id })}
                kitchen={kitchen}
                onReading={setOpenMeal}
              />
            ) : screen.at === "cooking" && screen.id ? (
              <CookSession
                key={screen.id}
                id={screen.id}
                keepAwake={keepAwake}
                onKeepAwake={setKeepAwake}
                onOpenRecipe={(id) => {
                  leave("cooking");
                  openRecipe(id);
                }}
                onList={() => setScreen({ at: "cooking", id: null })}
                onClose={() => leave("cooking")}
              />
            ) : screen.at === "cooking" ? (
              <CookSessionList
                onOpen={(id) => setScreen({ at: "cooking", id })}
                onClose={() => leave("cooking")}
              />
            ) : screen.at === "catalog" ? (
              <CatalogPanel
                onClose={() => leave("catalog")}
                onRecipe={(id) =>
                  void run(async () => {
                    const recipe = await request<Recipe>("/recipes/" + id);
                    clearDraft();
                    setCurrent(recipe);
                  })
                }
              />
            ) : screen.at === "import" ? (
              <ImportWorkspace
                initialId={screen.id}
                onClose={() => {
                  leave("import");
                  void run(list);
                }}
              />
            ) : screen.at === "images" ? (
              <ImageReview
                key={screen.id ?? "all"}
                initialId={screen.id}
                onClose={() => {
                  leave("images");
                  void run(list);
                }}
                onManual={() => openEditor(null)}
                onRecipe={(id, convert) =>
                  void run(async () => {
                    setCurrent(await request<Recipe>("/recipes/" + id));
                    setScreen({ at: convert ? "convert" : "recipes" });
                  })
                }
              />
            ) : screen.at === "interchange" ? (
              <InterchangePanel<Recipe>
                mode={screen.mode}
                initialFormat={screen.format}
                initialContent={screen.content}
                recipeId={current?.id}
                baseRevision={current?.revision_id}
                recipeTitle={current?.document.title}
                onSaved={async (saved) => {
                  leave("interchange");
                  setCurrent(saved);
                  void run(list);
                }}
                onCancel={() => leave("interchange")}
              />
            ) : draft.value ? (
              <RecipeEditor
                recipe={current}
                document={draft.value.document}
                latest={draft.latest}
                reason={draft.value.reason}
                busy={busy}
                stored={draft.stored}
                promote={
                  <PromoteGroup
                    document={draft.value.document}
                    recipe={current}
                    dirty={!!current && draft.changed}
                    awaitingReview={!!draft.latest}
                    onSave={saveAndStay}
                    onRun={(action) =>
                      run(async () => {
                        checkOpenText();
                        await action();
                      })
                    }
                    onPromoted={promoted}
                    onReload={() => void run(reloadParent)}
                  />
                }
                onChange={(document) =>
                  draft.change({ document, reason: draft.value!.reason })
                }
                onReason={(reason) =>
                  draft.change({ document: draft.value!.document, reason })
                }
                onError={setError}
                onKeepDraft={keepDraft}
                onSave={() =>
                  void run(async () => {
                    await save();
                  })
                }
                onCancel={discardEditor}
              />
            ) : current && screen.at === "convert" ? (
              <ConversionReview
                key={current.id}
                recipe={current}
                onClose={() =>
                  void run(async () => {
                    setCurrent(await request<Recipe>("/recipes/" + current.id));
                    leave("convert");
                  })
                }
                onApproved={(saved) => {
                  setCurrent(saved);
                  leave("convert");
                  void run(list);
                }}
              />
            ) : current && screen.at === "history" ? (
              <HistoryPanel
                key={
                  current.id + current.revision_id + String(current.archived)
                }
                recipe={current}
                onChange={(r) => {
                  setCurrent(r);
                  leave("history");
                  void run(list);
                }}
                onRemoved={() => {
                  setCurrent(null);
                  leave("history");
                  void run(list);
                }}
                onClose={() => leave("history")}
                onOpen={(id) =>
                  void run(async () => {
                    setCurrent(await request<Recipe>("/recipes/" + id));
                    leave("history");
                  })
                }
              />
            ) : current ? (
              <RecipePage
                key={current.id}
                recipe={current}
                kitchen={kitchen}
                plan={livePlan?.key === planKey ? livePlan.plan : null}
                onPlan={(plan) => setLivePlan(plan && { key: planKey, plan })}
                onCook={(id) => setScreen({ at: "cooking", id })}
                onChange={setCurrent}
                onReload={() => openRecipe(current.id)}
                onOpen={openRecipe}
                onEdit={({ draft, reason, focus } = {}) => {
                  openEditor(current, draft, reason);
                  if (focus !== undefined) setEditFocus(focus);
                }}
                onConvert={() => setScreen({ at: "convert" })}
                onHistory={() => setScreen({ at: "history" })}
                onInterchange={(mode, format) =>
                  void run(async () => {
                    const exported = await request<{
                      format: InterchangeFormat;
                      content: string;
                    }>(`/recipes/${current.id}/export?format=${format}`);
                    setScreen({
                      at: "interchange",
                      mode,
                      format: exported.format,
                      content: exported.content,
                    });
                  })
                }
                onImport={(id) => {
                  clearDraft();
                  setCurrent(null);
                  setScreen({ at: "import", id });
                }}
                onImage={(id) => {
                  clearDraft();
                  setCurrent(null);
                  setScreen({ at: "images", id });
                }}
                onLibrary={() => {
                  clearDraft();
                  setCurrent(null);
                  void run(list);
                }}
              />
            ) : (
              <RecipeLibrary
                recipes={recipes}
                includeArchived={includeArchived}
                onArchived={showArchived}
                onPanel={(at) => setScreen({ at })}
                onResume={() => setScreen({ at: "cooking", id: null })}
                onOpen={openRecipe}
                onNew={() => openEditor(null)}
                onImport={() => {
                  clearDraft();
                  setScreen({ at: "import", id: null });
                }}
                onImage={() => {
                  clearDraft();
                  setScreen({ at: "images", id: null });
                }}
                onInterchange={() => {
                  clearDraft();
                  setCurrent(null);
                  setScreen({
                    at: "interchange",
                    mode: "import",
                    format: "yaml",
                    content: "",
                  });
                }}
              />
            )}
          </fieldset>
        </SignOutContext.Provider>
      )}
    </main>
  );
}

const root = window.document.getElementById("root");
if (root) createRoot(root).render(<App />);
