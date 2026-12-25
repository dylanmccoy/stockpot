import { useCallback, useRef } from "react";
import { useLeaveRemoved } from "../pages/address";
import { useVisit } from "../pages/visit";
import { say } from "../parts/Toast";
import { tabToken } from "../signIn";
import { errorText, usePanelRequest } from "../usePanelRequest";
import type { Captured } from "./PasteRecipe";
import { sentence } from "./words";

/**
 * Says that an import became a recipe, with Undo. That also works once the page was left. It
 * leaves the recipe and the import, which are gone then.
 */
export function useSavedToast() {
  const { write } = usePanelRequest();
  const owner = useRef(tabToken()).current;
  const { library } = useVisit();
  const leave = useRef(useLeaveRemoved());
  return useCallback(
    (made: Pick<Captured, "id" | "recipe_id" | "document">) => {
      const { title } = made.document as { title: string };
      say(title + " is saved", () => {
        let gone = false;
        write(`/imports/${made.id}/undo`, "POST", {}, () => (gone = true))
          .then(() => {
            if (gone) {
              const { id, recipe_id } = made;
              leave.current(
                ["/recipes/" + recipe_id, "/imports/" + id],
                "/recipes",
              );
              library.current.look?.();
              say(title + " was removed");
              return;
            }
            // The page was left, so nobody else says that it did not work.
            if (owner === tabToken())
              say(`${title} is still there. Open it to try again.`);
          })
          .catch((e: unknown) =>
            say(`${title} is still there. ${sentence(errorText(e))}`),
          );
      });
    },
    [write, owner, library],
  );
}
