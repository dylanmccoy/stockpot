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
import { usePanelRequest, whyRefused } from "../usePanelRequest";
import { useRecoverableDraft, type DraftKind } from "../useRecoverableDraft";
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
type Draft = { document: Document; reason: string };
type Kind = DraftKind<Recipe | null, Draft>;
const recipeDraft: Omit<Kind, "send"> = {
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
};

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

/**
 * The recipe editor with its draft. Typing goes on while it saves. Leaving the page keeps the
 * draft, and a reply that comes after that changes nothing. The next visit sends the same save
 * again and learns its outcome.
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
  onPromoted: (id: string) => void;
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
  const draft = useRecoverableDraft<Recipe | null, Draft>({
    ...recipeDraft,
    send: ({ id, revision, value }, saved) =>
      write<Recipe>(
        saved ? "/recipes/" + saved.id : "/recipes",
        saved ? "PUT" : "POST",
        {
          operation_id: id,
          document: value.document,
          ...(value.reason ? { reason: value.reason } : {}),
          base_revision: saved ? revision : null,
        },
      ),
  });
  const document = draft.value?.document ?? null;
  const changed = useRef(draft.changed);
  changed.current = draft.changed;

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
    const confirming = draft.open(
      recipe,
      proposed || reason
        ? { document: proposed ?? recipe?.document ?? empty(), reason }
        : undefined,
    );
    if (confirming) void run(async () => void (await confirming));
    // A late reply must find no draft open here.
    return draft.close;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [focus, setFocus] = useState(request?.focus ?? null);
  useEffect(() => {
    if (!document || focus === null) return;
    window.document.getElementById("ingredient-edit-" + focus)?.focus();
    setFocus(null);
  }, [document, focus]);

  /** Resolves to what was saved, unless later changes are still waiting or the page was left. */
  async function save() {
    checkOpenText();
    // After a lost reply someone else may have saved as well, so a person compares.
    const compare = draft.unconfirmed;
    let outcome: Awaited<ReturnType<typeof draft.save>>;
    try {
      outcome = await draft.save();
    } catch (failed) {
      if (recipe && whyRefused(failed)?.stale) {
        const latest = await read<Recipe>("/recipes/" + recipe.id);
        if (latest) draft.review(latest);
      }
      throw failed;
    }
    if (!outcome?.saved) return null;
    const { saved, edited } = outcome;
    if (edited && !compare) draft.keep();
    onSaved(saved!, edited);
    return edited ? null : saved;
  }
  async function saveAndStay() {
    let saved: Recipe | null = null;
    await run(async () => {
      saved = await save();
    });
    return saved;
  }
  function promoted(id: string) {
    // What was typed meanwhile stays in the draft of the parent recipe.
    if (!changed.current) draft.discard();
    say("Group promoted into a linked recipe.");
    onPromoted(id);
    return Promise.resolve();
  }
  async function reloadParent() {
    if (!recipe) return;
    const latest = await read<Recipe>("/recipes/" + recipe.id);
    if (!latest) return;
    if (changed.current) return draft.review(latest);
    draft.start(latest);
    onSaved(latest, false);
  }

  if (!draft.value)
    return (
      <>
        {error && <p role="alert">{error}</p>}
        <Loading words="Checking your last save…" />
      </>
    );
  const { reason } = draft.value;
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <RecipeEditor
        recipe={recipe}
        document={draft.value.document}
        latest={draft.latest}
        reason={reason}
        busy={busy}
        stored={draft.stored}
        promote={
          <fieldset disabled={busy} className="session">
            <PromoteGroup
              document={draft.value.document}
              recipe={recipe}
              dirty={!!recipe && draft.changed}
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
          </fieldset>
        }
        onChange={(next) => draft.change({ document: next, reason })}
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
        onSave={() =>
          void run(async () => {
            const saved = await save();
            if (saved) onDone(saved);
          })
        }
        onCancel={() => {
          draft.discard();
          onDone(null);
        }}
      />
    </>
  );
}
