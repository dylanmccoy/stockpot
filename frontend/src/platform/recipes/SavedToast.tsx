import {
  createContext,
  useCallback,
  useContext,
  useRef,
  type ReactNode,
} from "react";
import { useLeaveRemoved } from "../pages/address";
import { useVisit } from "../pages/visit";
import { say } from "../parts/Toast";
import { rememberSignIn } from "../signIn";
import { errorText, isFinal, usePanelRequest } from "../usePanelRequest";
import type { Captured } from "./PasteRecipe";
import { sentence } from "./words";

type Made = Pick<Captured, "id" | "recipe_id" | "document">;
const SavedToastContext = createContext<((made: Made) => void) | null>(null);

/** Says that an import became a recipe, with Undo. */
export function useSavedToast() {
  const sayHow = useContext(SavedToastContext);
  if (!sayHow) throw new Error("A page needs a SavedToasts around it");
  return sayHow;
}

/**
 * Around every page, because the message and its Undo stay when the page that saved is left. Undo
 * leaves the recipe and the import, which are gone then.
 */
export function SavedToasts({ children }: { children: ReactNode }) {
  const { write } = usePanelRequest();
  const { library } = useVisit();
  // The message outlives this render, and any of these does the same.
  const leave = useRef(useLeaveRemoved()).current;
  const sayHow = useCallback(
    ({ id, recipe_id, document }: Made) => {
      const { title } = document as { title: string };
      const undo = () => {
        const mine = rememberSignIn();
        write(`/imports/${id}/undo`, "POST", {})
          .then((undone) => {
            if (!undone) return;
            leave(["/recipes/" + recipe_id, "/imports/" + id], "/recipes");
            library.current.look?.();
            say(title + " was removed");
          })
          .catch((e: unknown) => {
            // The next person must not read about it.
            if (!mine()) return;
            const why = sentence(errorText(e));
            if (isFinal(e)) say(`${title} is still there. ${why}`);
            // The same request again tells whether the recipe is gone.
            else say(`${title} may still be there. ${why}`, undo);
          });
      };
      say(title + " is saved", undo);
    },
    [write, leave, library],
  );
  return (
    <SavedToastContext.Provider value={sayHow}>
      {children}
    </SavedToastContext.Provider>
  );
}
