import { useCallback, useRef, useState } from "react";
import { readPrivateDraft, writePrivateDraft } from "../draftStorage";
import { tabToken } from "../signIn";

/**
 * Something this tab keeps until the server has it, also after a reload.
 *
 * A request can end after its page was left, when another visit shows the same thing. So `change`
 * starts from what is kept and not from what is on screen, and `refresh` shows what is kept. An
 * edit of something saved has a version to compare, so that one uses `useRecoverableDraft`. Four
 * keep edits here and compare the versions themselves: Stock, which has some for several foods at
 * once, the drawing of a recipe and the new name of a tag, which are replaced whole and have nothing
 * to merge, and the sheet of a plan, which mostly holds a new plan and closes with the job that saves
 * it.
 */
export function useKept<T>(scope: string, empty: T) {
  const owner = useRef(tabToken()).current;
  const stored = useCallback(
    () => readPrivateDraft<T>(scope, "", owner)?.value,
    [scope, owner],
  );
  const [shown, setShown] = useState(() => stored() ?? empty);
  // For a browser that stores nothing.
  const known = useRef(shown);
  const latest = useCallback(() => stored() ?? known.current, [stored]);
  const refresh = useCallback(() => setShown(latest()), [latest]);
  /** `keep` leaves the screen as it is until `refresh`. */
  const keep = useCallback(
    (next: (now: T) => T) => {
      known.current = next(latest());
      writePrivateDraft(scope, "", owner, known.current);
    },
    [latest, scope, owner],
  );
  const change = useCallback(
    (next: (now: T) => T) => {
      keep(next);
      setShown(known.current);
    },
    [keep],
  );
  return { shown, latest, keep, change, refresh };
}
