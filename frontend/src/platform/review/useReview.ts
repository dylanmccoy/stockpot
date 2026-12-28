import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Body, Document } from "../api";
import {
  adoptIdentities,
  prepareDraft,
  reconcileDraftWithLatest,
  withEveryField,
} from "../recipeDocument";
import { sameValue } from "../draftMerge";
import { isImage } from "../images/image";
import { say } from "../parts/Toast";
import { isFinal, usePanelRequest, whyRefused } from "../usePanelRequest";
import { useRecoverableDraft } from "../useRecoverableDraft";
import { asksFor } from "./requests";
import {
  answersToSend,
  asRead,
  canTakeBack,
  carried,
  closeBox,
  hasWork,
  inStep,
  madeByChat,
  marked,
  movedOnto,
  stillOpen,
  takenBack,
  untouched,
  withCarried,
  type Change,
  type Draft,
  type Import,
  type Now,
  type Reading,
  type ReasonsNow,
} from "./draft";

const NEW_DOUBTS =
  "Something new to check came up, so nothing was saved yet. Look at it, then save again.";

const NEW_TEXT =
  "The text of this image was changed, so nothing was saved yet. Look at the new recipe, then save it.";

/** The server could not say what an edit settled, so every doubt that is not answered stays open. */
const UNHEARD: Now = {
  review_reasons: [],
  reason_lines: {},
  doubt_ids: [],
  doubt_lines: {},
  knew: [],
};
const UNREAD = "Apply or cancel the open ingredient review first.";

/**
 * One import, or the text of one image, while someone checks it: the recipe they made of it so far,
 * what still needs a look and the ways to end it. The server applies no answer, so what is saved is
 * only ever `draft`.
 */
export function useReview(first: Import) {
  const { read, write, run, busy, error, setError } = usePanelRequest();
  const [asks] = useState(() => asksFor(first));
  const { path } = asks;
  const edit = useRecoverableDraft<Import, Draft>({
    scope: () => asks.scope,
    revision: (item) => item.draft_id,
    value: untouched,
    prepare: (draft) => {
      const closed = closeBox(draft);
      return { ...closed, document: prepareDraft(closed.document) };
    },
    adopt: (draft, sent, saved) =>
      carried(
        { ...draft, asked: saved.asked, chat: undefined },
        adoptIdentities(draft.document, sent.document, saved.document),
      ),
    merge: (draft, latest, base) => {
      const moved = (own: Draft): Draft =>
        own.chat
          ? // The answer was compared with the original, which no version changes.
            {
              ...own,
              sent: null,
              chat: { ...own.chat, before: moved(own.chat.before) },
            }
          : movedOnto(
              own,
              latest,
              reconcileDraftWithLatest(
                own.document,
                latest.document,
                base.document,
              ),
              base.document,
            );
      return moved(draft);
    },
    send: (save, item) => asks.save(write, save, item),
    // What was opened or called fine is no edit.
    kept: ({ document, answers, chat }) => ({
      document,
      answers,
      chat: chat?.text,
    }),
    // The answers have to fit the document that they go with.
    completes: true,
  });
  const { open, close, save: saveDraft, review, start, touched } = edit;
  /** The same draft with doubts that came since, from the server's own check or a refused save. */
  const [fresh, setFresh] = useState<Import | null>(null);
  /** The last save went through before the edits that are on screen. */
  const [late, setLate] = useState(false);
  const [saving, setSaving] = useState(false);

  const opened = useRef(false);
  useLayoutEffect(() => {
    if (opened.current) return;
    opened.current = true;
    const waiting = open(first);
    if (waiting) void waiting.then(setLate, () => undefined);
  }, [open, first]);
  useLayoutEffect(() => close, [close]);
  // A new text of an image stands beside the edits, or takes the place of a recipe without any.
  const replaces = isImage(first);
  const { latest: theirs, unconfirmed } = edit;
  useLayoutEffect(() => {
    if (replaces && theirs?.state === "review" && !unconfirmed && !touched())
      start(theirs);
  }, [replaces, theirs, unconfirmed, touched, start]);
  // The reply to a save was lost before the page loaded again. Asking once more says how it went.
  const unanswered = edit.unconfirmed && !edit.latest;
  const askedAgain = useRef(first.state === "review");
  useEffect(() => {
    if (askedAgain.current || !unanswered) return;
    askedAgain.current = true;
    saveDraft().then(
      (outcome) => outcome?.edited && setLate(true),
      () => undefined,
    );
  }, [unanswered, saveDraft]);

  const record = edit.record ?? first;
  const newest = edit.latest ?? record;
  const closed = newest.state !== "review";
  const kept = fresh?.draft_id === edit.revision ? fresh : record;
  const chat = edit.value?.chat;
  const served = useMemo(() => asRead(kept, chat), [kept, chat]);
  const view = useMemo(
    () => (edit.value ? withCarried(served, edit.value) : served),
    [served, edit.value],
  );

  // Ahead of the render, so that two changes in one turn build on each other.
  const latest = useRef(edit.value);
  latest.current = edit.value;
  /** The messages that offer Undo, with what each would take back. */
  const messages = useRef<
    Array<{ before: Draft; after: Draft; away: () => void; whole?: true }>
  >([]);
  const closeUndos = useCallback((now?: Draft) => {
    const all = messages.current;
    messages.current = all.filter(
      ({ before, after, whole }) =>
        now &&
        (whole
          ? sameValue(now.document, after.document) &&
            sameValue(now.answers, after.answers)
          : canTakeBack(now, before, after)),
    );
    for (const each of all) if (!messages.current.includes(each)) each.away();
  }, []);
  // An Undo has nothing to change once the page is gone.
  useEffect(() => () => closeUndos(), [closeUndos]);

  const { change: put } = edit;
  const change = useCallback(
    (next: Change) => {
      const before = latest.current;
      if (!before) return null;
      const after = inStep(before, { ...next(before), sent: null });
      latest.current = after;
      put(after);
      closeUndos(after);
      return { before, after };
    },
    [put, closeUndos],
  );
  /** Whether a technical tool in the open line holds fields that closing the line would drop. */
  const unread = useCallback(() => {
    const open = !!document.querySelector("[data-ingredient-review-open]");
    setError((now) => (open ? UNREAD : now === UNREAD ? "" : now));
    return open;
  }, [setError]);
  /** A change with a message that takes it back. The words can depend on what it did. */
  const changeWithUndo = useCallback(
    (words: string | ((after: Document) => string), next: Change) => {
      if (unread()) return;
      const made = change(next);
      if (!made) return;
      const told =
        typeof words === "string" ? words : words(made.after.document);
      if (sameValue({ ...made.before, sent: null }, made.after)) {
        say(told);
        return;
      }
      const away = say(told, () =>
        change((now) => takenBack(now, made.before, made.after)),
      );
      messages.current.push({ ...made, away });
    },
    [change, unread],
  );

  /** Puts another recipe in the place of this one. Undo brings all of it back, as long as nothing was done since. */
  const replaceWhole = (words: string, next: Change) => {
    if (unread()) return;
    // What they would take back is gone.
    closeUndos();
    const made = change(next);
    if (!made) return;
    const away = say(words, () => change(() => made.before));
    messages.current.push({ ...made, away, whole: true });
  };

  /** The same for what a reason offers. What stands in the open box is an edit of its own, which Undo keeps. */
  const changeClosed = useCallback(
    (words: Parameters<typeof changeWithUndo>[0], next: Change) => {
      if (unread()) return;
      change(closeBox);
      changeWithUndo(words, next);
    },
    [change, changeWithUndo, unread],
  );

  // What the server says of the document as it is now.
  const doc = edit.value?.document;
  const changed = useMemo(
    () => !!doc && !sameValue(doc, withEveryField(served.document)),
    [doc, served.document],
  );
  const [now, setNow] = useState<Now | null>(null);
  const said = useRef<{ about: string; now: Now } | null>(null);
  const ask = useCallback(
    async (item: Import, document: Draft["document"]) => {
      const knew = item.doubts.map(({ id }) => id);
      const about = JSON.stringify([item.draft_id, knew, document, chat?.text]);
      if (said.current?.about === about) return said.current.now;
      const reply = await read<ReasonsNow>(path + "/reasons", {
        document: prepareDraft(document),
        ...(chat && { chat_answer: chat.text }),
      });
      if (!reply) return null;
      said.current = { about, now: { ...reply, knew } };
      return said.current.now;
    },
    [read, path, chat],
  );
  const asking = !closed && !edit.latest && changed;
  useEffect(() => {
    if (!asking || !doc) {
      setNow(null);
      return;
    }
    let current = true;
    ask(served, doc).then(
      (reply) => current && reply && setNow(reply),
      // The reasons stay. A page without a connection says so itself.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [asking, doc, served, ask]);

  const found = useMemo(
    () =>
      edit.value && !closed && !edit.latest
        ? stillOpen(edit.value, view, changed ? now : null)
        : { doubts: [], reasons: [] },
    [edit.value, edit.latest, closed, view, changed, now],
  );

  /**
   * Changes the lines that the server names for a reason: all of them or none. It named those on the
   * page in an earlier reading, so it is asked about the recipe as it is now, open box included.
   */
  const changeNamed = (
    code: string,
    line: string | undefined,
    effect: (doc: Document, ids: string[]) => Document,
    words: (before: Document) => string,
  ) =>
    run(async () => {
      const draft = latest.current;
      if (!draft || unread()) return;
      const settled = closeBox(draft);
      const same = sameValue(settled.document, withEveryField(view.document));
      const heard = same ? null : await ask(served, settled.document);
      // The page was left.
      if (!same && !heard) return;
      const { reasons } = stillOpen(settled, view, heard);
      const named = reasons.find((each) => each.code === code)?.lines ?? [];
      const ids = line ? named.filter((id) => id === line) : named;
      if (latest.current !== draft)
        say("Nothing was changed, because you made another change meanwhile.");
      else if (!ids.length)
        say("Nothing was changed. This is not true of these lines any more.");
      else if (!unread()) {
        // The very lines that the server was asked about. Closing the box again makes other IDs.
        change(() => settled);
        changeWithUndo(words(settled.document), (now) => ({
          ...now,
          document: effect(now.document, ids),
        }));
      }
    });

  /** Reads the import again. The edits stay, whatever became of it. */
  const look = useCallback(async () => {
    const item = await asks.look(read);
    if (!item) return;
    if (item.state === "review" && item.draft_id === edit.revision)
      setFresh(item);
    else review(item);
    return item;
  }, [read, asks, edit.revision, review]);

  /** What a chat's answer makes of this import. Null when the page was left meanwhile. */
  const readAnswer = (text: string) =>
    read<Reading>(path + "/chat-answer/preview", { chat_answer: text });
  /** The doubts can be other ones than before. */
  async function lookAgain() {
    const text = latest.current?.chat?.text;
    if (!text) return void (await look());
    const reading = await readAnswer(text);
    if (reading)
      change((now) =>
        now.chat ? { ...now, chat: { ...now.chat, reading } } : now,
      );
  }

  /** Shows what the server has now, if that is why it refused. */
  async function showedWhy(e: unknown) {
    if (!asks.moved(e)) return false;
    await look();
    return true;
  }

  /**
   * The reply to the last save never came, and the edits went on. If the import is still as it was,
   * that save never arrived, so this one takes all edits. Should it arrive later, it is refused.
   */
  async function dropUnsent() {
    if (!edit.unconfirmed) return;
    const item = await asks.look(read).catch((e: unknown) => {
      throw asks.explained(e);
    });
    if (item?.state === "review" && item.draft_id === edit.revision)
      edit.unsent();
  }

  /** What became of a save. After a lost reply it can be the other kind than was pressed. */
  function ended(
    outcome: Awaited<ReturnType<typeof saveDraft>>,
    { fine, answers }: Draft,
    onSaved: (saved: Import) => void,
  ) {
    if (!outcome) return;
    const { saved, edited } = outcome;
    if (saved.state === "approved")
      return edited ? setLate(true) : onSaved(saved);
    // The newer version stands beside the later edits then.
    if (edited) return;
    setFresh(null);
    latest.current = untouched(saved);
    change((made) => ({
      ...made,
      fine,
      answers: Object.fromEntries(
        Object.entries(answers).filter(([id]) =>
          saved.doubts.some((doubt) => doubt.id === id),
        ),
      ),
    }));
    say("Your corrections are saved. There is no recipe yet.");
  }

  /**
   * The draft with the answers that go with it. Whether an edit settled a doubt has to be known by
   * now, or its line would be marked. Edits made while the server says so are in it too.
   */
  async function complete() {
    for (;;) {
      const draft = latest.current;
      if (!draft) return null;
      if (unread()) throw new Error(UNREAD);
      const closed = closeBox(draft);
      let heard: Now | null = null;
      if (!sameValue(closed.document, withEveryField(view.document))) {
        heard = await ask(served, closed.document).catch(() => UNHEARD);
        // The page was left.
        if (!heard) return null;
      }
      if (latest.current !== draft) continue;
      const { doubts } = stillOpen(closed, view, heard);
      return {
        ...closed,
        document: marked(closed, doubts),
        sent: answersToSend(closed, served, doubts),
      };
    }
  }

  /** Sends what is on the page. `onSaved` gets the import once its recipe exists. */
  const save = (onSaved: (saved: Import) => void) =>
    run(async () => {
      if (unread()) throw new Error(UNREAD);
      setSaving(true);
      // The same save is repeated as it is. Any edit takes the answers sent away.
      if (!latest.current?.sent) await dropUnsent();
      const ready = await complete();
      if (!ready) return;
      latest.current = ready;
      put(ready);
      closeUndos();
      try {
        ended(await saveDraft(), ready, onSaved);
      } catch (e) {
        if (isFinal(e)) change((mine) => mine);
        if (whyRefused(e)?.code === "doubts_changed") {
          await lookAgain();
          throw new Error(NEW_DOUBTS);
        }
        if (!asks.moved(e)) throw asks.explained(e);
        const item = await look();
        if (replaces && item?.state === "review" && !touched())
          throw new Error(NEW_TEXT);
      }
    }).finally(() => setSaving(false));

  /**
   * Keeps the corrections on the server and makes no recipe. Only a technical tool needs it.
   * `onSaved` is for a recipe that an earlier save made after all.
   */
  const saveCorrections = (onSaved: (saved: Import) => void) =>
    run(async () => {
      if (unread()) throw new Error(UNREAD);
      if (latest.current?.chat) return;
      await dropUnsent();
      const made = change((mine) => mine);
      if (!made) return;
      closeUndos();
      try {
        ended(await saveDraft(), made.after, onSaved);
      } catch (e) {
        if (!(await showedWhy(e))) throw e;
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
        closeUndos();
        edit.discard();
        onDone();
      } catch (e) {
        if (!(await showedWhy(e))) throw e;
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
        if (!(await showedWhy(e))) throw e;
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
    changeClosed,
    changeNamed,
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
    /** Takes the newer version in place of the edits. Undo shows both again. */
    takeNewer: () => {
      closeUndos();
      const before = latest.current!;
      const putBack = edit.aside();
      start(newest);
      setError("");
      const after = untouched(newest);
      latest.current = after;
      const away = say("The newer version is here now.", () => {
        latest.current = before;
        putBack();
      });
      messages.current.push({ before, after, away, whole: true });
    },
    readAnswer,
    /** Whether edits or answers would go if another recipe took the place of this one. */
    hasWork: () => !!latest.current && hasWork(latest.current, kept),
    takeAnswer: (text: string, reading: Reading) =>
      replaceWhole("This is the recipe of the answer now.", (now) =>
        madeByChat(now, kept, text, reading),
      ),
    /** Back to what stood there before the answer. */
    leaveAnswer: () =>
      replaceWhole(
        "The recipe from before the answer is back.",
        (now) => now.chat?.before ?? now,
      ),
    busy,
    /** The recipe is on its way. `busy` is any request that ends or changes the import. */
    saving,
    error,
    setError,
  };
}
export type Review = ReturnType<typeof useReview>;
