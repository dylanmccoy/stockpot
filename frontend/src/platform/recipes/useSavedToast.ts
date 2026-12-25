import { useCallback, useEffect, useRef } from "react";
import { say } from "../parts/Toast";
import { tabToken } from "../signIn";
import { errorText, usePanelRequest } from "../usePanelRequest";
import type { Captured } from "./PasteRecipe";
import { sentence } from "./words";

/** Says that a pasted text became a recipe, with Undo. That also works once the page was left. */
export function useSavedToast(onUndone: () => void) {
  const { write } = usePanelRequest();
  const owner = useRef(tabToken()).current;
  const undone = useRef(onUndone);
  undone.current = onUndone;
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return useCallback(
    (made: Captured) => {
      const { title } = made.document as { title: string };
      say(title + " is saved", () => {
        let gone = false;
        write(`/imports/${made.id}/undo`, "POST", {}, () => (gone = true))
          .then(() => {
            if (gone) return here.current && undone.current();
            // The page was left, so nobody else says that it did not work.
            if (owner === tabToken())
              say(`${title} is still there. Open it to try again.`);
          })
          .catch((e: unknown) =>
            say(`${title} is still there. ${sentence(errorText(e))}`),
          );
      });
    },
    [write, owner],
  );
}
