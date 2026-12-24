import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  adoptIdentities,
  prepareDraft,
  reconcileDraftWithLatest,
  withFacts,
  type Document,
  type Recipe,
} from "../api";
import { say } from "../parts/Toast";
import { Loading } from "../parts/States";
import { PromoteGroup } from "../PromoteGroup";
import { RecipeEditor } from "../RecipeEditor";
import type { EditRequest } from "../RecipePage";
import { sameValue } from "../draftMerge";
import { usePanelRequest, whyRefused } from "../usePanelRequest";
import {
  dropConfirmed,
  keptSave,
  useRecoverableDraft,
  type DraftKind,
} from "../useRecoverableDraft";
import { useModeOnPage } from "./mode";
import { useVisit } from "./visit";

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
type Draft = {
  document: Document;
  reason: string;
  /** This save leaves the diagram unfinished. Each press decides it anew. */
  unfinished?: true;
};
/** The document as the server gets it. */
const asSent = ({ document, unfinished }: Draft): Document =>
  unfinished && document.engineering
    ? { ...document, engineering: { ...document.engineering, complete: false } }
    : document;
type Kind = DraftKind<Recipe | null, Draft>;
const recipeDraft: Omit<Kind, "send"> = {
  scope: (recipe) => "recipe:" + (recipe?.id ?? "new"),
  revision: (recipe) => recipe?.revision_id ?? "new",
  value: (recipe) => ({
    document: recipe ? withFacts(recipe.document) : empty(),
    reason: "",
  }),
  prepare: (draft) => ({ ...draft, document: prepareDraft(draft.document) }),
  adopt: (draft, sent, saved) => {
    const marked = { ...draft, unfinished: sent.unfinished };
    // Another press only took the mark away. That is no later edit.
    if (sameValue(marked, sent)) return saved;
    return {
      ...draft,
      document: adoptIdentities(asSent(marked), sent.document, saved.document),
      unfinished: undefined,
    };
  },
  merge: (draft, latest, base) => ({
    ...draft,
    document: reconcileDraftWithLatest(
      draft.document,
      latest?.document ?? empty(),
      base.document,
    ),
  }),
};

/** What to do first about text in the editor that is not in the draft and would be lost. */
function openText() {
  if (window.document.querySelector("[data-ingredient-review-open]"))
    return "Apply or cancel the open ingredient review before saving.";
  if (window.document.querySelector("[data-pasted-lines]"))
    return "Insert or cancel the pasted lines before saving.";
  return null;
}
function checkOpenText() {
  const first = openText();
  if (first) throw new Error(first);
}

/**
 * The recipe editor with its draft. Typing goes on while it saves. Leaving the page keeps the
 * draft, and a reply that comes after that changes nothing on screen. The next visit sends a save
 * that is still open again and learns its outcome.
 */
export function RecipeDraft({
  recipe,
  request,
  onSaved,
  onDone,
  onPromoted,
}: {
  /** The saved recipe, or null for a new one. */
  recipe: Recipe | null;
  /** What to start with instead of the recipe as saved. */
  request?: EditRequest | null;
  /**
   * What the editor now edits, after a save or a look at the newest version. `more` means there
   * are later changes that were not saved yet.
   */
  onSaved: (recipe: Recipe, more: boolean) => void;
  /** The editor closes: saved or cancelled. */
  onDone: (saved: Recipe | null) => void;
  /** A group went to a recipe of its own, so this one has changed. */
  onPromoted: () => Promise<void>;
}) {
  const {
    read,
    write,
    run: runOnce,
    busy,
    error,
    setError,
  } = usePanelRequest();
  const { update } = useVisit();
  const { dev, waiting } = useModeOnPage();
  /** The save was refused only because the finished diagram no longer fits what was typed. */
  const [unfit, setUnfit] = useState(false);
  const draft = useRecoverableDraft<Recipe | null, Draft>({
    ...recipeDraft,
    send: ({ id, revision, value }, saved) =>
      write<Recipe>(
        saved ? "/recipes/" + saved.id : "/recipes",
        saved ? "PUT" : "POST",
        {
          operation_id: id,
          document: asSent(value),
          ...(value.reason ? { reason: value.reason } : {}),
          base_revision: saved ? revision : null,
        },
        // Or the next new recipe would start as this one.
        saved ? undefined : () => dropConfirmed("recipe:new", "new", id),
      ),
  });
  /** A new recipe has a record once it is saved, also while the editor stays open. */
  const edited = draft.record ?? recipe;
  /** Learns first whether a new recipe was saved, or what is typed next would change that one. */
  const [checking, setChecking] = useState(false);
  const document = draft.value?.document ?? null;
  const changed = useRef(draft.changed);
  changed.current = draft.changed;
  const newest = useRef(draft.value);
  newest.current = draft.value;

  const run = (action: () => Promise<void>) =>
    runOnce(async () => {
      try {
        await action();
        update({ cutOff: false });
      } catch (e) {
        if (e instanceof TypeError) update({ cutOff: true });
        throw e;
      }
    });

  useLayoutEffect(() => {
    const { draft: proposed, reason = "" } = request ?? {};
    const unsettled = !recipe && keptSave("recipe:new", "new");
    const confirming = draft.open(
      recipe,
      proposed || reason
        ? { document: proposed ?? recipe?.document ?? empty(), reason }
        : undefined,
    );
    if (confirming) void run(async () => void (await confirming));
    if (unsettled) {
      setChecking(true);
      void run(() => saveAndClose()).finally(() => setChecking(false));
    }
    // A late reply must find no draft open here.
    return draft.close;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [focus, setFocus] = useState(request?.focus ?? null);
  useEffect(() => {
    if (!document || waiting || focus === null) return;
    window.document.getElementById("ingredient-edit-" + focus)?.focus();
    setFocus(null);
  }, [document, waiting, focus]);

  /** Resolves to what was saved, unless later changes are still waiting or the page was left. */
  async function save(unfinished?: true) {
    checkOpenText();
    setUnfit(false);
    if (unfinished || newest.current?.unfinished)
      draft.change({ ...newest.current!, unfinished });
    // After a lost reply someone else may have saved as well, so a person compares.
    const compare = draft.unconfirmed;
    let outcome: Awaited<ReturnType<typeof draft.save>>;
    try {
      outcome = await draft.save();
    } catch (failed) {
      if (edited && whyRefused(failed)?.stale) {
        // That it changed matters more than why the newest one could not load.
        const latest = await read<Recipe>("/recipes/" + edited.id).catch(
          (e) => {
            if (e instanceof TypeError) update({ cutOff: true });
            return null;
          },
        );
        if (latest) draft.review(latest);
      }
      setUnfit(whyRefused(failed)?.code === "diagram_does_not_fit");
      throw failed;
    }
    if (!outcome?.saved) return null;
    const { saved } = outcome;
    if (outcome.edited && !compare) draft.keep();
    // It was opened while this saved. A new recipe would move to its own page without it.
    const open = !!openText();
    if (open) say("Recipe saved.");
    if (!open || recipe) onSaved(saved!, outcome.edited || open);
    return outcome.edited || open ? null : saved;
  }
  async function saveAndClose(unfinished?: true) {
    const saved = await save(unfinished);
    if (saved) onDone(saved);
  }
  async function saveAndStay() {
    let saved: Recipe | null = null;
    await run(async () => {
      saved = await save();
    });
    return saved;
  }
  async function promoted() {
    // What was typed meanwhile stays in the draft of the parent recipe.
    if (!changed.current) draft.discard();
    say("Group promoted into a linked recipe.");
    await onPromoted();
  }
  async function reloadParent() {
    if (!edited) return;
    const latest = await read<Recipe>("/recipes/" + edited.id);
    if (!latest) return;
    if (changed.current) return draft.review(latest);
    draft.start(latest);
    onSaved(latest, false);
  }

  if (!draft.value || checking || waiting)
    return (
      <>
        {error && <p role="alert">{error}</p>}
        <Loading
          words={
            draft.value && !checking
              ? "Loading the editor…"
              : "Checking your last save…"
          }
        />
      </>
    );
  const { reason } = draft.value;
  const graph = draft.value.document.engineering;
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {error && unfit && !dev && graph?.complete && (
        <div>
          <p>
            The diagram of this recipe does not fit your changes. You can
            correct it in dev mode, which is in Settings. Your changes stay here
            meanwhile. Or save now and leave the diagram unfinished. The recipe
            then shows as text.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(() => saveAndClose(true))}
          >
            Save with an unfinished diagram
          </button>
        </div>
      )}
      <RecipeEditor
        recipe={edited}
        document={draft.value.document}
        latest={draft.latest}
        reason={reason}
        busy={busy}
        stored={draft.stored}
        promote={
          <PromoteGroup
            document={draft.value.document}
            recipe={edited}
            dirty={!!edited && draft.changed}
            awaitingReview={!!draft.latest}
            onSave={saveAndStay}
            onRun={(action) =>
              run(() => {
                checkOpenText();
                return action();
              })
            }
            onPromoted={promoted}
            onReload={() => void run(reloadParent)}
          />
        }
        onChange={(next) => {
          setUnfit(false);
          draft.change({ document: next, reason });
        }}
        onReason={(next) =>
          draft.change({ document: draft.value!.document, reason: next })
        }
        onError={setError}
        onKeepDraft={() => {
          const latest = draft.keep();
          if (!latest) return;
          setError("");
          onSaved(latest, true);
        }}
        onSave={() => void run(() => saveAndClose())}
        onCancel={() => {
          draft.discard();
          onDone(null);
        }}
      />
    </>
  );
}
