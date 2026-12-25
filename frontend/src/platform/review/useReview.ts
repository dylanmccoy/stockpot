import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  adoptIdentities,
  prepareDraft,
  reconcileDraftWithLatest,
  withFacts,
  type Body,
} from "../api";
import { sameValue } from "../draftMerge";
import { say } from "../parts/Toast";
import { isFinal, usePanelRequest, whyRefused } from "../usePanelRequest";
import { useRecoverableDraft } from "../useRecoverableDraft";
import {
  answersToSend,
  closeBox,
  movedOnto,
  stillOpen,
  takenBack,
  untouched,
  type Change,
  type Draft,
  type Import,
  type Now,
  type ReasonsNow,
} from "./draft";

const NEW_DOUBTS =
  "Something new to check came up, so nothing was saved yet. Look at it, then save again.";

const UNREAD = "Apply or cancel the open ingredient review first.";

/**
 * One import while someone checks it: the recipe they made of it so far, what still needs a look
 * and the ways to end it. The server applies no answer, so what is saved is only ever `draft`.
 */
export function useReview(first: Import) {
  const { read, write, run, busy, error, setError } = usePanelRequest();
  const path = "/imports/" + first.id;
  const edit = useRecoverableDraft<Import, Draft>({
    scope: (item) => "import-review:" + item.id,
    revision: (item) => item.draft_id,
    value: untouched,
    prepare: (draft) => {
      const closed = closeBox(draft);
      return { ...closed, document: prepareDraft(closed.document) };
    },
    adopt: (draft, sent, saved) => ({
      ...draft,
      document: adoptIdentities(draft.document, sent.document, saved.document),
    }),
    merge: (draft, latest, base) =>
      movedOnto(
        draft,
        latest,
        reconcileDraftWithLatest(
          draft.document,
          latest.document,
          base.document,
        ),
      ),
    send: ({ id, revision, value: { document, sent } }) => {
      const body = { operation_id: id, draft_id: revision, document };
      return sent
        ? write<Import>(path + "/approve", "POST", { ...body, doubts: sent })
        : write<Import>(path, "PUT", body);
    },
  });
  const { open, close, save: saveDraft, review, start } = edit;
  /** The same draft with doubts that came since, from the server's own check or a refused save. */
  const [fresh, setFresh] = useState<Import | null>(null);
  /** The last save went through before the edits that are on screen. */
  const [late, setLate] = useState(false);

  const opened = useRef(false);
  useLayoutEffect(() => {
    if (opened.current) return;
    opened.current = true;
    const waiting = open(first);
    if (waiting) void waiting.then(setLate, () => undefined);
  }, [open, first]);
  useLayoutEffect(() => close, [close]);
  // The reply to a save was lost before the page loaded again. Asking once more says how it went.
  const unanswered = edit.unconfirmed && !edit.latest;
  const settledEarlier = useRef(first.state === "review");
  useEffect(() => {
    if (settledEarlier.current || !unanswered) return;
    settledEarlier.current = true;
    saveDraft().then(
      (outcome) => outcome?.edited && setLate(true),
      () => undefined,
    );
  }, [unanswered, saveDraft]);

  const record = edit.record ?? first;
  const newest = edit.latest ?? record;
  const closed = newest.state !== "review";
  const view = fresh?.draft_id === edit.revision ? fresh : record;

  // Ahead of the render, so that two changes in one turn build on each other.
  const latest = useRef(edit.value);
  latest.current = edit.value;
  const messages = useRef<Array<() => void>>([]);
  const settle = useCallback(() => {
    for (const away of messages.current.splice(0)) away();
  }, []);
  // An Undo has nothing to change once the page is gone.
  useEffect(() => settle, [settle]);

  const { change: put } = edit;
  const change = useCallback(
    (next: Change) => {
      const before = latest.current;
      if (!before) return null;
      const after = { ...next(before), sent: null };
      latest.current = after;
      put(after);
      return { before, after };
    },
    [put],
  );
  /** Whether a technical tool in the open line holds fields that closing the line would drop. */
  const unread = useCallback(() => {
    const open = !!document.querySelector("[data-ingredient-review-open]");
    setError((now) => (open ? UNREAD : now === UNREAD ? "" : now));
    return open;
  }, [setError]);
  /** A change with a message that takes it back. */
  const changeWithUndo = useCallback(
    (words: string, next: Change) => {
      if (unread()) return;
      const made = change(next);
      if (!made) return;
      messages.current.push(
        say(words, () =>
          change((now) => takenBack(now, made.before, made.after)),
        ),
      );
    },
    [change, unread],
  );

  // What the server says of the document as it is now.
  const doc = edit.value?.document;
  const changed = useMemo(
    () => !!doc && !sameValue(doc, withFacts(view.document)),
    [doc, view.document],
  );
  const [now, setNow] = useState<Now | null>(null);
  const said = useRef<{ about: string; now: Now } | null>(null);
  const ask = useCallback(
    async (item: Import, document: Draft["document"]) => {
      const knew = item.doubts.map(({ id }) => id);
      const about = JSON.stringify([item.draft_id, knew, document]);
      if (said.current?.about === about) return said.current.now;
      const reply = await read<ReasonsNow>(path + "/reasons", {
        document: prepareDraft(document),
      });
      if (!reply) return null;
      said.current = { about, now: { ...reply, knew } };
      return said.current.now;
    },
    [read, path],
  );
  const asking = !closed && !edit.latest && changed;
  useEffect(() => {
    if (!asking || !doc) {
      setNow(null);
      return;
    }
    let current = true;
    ask(view, doc).then(
      (reply) => current && reply && setNow(reply),
      // The reasons stay. A page without a connection says so itself.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [asking, doc, view, ask]);

  const found = useMemo(
    () =>
      edit.value && !closed && !edit.latest
        ? stillOpen(edit.value, view, changed ? now : null)
        : { doubts: [], reasons: [] },
    [edit.value, edit.latest, closed, view, changed, now],
  );

  /** Reads the import again. The edits stay, whatever became of it. */
  const look = useCallback(async () => {
    const item = await read<Import>(path);
    if (!item) return;
    if (item.state === "review" && item.draft_id === edit.revision)
      setFresh(item);
    else review(item);
  }, [read, path, edit.revision, review]);

  /** Shows what the server has now, if that is why it refused. */
  async function settled(e: unknown) {
    const code = whyRefused(e)?.code;
    if (code !== "import_changed" && code !== "already_closed") return false;
    await look();
    return true;
  }

  /**
   * The reply to the last save never came, and the edits went on. If the import is still as it was,
   * that save never arrived, so this one takes all edits. Should it arrive later, it is refused.
   */
  async function settleLast() {
    // Any edit takes the answers sent away.
    if (!edit.unconfirmed || latest.current?.sent) return;
    const item = await read<Import>(path);
    if (item?.state === "review" && item.draft_id === edit.revision)
      edit.unsent();
  }

  /** Sends what is on the page. `onSaved` gets the import once its recipe exists. */
  const save = (onSaved: (saved: Import) => void) =>
    run(async () => {
      if (unread()) throw new Error(UNREAD);
      const draft = latest.current && closeBox(latest.current);
      if (!draft) return;
      await settleLast();
      // Whether an edit settled a doubt has to be known now, or its line would be marked.
      const heard = changed
        ? await ask(view, draft.document).catch(() => now)
        : null;
      const { doubts } = stillOpen(draft, view, heard);
      const ready = { ...draft, sent: answersToSend(draft, view, doubts) };
      latest.current = ready;
      put(ready);
      settle();
      try {
        const outcome = await saveDraft();
        if (!outcome) return;
        if (outcome.edited) setLate(true);
        else onSaved(outcome.saved);
      } catch (e) {
        if (isFinal(e)) change((mine) => mine);
        if (whyRefused(e)?.code === "doubts_changed") {
          await look();
          throw new Error(NEW_DOUBTS);
        }
        if (!(await settled(e))) throw e;
      }
    });

  /** Keeps the corrections on the server and makes no recipe. Only a technical tool needs it. */
  const saveCorrections = () =>
    run(async () => {
      if (unread()) throw new Error(UNREAD);
      const draft = latest.current;
      if (!draft) return;
      await settleLast();
      change((mine) => mine);
      settle();
      try {
        const outcome = await saveDraft();
        if (!outcome || outcome.edited) return;
        setFresh(null);
        const { saved } = outcome;
        latest.current = untouched(saved);
        change((made) => ({
          ...made,
          fine: draft.fine,
          answers: Object.fromEntries(
            Object.entries(draft.answers).filter(([id]) =>
              saved.doubts.some((doubt) => doubt.id === id),
            ),
          ),
        }));
        say("Your corrections are saved. There is no recipe yet.");
      } catch (e) {
        if (!(await settled(e))) throw e;
      }
    });

  const reject = (
    reason: Body<"platform_app__imports__Rejection">["reason"],
    onDone: () => void,
  ) =>
    run(async () => {
      try {
        const done = await write<Import>(path + "/reject", "POST", {
          draft_id: edit.revision,
          reason,
        });
        if (!done) return;
        settle();
        edit.discard();
        onDone();
      } catch (e) {
        if (!(await settled(e))) throw e;
      }
    });

  /** The import of another recipe on the same page. */
  const choose = (index: number, onChosen: (id: string) => void) =>
    run(async () => {
      try {
        const chosen = await write<Import>(path + "/candidate", "POST", {
          draft_id: newest.draft_id,
          index,
        });
        if (chosen) onChosen(chosen.id);
      } catch (e) {
        if (!(await settled(e))) throw e;
      }
    });

  return {
    /** The import that the edits are about. */
    view,
    /** What the server has now, if that is something else. */
    newer: edit.latest,
    newest,
    closed,
    late,
    draft: edit.value,
    edited: edit.changed,
    stored: edit.stored,
    found,
    change,
    changeWithUndo,
    unread,
    look,
    setFresh,
    save,
    saveCorrections,
    reject,
    choose,
    keepMine: () => {
      edit.keep();
      setError("");
    },
    takeNewest: () => {
      start(newest);
      setLate(false);
      setError("");
    },
    busy,
    error,
    setError,
  };
}
export type Review = ReturnType<typeof useReview>;
