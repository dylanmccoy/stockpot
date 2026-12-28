import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { Reply } from "../api";
import { useVisit } from "../pages/visit";
import { PartlyRead, useSteadyLoad } from "./useSteadyLoad";

/** The texts of a line. Every second one has the words that were typed. */
export type FoundLine = string[];
/** What the server last found. */
export type Found = {
  /** What it was asked for. */
  of: string;
  /** The lines of each recipe with the words that its title lacks. Null when that could not be read. */
  lines: ReadonlyMap<string, FoundLine[]> | null;
};
export type Typed = {
  /** What is in the box, or nothing for a web address. */
  words: string;
  /** What the server found for those words. Null until it has said so. */
  lines: ReadonlyMap<string, FoundLine[]> | null;
  /** Whether the server is asked for them by now. */
  asked: boolean;
  /** Why ingredients and steps were not searched. */
  problem: string;
  tooLong: boolean;
  retry: () => Promise<void>;
  /** To be told that the list was read, or a part of it that was new. */
  listRead: () => void;
};

/** As many letters as the server takes. */
export const LONGEST_SEARCH = 300;
/** How long the typing has to rest before the server is asked. */
export const REST_MS = 200;

/**
 * The recipes that have the typed words anywhere. The titles are compared on the page, at once. This
 * asks the server for the rest. An answer to other words is never given.
 */
export function useWords(
  text: string,
  room: RefObject<HTMLElement | null>,
): Typed {
  const { library } = useVisit();
  // Half of a sign, as a cut-off paste can leave, fits in no address.
  const words = text
    .replace(/\p{Cs}/gu, "")
    .trim()
    .replace(/\s+/g, " ");
  const tooLong = words.length > LONGEST_SEARCH;
  const wanted = tooLong ? "" : words;
  const [of, setOf] = useState(wanted);
  /** Whether to ask by now. Before the recipes are in, there is no card to show. */
  const ready = useRef(false);
  useEffect(() => {
    if (!wanted) return setOf("");
    const rest = window.setTimeout(() => setOf(wanted), REST_MS);
    return () => window.clearTimeout(rest);
  }, [wanted]);

  const { data, problem, again, retry } = useSteadyLoad<Found>(
    async (read, before, show) => {
      if (!ready.current) return null;
      // Whatever is asked now, a failure of before says nothing about it.
      if (before) show(before);
      if (!of) return null;
      try {
        const reply = await read<Reply<"RecipesWithWords">>(
          "/recipe-words?q=" + encodeURIComponent(of),
        );
        return (
          reply && {
            of,
            lines: new Map(reply.recipes.map(({ id, lines }) => [id, lines])),
          }
        );
      } catch (e) {
        // What was found for the same words is still the best there is.
        throw before?.of === of
          ? e
          : new PartlyRead({ of, lines: null }, e, false);
      }
    },
    { key: of, room, initial: library.current.found },
  );
  library.current.found = data;

  const answer = wanted && data?.of === wanted ? data : null;
  const listRead = useCallback(() => {
    ready.current = true;
    void again();
  }, [again]);
  const lines = answer?.lines ?? null;
  const why = answer ? problem : "";
  const asked = !!wanted && of === wanted;
  return useMemo(
    () => ({ words, lines, asked, problem: why, tooLong, retry, listRead }),
    [words, lines, asked, why, tooLong, retry, listRead],
  );
}
