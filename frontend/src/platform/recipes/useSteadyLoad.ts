import { useCallback, useRef, useState, type RefObject } from "react";
import { useLoad } from "../pages/useLoad";
import { drawInPlace } from "../steadyPage";
import { errorText, type usePanelRequest } from "../usePanelRequest";

type Read = ReturnType<typeof usePanelRequest>["read"];
type Shown<T> = {
  data: T | null;
  problem: string;
  /** Whether the problem is that only some of it could be read. */
  partly: boolean;
};
export type SteadyLoad<T> = Shown<T> & {
  /** Asks once more, without a press. */
  again: () => Promise<void>;
  /** Asks once more for the cook, so the problem goes at once. */
  retry: () => Promise<void>;
};

/** Only some of it could be read. `data` is what shows all the same, `why` the first failure. */
export class PartlyRead<T> extends Error {
  constructor(
    readonly data: T,
    readonly why: unknown,
  ) {
    super(errorText(why));
  }
}

/**
 * `useLoad` for a page with hundreds of cards: what it says and why it failed are both drawn with
 * `drawInPlace`, so neither moves a card under a finger. What was there stays until the new is in.
 * `load` returns null when the page was left meanwhile, or when there is nothing to ask for. It can
 * `show` what it knows so far.
 */
export function useSteadyLoad<T>(
  load: (
    read: Read,
    shown: T | null,
    show: (sofar: T) => void,
  ) => Promise<T | null>,
  {
    key,
    room,
    initial = null,
  }: { key: string; room: RefObject<HTMLElement | null>; initial?: T | null },
): SteadyLoad<T> {
  const [shown, setShown] = useState<Shown<T>>({
    data: initial,
    problem: "",
    partly: false,
  });
  const latest = useRef(shown);
  const turn = useRef(0);
  const { again } = useLoad(
    async (read) => {
      const mine = ++turn.current;
      const draw = (next: Shown<T>) => {
        const { data, problem, partly } = latest.current;
        if (mine !== turn.current) return;
        if (
          next.data === data &&
          next.problem === problem &&
          next.partly === partly
        )
          return;
        latest.current = next;
        drawInPlace(() => setShown(next), room.current);
      };
      try {
        const data = await load(read, latest.current.data, (sofar) =>
          // The server answers again, so an earlier problem is over until it fails once more.
          draw({ data: sofar, problem: "", partly: false }),
        );
        if (data === null) return null;
        draw({ data, problem: "", partly: false });
        return true;
      } catch (e) {
        const partly = e instanceof PartlyRead;
        const data = partly ? (e.data as T) : latest.current.data;
        draw({ data, problem: errorText(e), partly });
        // The page has to know that the server did not answer.
        throw partly ? e.why : e;
      }
    },
    { key },
  );
  const retry = useCallback(() => {
    latest.current = { ...latest.current, problem: "", partly: false };
    setShown(latest.current);
    return again();
  }, [again]);
  return { ...shown, again, retry };
}
