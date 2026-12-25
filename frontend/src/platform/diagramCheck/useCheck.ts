import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { RequestError, type Document } from "../api";
import {
  dropUnlinkedReferences,
  putBack,
  type Conflict,
} from "../ConversionReview";
import { sameValue } from "../draftMerge";
import { usePanelRequest, whyRefused } from "../usePanelRequest";
import { useRecoverableDraft } from "../useRecoverableDraft";
import {
  follow,
  happensAfter,
  moveChange,
  unfollow,
  waitsForItself,
} from "./happensAfter";
import { pathOf, type Reason, type Review } from "./review";

/** One step whose “Happens after” is not saved yet. */
type Change = { document: Document; step: string | null };
const unchanged = ({ document }: Review): Change => ({ document, step: null });

const NO_ANSWER = "No answer came. Press again to find out.";
export const LOOP = "This step would wait for itself";
const AGAIN =
  "The recipe changed again. Press “Use the latest recipe” once more.";

/** Without the links to what the draft does not hold. */
function withoutGone(document: Document, source: Document): Document {
  const graph = document.engineering;
  if (!graph) return document;
  const actions = new Set(graph.actions.map((action) => action.id));
  const outputs = new Set(
    graph.actions.flatMap((action) => action.outputs.map(({ id }) => id)),
  );
  const next = {
    ...document,
    engineering: {
      ...graph,
      actions: graph.actions.map((action) => ({
        ...action,
        prerequisites: action.prerequisites.filter((id) => actions.has(id)),
        inputs: action.inputs.filter(
          (input) => input.source !== "output" || outputs.has(input.source_id),
        ),
      })),
    },
  };
  return dropUnlinkedReferences(next, source);
}

/** What “Put it back” would save, or null where nothing can. */
export const restored = (conflict: Conflict, review: Review) =>
  putBack(conflict, review.document, review.passages, review.source);

/**
 * One diagram while a cook checks it: what the server has, the change to one step that is not saved
 * yet, and the ways to end it. Every request names the version that is drawn.
 */
export function useCheck(first: Review) {
  const { read, write, run, busy, error, setError } = usePanelRequest();
  const path = pathOf(first.id);
  /** What the server last said. */
  const [seen, setShown] = useState(first);
  /** Ahead of the render, so that a reply right after another is not older than what is known. */
  const newest = useRef(first);
  const setSeen = useCallback((next: Review) => {
    newest.current = next;
    setShown(next);
  }, []);
  /** Someone else changed it since the cook began to look. */
  const [changedBy, setChangedBy] = useState(false);
  /** What the server found missing after all. */
  const [refused, setRefused] = useState<string[] | null>(null);
  const edit = useRecoverableDraft<Review, Change>({
    scope: ({ id }) => "diagram-check:" + id,
    revision: ({ version }) => String(version),
    value: unchanged,
    prepare: (change) => change,
    adopt: (change, sent, saved) =>
      sameValue(change.document, sent.document) ? saved : change,
    merge: (change, latest, base) => {
      const { step, document } = change;
      const moved = step
        ? moveChange(step, base.document, document, latest.document)
        : latest.document;
      return settled({ document: moved, step }, latest);
    },
    send: ({ id, revision, value }) =>
      write<Review>(path, "PATCH", {
        operation_id: id,
        version: Number(revision),
        document: value.document,
      }),
    kept: ({ document }) => document,
  });
  const { open, close, start } = edit;
  const opened = useRef(false);
  useLayoutEffect(() => {
    if (opened.current) return;
    opened.current = true;
    // A refusal shows by itself, because the newer version is on screen then.
    void open(first)?.catch(() => undefined);
  }, [open, first]);
  useLayoutEffect(() => close, [close]);

  /** Takes in what the server has now. A change that is not saved stays until the cook chooses. */
  const latest = useRef(edit);
  latest.current = edit;
  const receive = useCallback(
    (next: Review) => {
      const { version } = newest.current;
      if (next.version < version) return;
      setSeen(next);
      setRefused(null);
      if (next.version === version) return;
      setChangedBy(true);
      const { changed, unconfirmed, review, start } = latest.current;
      if (changed || unconfirmed) review(next);
      else start(next);
    },
    [setSeen],
  );
  // The page reads it again by itself, such as after the connection came back.
  useEffect(() => receive(first), [receive, first]);

  const saved = (next: Review) => {
    setSeen(next);
    setChangedBy(false);
    setRefused(null);
  };
  async function look() {
    const next = await read<Review>(path);
    if (next) receive(next);
    return next;
  }

  /** Shows a refusal, and what the server has now if that is why. */
  async function explain(e: unknown) {
    if (!(e instanceof RequestError))
      throw e instanceof Moved ? e : new Error(NO_ANSWER);
    const why = whyRefused(e);
    switch (why?.code) {
      case "engineering_conversion_changed":
      case "already_closed":
      case "recipe_changed":
        await look().catch(() => {
          throw new Error(NO_ANSWER);
        });
        return;
      case "recipe_archived":
        throw new Error(ARCHIVED);
      default:
        if (!why?.blockers) throw e;
        setRefused(why.blockers);
    }
  }
  const act = (action: () => Promise<void>) =>
    run(async () => {
      try {
        await action();
      } catch (e) {
        await explain(e);
      }
    });

  const change = edit.value ?? unchanged(first);
  const closed = seen.state !== "review";
  const { changed, unconfirmed } = edit;
  /** The step with a change that is not saved. */
  const step = changed || unconfirmed ? change.step : null;
  const newer = !closed && !!edit.latest && !!step;
  // All of the cook's was saved before the newer version, so there is nothing to choose.
  const behind = !!edit.latest && !step;
  useEffect(() => {
    if (behind) start(newest.current);
  }, [behind, start]);
  const loops = !!step && !newer && waitsForItself(change.document, step);

  function amend(at: string, document: Document) {
    setError("");
    const clean = dropUnlinkedReferences(document, seen.source);
    const next = { document: clean, step: at };
    // While a save has no answer, taking the change back is a change too.
    edit.change(unconfirmed ? next : settled(next, edit.record ?? seen));
  }
  async function saveChange() {
    let outcome = await edit.save();
    if (outcome?.edited) {
      // Only an earlier save of this change came first, so the rest can follow it.
      edit.keep();
      outcome = await edit.save();
    }
    if (outcome) saved(outcome.saved);
    return outcome?.saved ?? null;
  }

  return {
    seen,
    closed,
    /** The document as it is drawn: with the change, unless that makes no sense yet. */
    drawn: closed || newer || loops ? seen.document : change.document,
    /** The document with the change, also while it cannot be drawn. */
    edited: closed || newer ? seen.document : change.document,
    blockers: refused ?? seen.blockers,
    changedBy,
    /** Someone saved another version while this one has a change. */
    newer,
    step,
    loops,
    /** What the changed step comes after, as the cook left it. */
    mine: step ? happensAfter(change.document, step) : [],
    unconfirmed,
    stored: edit.stored,
    busy,
    error,
    setError,

    add: (at: string, earlier: string) =>
      amend(at, follow(change.document, at, earlier)),
    remove: (at: string, earlier: string) =>
      amend(at, unfollow(change.document, at, earlier)),
    drop: () => {
      start(seen);
      setError("");
    },
    keep: () => {
      edit.keep();
      setChangedBy(false);
      setError("");
    },
    save: (onSaved: () => void) =>
      act(async () => {
        if (await saveChange()) onSaved();
      }),

    /** `version` is that of the diagram on screen when the cook pressed. */
    accept: (version: number, onDone: () => Promise<void>) =>
      act(async () => {
        const done = await write<Review>(path + "/approve", "POST", {
          version,
          complete: true,
        });
        if (!done) return;
        edit.discard();
        await onDone();
      }),
    reject: (version: number, reason: Reason | "", onDone: () => void) =>
      act(async () => {
        const done = await write<Review>(path + "/reject", "POST", {
          version,
          ...(reason && { reason }),
        });
        if (!done) return;
        edit.discard();
        onDone();
      }),
    /** Settles what did not carry over from an earlier recipe. */
    settle: (conflict: Conflict, back: boolean) =>
      act(async () => {
        const kept = back
          ? restored(conflict, seen)
          : {
              document: withoutGone(seen.document, seen.source),
              passages: seen.passages,
            };
        if (!kept) return;
        const next = await write<Review>(path, "PATCH", {
          version: seen.version,
          ...kept,
          resolutions: { [conflict.id]: back ? "repaired" : "discarded" },
        });
        if (!next) return;
        saved(next);
        start(next);
      }),
    /** Moves the corrections to a diagram of the recipe as it is now, and closes this one. */
    transfer: (onDone: (draft: Review) => void) =>
      act(async () => {
        const from = step ? await saveChange() : seen;
        if (!from) return;
        const target = {
          version: from.version,
          target_revision: from.current_revision,
        };
        try {
          const preview = await read<{ preview_digest: string }>(
            path + "/transfer/preview",
            target,
          );
          if (!preview) return;
          const next = await write<Review>(path + "/transfer", "POST", {
            ...target,
            preview_digest: preview.preview_digest,
          });
          if (!next) return;
          // It has nothing left that the new one lacks. If this fails, it can still be rejected.
          await write(path + "/cancel", "POST", {
            version: from.version,
          }).catch(() => undefined);
          onDone(next);
        } catch (e) {
          const code = whyRefused(e)?.code;
          if (code !== "recipe_changed" && code !== "preview_changed") throw e;
          await look();
          throw new Moved();
        }
      }),
  };
}
export type Check = ReturnType<typeof useCheck>;

export const ARCHIVED =
  "This recipe is archived. Unarchive it to accept its diagram.";
/** The recipe changed while the corrections moved to it. */
class Moved extends Error {
  constructor() {
    super(AGAIN);
  }
}
/** A change that says what `saved` says is none. */
function settled(change: Change, saved: Review): Change {
  return sameValue(change.document, saved.document) ? unchanged(saved) : change;
}
