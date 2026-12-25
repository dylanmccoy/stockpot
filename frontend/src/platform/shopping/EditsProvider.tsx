import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useKept } from "../recipes/useKept";
import { settle, type Edit, type Edits } from "./edits";
import { useShoppingList } from "./ShoppingList";

type KeptEdits = {
  edits: Edits;
  set: (id: string, edit: Edit | null) => void;
  /** Whether a sheet shows the boxes. What is typed in them stays, also when it changes nothing. */
  setTyping: (on: boolean) => void;
};
const EditsContext = createContext<KeptEdits | null>(null);
/** The changes of items that this tab keeps until they are saved. */
export const useEdits = () => useContext(EditsContext)!;

const NOTHING: Edits = {};
/**
 * Compares the edits with each list that is read, on every page and also with no sheet open. A
 * save that the list has shown once is done, whatever happens to the item afterwards.
 */
export function EditsProvider({ children }: { children: ReactNode }) {
  const { items, bought, removed } = useShoppingList();
  const { shown: edits, change } = useKept("shopping-edits", NOTHING);
  const [typing, setTyping] = useState(false);
  useLayoutEffect(() => {
    if (!items) return;
    const next = (now: Edits) => settle(now, items, bought, removed, typing);
    if (next(edits) !== edits) change(next);
  }, [edits, items, bought, removed, typing, change]);
  const set = useCallback(
    (id: string, edit: Edit | null) =>
      change(({ [id]: _before, ...others }) =>
        edit ? { ...others, [id]: edit } : others,
      ),
    [change],
  );
  const kept = useMemo(() => ({ edits, set, setTyping }), [edits, set]);
  return <EditsContext.Provider value={kept}>{children}</EditsContext.Provider>;
}
