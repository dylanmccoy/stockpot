import { useEffect, useRef, useState } from "react";
import type { Line, Reply } from "../api";
import type { Interpretation } from "../IngredientReview";
import { mergeReading, readingOf, type ReadWords } from "../lineReading";
import { errorText, usePanelRequest } from "../usePanelRequest";

/** Asks the server once for the same words. What failed is asked again. */
export function useWords(): ReadWords {
  const { read } = usePanelRequest();
  const [words] = useState(() => {
    const asked = new Map<string, Promise<Interpretation>>();
    return (text: string, match: boolean) => {
      const key = JSON.stringify([text, match]);
      const before = asked.get(key);
      if (before) return before;
      const answer = readWords(read, text, match);
      asked.set(key, answer);
      answer.catch(() => asked.delete(key));
      return answer;
    };
  });
  return words;
}

/** Reads words as the server does. It stores nothing. */
export async function readWords(
  read: ReturnType<typeof usePanelRequest>["read"],
  text: string,
  match: boolean,
): Promise<Interpretation> {
  const found = await read<Reply<"ReadLine">>("/ingredients/interpret", {
    text,
    ...(match ? { match } : {}),
  });
  // Only once the page was left or somebody else signed in.
  if (!found) throw new Error("Nobody waits for this reading.");
  return { ...(found as Interpretation), source_text: text };
}

export type Shown = {
  reading: Interpretation;
  /** What was set by hand and goes with the words of now. */
  lost: string[];
  /** It does not fit the words of now, so it counts for nothing until someone checks it. */
  unmatched: boolean;
};

/**
 * What Save would store for a line, for its open details. Null until the server has read it.
 *
 * - A reading in the draft that belongs to the words shows as it is.
 * - Another one shows until the server has read the new words, so that nothing moves under a cook
 *   who types. A reply counts only for its own question, and never replaces a later change.
 */
export function useReading(
  line: Line,
  text: string,
  saved: Line | undefined,
  /** A save would look for its foods. */
  match: boolean,
  words: ReadWords,
) {
  const own = line.interpretation ?? null;
  const todo = readingOf(line, text, saved);
  const asks = !!text && (todo.does !== "keep" || !own);
  const question = asks
    ? JSON.stringify([text, match, todo.does === "merge" && own, todo.does])
    : "";
  const [answer, setAnswer] = useState<(Shown & { to: string }) | null>(null);
  const [failed, setFailed] = useState({ to: "", error: "" });
  const [tries, setTries] = useState(0);
  const now = useRef(todo);
  now.current = todo;
  const first = useRef(true);

  useEffect(() => {
    if (!question) return;
    let current = true;
    const ask = async () => {
      const it = now.current;
      try {
        const next: Shown =
          it.does === "merge"
            ? await mergeReading(words, it.own, it.words, text).then(
                ({ shown, lost, unmatched }) => ({
                  reading: shown,
                  lost,
                  unmatched,
                }),
              )
            : {
                reading: await words(text, match),
                lost: [],
                unmatched: false,
              };
        if (!current) return;
        setAnswer({ ...next, to: question });
        setFailed({ to: "", error: "" });
      } catch (e) {
        if (current) setFailed({ to: question, error: errorText(e) });
      }
    };
    // Not at each letter that is typed.
    const timer = setTimeout(() => void ask(), first.current ? 0 : 300);
    first.current = false;
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [question, tries, words, text, match]);

  const answered = answer?.to === question ? answer : null;
  const error = asks && failed.to === question ? failed.error : "";
  const byHand = todo.does === "merge" || (todo.does === "keep" && own);
  const shown: Shown | null = byHand
    ? answered && !answered.unmatched
      ? answered
      : { reading: own!, lost: [], unmatched: !!answered?.unmatched }
    : (answered ??
      answer ??
      (own && { reading: own, lost: [], unmatched: false }));
  return {
    shown,
    /** The words of now were not read yet. */
    waiting: asks && !answered && !error,
    error,
    again: () => {
      setFailed({ to: "", error: "" });
      setTries((n) => n + 1);
    },
  };
}
