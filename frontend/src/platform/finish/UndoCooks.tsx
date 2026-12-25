import {
  createContext,
  useCallback,
  useContext,
  useRef,
  type ReactNode,
} from "react";
import type { Reply } from "../api";
import { finishOf } from "../cooking/cooks";
import { useCooking } from "../cooking/useCooking";
import { useOpen } from "../pages/address";
import { say } from "../parts/Toast";
import { sentence } from "../recipes/words";
import { rememberSignIn } from "../signIn";
import { isFinal, usePanelRequest, whyRefused } from "../usePanelRequest";
import { keepStayed } from "./kept";

type Undo = (recordId: string) => Promise<void>;
const UndoContext = createContext<Undo | null>(null);

/** Takes a finished cook back and opens the copy that goes on, with its answers. */
export function useUndoCook() {
  const undo = useContext(UndoContext);
  if (!undo) throw new Error("A page needs UndoCooks around it");
  return undo;
}

/**
 * Around every page, because the message with Undo stays when the page that saved is left. An undo
 * without an answer can be sent again with the same key, so it opens one copy.
 */
export function UndoCooks({ children }: { children: ReactNode }) {
  const { write } = usePanelRequest();
  const { look } = useCooking();
  const open = useRef(useOpen());
  const keys = useRef(new Map<string, string>());
  const undo = useCallback<Undo>(
    async (recordId) => {
      const mine = rememberSignIn();
      const operation_id = keys.current.get(recordId) ?? crypto.randomUUID();
      keys.current.set(recordId, operation_id);
      const show = async (id: string) => {
        open.current(finishOf({ id }));
        await look();
      };
      try {
        const copy = await write<Reply<"TakenBackCook">>(
          `/cook-records/meals/${encodeURIComponent(recordId)}/undo`,
          "POST",
          { operation_id },
        );
        if (!copy) return;
        keepStayed(copy.id, copy.kept);
        await show(copy.id);
      } catch (e) {
        // The next person must not read about it.
        if (!mine()) return;
        const why = whyRefused(e);
        if (!isFinal(e))
          return void say(
            "No answer came, so this cook may not be taken back yet",
            () => void undo(recordId),
          );
        say(sentence(why?.message ?? "It could not be taken back"));
        const copy = (e as { detail?: { cook_session_id?: string } }).detail
          ?.cook_session_id;
        if (why?.code === "already_closed" && copy) await show(copy);
      }
    },
    [write, look],
  );
  return <UndoContext.Provider value={undo}>{children}</UndoContext.Provider>;
}
