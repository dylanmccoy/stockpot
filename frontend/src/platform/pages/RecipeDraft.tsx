import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  adoptIdentities,
  prepareDraft,
  withFacts,
  type Document,
  type Recipe,
  type Reply,
} from "../api";
import {
  addTold,
  complete,
  layOut,
  moveOnto,
  ProblemError,
  sameTold,
  typedSince,
  UnreadError,
  type EditorDraft,
  type Problem,
} from "../editor/draft";
import type { Place } from "../editor/Lines";
import { useRemovals } from "../editor/useRemovals";
import { readWords } from "../editor/useReading";
import type { ReadWords } from "../lineReading";
import { Button } from "../parts/Button";
import { Problem as Wrong } from "../parts/Section";
import { Loading } from "../parts/States";
import { say } from "../parts/Toast";
import { PromoteGroup } from "../PromoteGroup";
import { RecipeEditor } from "../RecipeEditor";
import type { EditRequest } from "../RecipePage";
import { sameValue } from "../draftMerge";
import { isFinal, usePanelRequest, whyRefused } from "../usePanelRequest";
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

/** The document as the server gets it. */
const asSent = ({ document, unfinished }: EditorDraft): Document =>
  unfinished && document.engineering
    ? { ...document, engineering: { ...document.engineering, complete: false } }
    : document;
/** A new recipe has no record yet, so its draft starts from null. */
type Kind = DraftKind<Recipe | null, EditorDraft>;
const recipeDraft: Omit<Kind, "send"> = {
  scope: (recipe) => "recipe:" + (recipe?.id ?? "new"),
  revision: (recipe) => recipe?.revision_id ?? "new",
  value: (recipe) => ({
    document: recipe ? withFacts(recipe.document) : empty(),
    reason: "",
  }),
  completes: true,
  prepare: (draft) => ({ ...draft, document: prepareDraft(draft.document) }),
  adopt: (draft, sent, saved) => {
    const marked = { ...draft, unfinished: sent.unfinished };
    // Another press only took the mark away. That is no later edit.
    if (sameValue(marked, sent)) return saved;
    return {
      ...draft,
      document: adoptIdentities(asSent(marked), sent.document, saved.document),
      unfinished: undefined,
      told: addTold(
        [],
        draft.told?.filter(
          (each) => !sent.told?.some((other) => sameTold(each, other)),
        ) ?? [],
      ),
      made: undefined,
    };
  },
  merge: (draft, latest, base) =>
    moveOnto(draft, latest?.document ?? empty(), base.document),
};
/** New lines need a name of their own, which an older draft may not have given them. */
const named = (document: Document) =>
  [...document.ingredients, ...document.steps].every((line) => line.id)
    ? document
    : prepareDraft(document);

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
  /** What the last save could not send. */
  const [problem, setProblem] = useState<Problem | null>(null);
  const sent = useRef<EditorDraft | null>(null);
  const draft = useRecoverableDraft<Recipe | null, EditorDraft>({
    ...recipeDraft,
    send: ({ id, revision, value }, saved) => {
      sent.current = value;
      return write<Reply<"SavedRecipe">>(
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
      ) as Promise<Recipe | null>;
    },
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
  const open = useRef(true);
  useLayoutEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const [place, setPlace] = useState<Place | null>(null);
  function change(next: Partial<EditorDraft>) {
    if (!newest.current) return;
    setUnfit(false);
    const value = { ...newest.current, unfinished: undefined, ...next };
    newest.current = value;
    draft.change(value);
  }
  const removed = useRef<"ingredients" | "steps">("ingredients");
  const removals = useRemovals(
    newest,
    (next) => change({ document: next }),
    (line) => setPlace(line ? { line } : { add: removed.current }),
  );

  const run = (action: () => Promise<void>) =>
    runOnce(async () => {
      try {
        await action();
        update({ cutOff: false });
      } catch (e) {
        const why = e instanceof UnreadError ? e.reason : e;
        if (why instanceof TypeError) update({ cutOff: true });
        throw e;
      }
    });

  useLayoutEffect(() => {
    const { draft: proposed, reason = "" } = request ?? {};
    const unsettled = !recipe && keptSave("recipe:new", "new");
    const confirming = draft.open(
      recipe,
      proposed || reason
        ? { document: named(proposed ?? recipe?.document ?? empty()), reason }
        : undefined,
    );
    if (confirming) void run(async () => void (await confirming));
    if (unsettled) {
      setChecking(true);
      void run(() => saveAndClose(undefined, true)).finally(() =>
        setChecking(false),
      );
    }
    // A late reply must find no draft open here.
    return draft.close;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    if (document && named(document) !== document)
      change({ document: named(document) });
  });
  const [focus, setFocus] = useState(request?.focus ?? null);
  useEffect(() => {
    if (!document || waiting || focus === null) return;
    const line = document.ingredients[focus]?.id;
    if (line) setPlace({ line });
    setFocus(null);
  }, [document, waiting, focus]);

  /**
   * Sends the draft as it reads at this press, once its lines were read. What is typed after the
   * press stays in the draft as a later change. Null once the page was left.
   */
  async function sendAll() {
    const saved = edited?.document ?? null;
    const set = (value: EditorDraft) => {
      newest.current = value;
      draft.change(value);
    };
    if (!newest.current) return null;
    const laid = layOut(newest.current, saved);
    set(laid);
    const asked = new Map<string, ReturnType<ReadWords>>();
    const done = await complete(laid, saved, (text, match) => {
      const key = JSON.stringify([text, match]);
      const answer = asked.get(key) ?? readWords(read, text, match);
      asked.set(key, answer);
      return answer;
    });
    if (!open.current) return null;
    const now = newest.current;
    set(done);
    // It takes the draft at once, so what is set next is a later change.
    const saving = draft.save();
    if (now !== laid) set(typedSince(now, laid, done));
    return saving;
  }

  /** Resolves to what was saved, unless later changes are still waiting or the page was left. */
  async function save(
    unfinished?: true,
    /** The outcome of the last save is not known, so that one goes out again exactly as it was. */
    again = draft.unconfirmed,
  ): Promise<Recipe | null> {
    setUnfit(false);
    setProblem(null);
    if (unfinished || newest.current?.unfinished) change({ unfinished });
    if (!again) return send(false);
    try {
      return await send(true);
    } catch (failed) {
      // It was never made. What was typed since is sent instead.
      if (
        isFinal(failed) &&
        !whyRefused(failed)?.stale &&
        open.current &&
        newest.current &&
        !sameValue(recipeDraft.prepare(newest.current, ""), sent.current)
      )
        return send(false);
      throw failed;
    }
  }
  async function send(again: boolean) {
    // After a lost reply someone else may have saved as well, so a person compares.
    const compare = again && draft.unconfirmed;
    let outcome: Awaited<ReturnType<typeof draft.save>>;
    try {
      outcome = await (again ? draft.save() : sendAll());
    } catch (failed) {
      if (failed instanceof ProblemError) setProblem(failed.problem);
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
    removals.end();
    const told = sent.current?.told?.map(({ words }) => words) ?? [];
    if (outcome.edited) told.push("What you typed since is not saved yet.");
    if (told.length) say(["Recipe saved.", ...told].join(" "));
    if (outcome.edited && !compare) draft.keep();
    onSaved(saved!, outcome.edited);
    return outcome.edited ? null : saved;
  }
  async function saveAndClose(unfinished?: true, again?: true) {
    const saved = await save(unfinished, again);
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
    removals.end();
    draft.start(latest);
    onSaved(latest, false);
  }

  function takeSaved() {
    const { latest } = draft;
    if (!latest) return;
    removals.end();
    draft.start(latest);
    setError("");
    setProblem(null);
    onSaved(latest, true);
  }

  if (!draft.value || checking || waiting)
    return (
      <div className="mx-auto grid max-w-page gap-4 px-4 py-5 md:px-6">
        {error && <Wrong>{error}</Wrong>}
        <Loading
          words={
            draft.value && !checking
              ? "Loading the editor…"
              : "Checking your last save…"
          }
        />
      </div>
    );
  const graph = draft.value.document.engineering;
  return (
    <RecipeEditor
      recipe={edited}
      draft={draft.value}
      latest={draft.latest}
      busy={busy}
      stored={draft.stored}
      error={error}
      problem={problem}
      place={place}
      instead={
        error &&
        unfit &&
        !dev &&
        graph?.complete && (
          <div className="grid justify-items-start gap-2">
            <p>
              The diagram of this recipe does not fit your changes. You can
              correct it in dev mode, which is in Settings. Your changes stay
              here meanwhile. Or save now and leave the diagram unfinished. The
              recipe then shows as text.
            </p>
            <Button
              disabled={busy}
              onClick={() => void run(() => saveAndClose(true))}
            >
              Save with an unfinished diagram
            </Button>
          </div>
        )
      }
      promote={
        <PromoteGroup
          document={draft.value.document}
          recipe={edited}
          dirty={!!edited && draft.changed}
          awaitingReview={!!draft.latest}
          onSave={saveAndStay}
          onRun={run}
          onPromoted={promoted}
          onReload={() => void run(reloadParent)}
        />
      }
      onChange={change}
      onRemove={(field, line) => {
        removed.current = field;
        removals.remove(field, line);
      }}
      onKeepDraft={() => {
        removals.end();
        const latest = draft.keep();
        if (!latest) return;
        setError("");
        onSaved(latest, true);
      }}
      onTakeSaved={takeSaved}
      onSave={() => void run(() => saveAndClose())}
      onCancel={() => {
        draft.discard();
        onDone(null);
      }}
    />
  );
}
