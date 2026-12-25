import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { RequestError, type Reply } from "../api";
import { errorText, usePanelRequest, whyRefused } from "../usePanelRequest";
import { usePoll } from "../usePoll";
import { unusedReading } from "./readingState";
import { useRecoverableDraft } from "../useRecoverableDraft";
import {
  pathOf,
  readSaved,
  revisionOf,
  type ImageSource,
  type Saved,
} from "./image";

const GONE =
  "This image was removed on another device. Your text is still here, so copy what you need.";
/** The page shows the other text then. */
const CHANGED =
  "The text of this image was changed somewhere else. Look at it, then try again.";
/** A reading that was asked for elsewhere can be on its way still, or have come to nothing. */
const readAgain = (source?: ImageSource) =>
  source && unusedReading(source)
    ? "This image was read again on another device. This is the newer reading."
    : source?.recognition && !source.recognition.done
      ? "The local AI is reading this image again, because another device asked. So the reading you looked at cannot be used."
      : "Another device asked for a new reading of this image. So the reading you looked at cannot be used.";

/** One image: the text saved for it, the text that someone types and how its reading goes. */
export function useImage(first: Saved) {
  const { id } = first.source;
  const path = pathOf(id);
  const { read, write, run, error, setError } = usePanelRequest();
  const [saved, setSaved] = useState(first);
  /** Which of the buttons is at work. */
  const [doing, setDoing] = useState("");
  /** Another text was saved after the one that the last reply confirms. */
  const theirs = useRef<Saved | null>(null);
  /** A request was made, and how it is doing could not be loaded yet. */
  const [behind, setBehind] = useState(false);

  const draft = useRecoverableDraft<Saved, string>({
    scope: () => "image:" + id,
    revision: revisionOf,
    value: ({ transcript }) => transcript.text,
    prepare: (text) => text,
    adopt: (text) => text,
    merge: (text) => text,
    whole: true,
    send: async ({ id: key, revision, value }) => {
      const done = await write<Reply<"SavedText">>(
        path + "/transcript",
        "PATCH",
        { operation_id: key, version: parseInt(revision), text: value },
      );
      // Without the recipe of the text nothing can be shown. Until it is here, the same press sends the same.
      const next = done && (await readSaved(read, id));
      if (!next || next.transcript.version === done.version) return next;
      theirs.current = next;
      const { version } = done;
      return {
        source: { ...next.source, state: "review", version },
        transcript: { ...next.transcript, version, text: value },
      };
    },
  });
  const { open, close, keep, start, review } = draft;
  const opened = useRef(false);
  useLayoutEffect(() => {
    if (opened.current) return;
    opened.current = true;
    // A text whose reply was lost is sent again. The cook's own earlier save leaves nothing to choose.
    void open(first)?.then(
      (own) => own && keep(),
      (e: unknown) => setError(errorText(e)),
    );
  }, [open, keep, first, setError]);
  useLayoutEffect(() => close, [close]);

  // For a reply that arrives after more typing.
  const now = useRef(draft);
  now.current = draft;
  /** Shows what the server has. A typed text stays, beside a newer saved one. */
  const adopt = useCallback(
    (next: Saved) => {
      const { value, changed, unconfirmed, latest, revision } = now.current;
      setSaved(next);
      if (!(changed || unconfirmed || latest) || value === next.transcript.text)
        start(next);
      else if (revisionOf(next) !== revision) review(next);
    },
    [start, review],
  );
  const look = useCallback(async () => {
    const next = await readSaved(read, id);
    if (next) adopt(next);
    return next;
  }, [read, id, adopt]);

  /** Only how the reading goes. A text that changed is told once the cook does something about it. */
  const lookAtReading = useCallback(async () => {
    const next = await read<ImageSource>(path);
    if (next)
      setSaved((before) => ({
        ...before,
        source: {
          ...before.source,
          recognition: next.recognition,
          local: next.local,
        },
      }));
    return next;
  }, [read, path]);
  const { recognition } = saved.source;
  usePoll({
    watch: behind || (recognition && !recognition.done) ? id : null,
    ask: lookAtReading,
    show: () => setBehind(false),
    // The image is gone, so say so instead of waiting for ever.
    fail: (e) => {
      if (e instanceof RequestError && e.status === 404) setError(GONE);
    },
  });

  /** Shows what a refusal means for the texts, then says why. */
  const settle = useCallback(
    async (e: unknown): Promise<never> => {
      if (e instanceof RequestError && e.status === 404) throw new Error(GONE);
      const why = whyRefused(e);
      if (why?.stale || why?.code === "blocked") {
        const now = await look();
        if (why.code === "recognition_changed")
          throw new Error(readAgain(now?.source));
        if (why.code === "transcript_changed") throw new Error(CHANGED);
      }
      throw e;
    },
    [look],
  );
  const act = (what: string, action: () => Promise<void>) => {
    setDoing(what);
    return run(action).finally(() => setDoing(""));
  };

  /** Saves the typed text. `onDone` gets it once its recipe can be shown. */
  const saveText = (onDone: () => void) =>
    act("use", async () => {
      if (draft.changed || draft.unconfirmed) {
        const save = async () => {
          theirs.current = null;
          const outcome = await draft.save().catch(settle);
          const other = theirs.current as Saved | null;
          if (!outcome || !other) return outcome;
          // Another device wrote over it since.
          setSaved(other);
          review(other);
          throw new Error(CHANGED);
        };
        let outcome = await save();
        if (outcome?.edited) {
          // Only an earlier save of this same text came first, so the rest can follow it.
          keep();
          outcome = await save();
        }
        if (!outcome) return;
        setSaved(outcome.saved);
      }
      onDone();
    });

  const ask = (action: string, body: object) => async () => {
    if (!(await write(path + action, "POST", body).catch(settle))) return;
    await lookAtReading().catch(() => setBehind(true));
  };
  return {
    saved,
    draft,
    /** Something typed that the server may not have. */
    typed: draft.changed || draft.unconfirmed || !!draft.latest,
    look,
    adopt,
    settle,
    saveText,
    /** Has the local AI read the image. `onAsked` follows once the server knows. */
    askReading: (onAsked: () => void) =>
      act("read", async () => {
        await ask("/recognize", { version: saved.transcript.version })();
        onAsked();
      }),
    stopReading: (job: string) =>
      act("stop", ask("/recognize/cancel", { job_id: job })),
    act,
    doing,
    behind,
    error,
    setError,
    requests: { read, write },
  };
}
export type ImageOnPage = ReturnType<typeof useImage>;
export type TextDraft = ImageOnPage["draft"];
