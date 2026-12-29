import {
  createContext,
  useCallback,
  useContext,
  useEffect,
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
import { OPENING_LIMIT_MS } from "../steadyPage";
import { isFinal, usePanelRequest, whyRefused } from "../usePanelRequest";
import { keepStayed } from "./kept";

/** `quiet` is for a button that says by itself that it is on its way. */
type Undo = (recordId: string, quiet?: boolean) => Promise<void>;
const UndoContext = createContext<Undo | null>(null);

/** Ends at the limit too, for what is good to have but nobody should wait for. */
const atMost = (work: Promise<unknown>) =>
  Promise.race([
    work,
    new Promise((over) => window.setTimeout(over, OPENING_LIMIT_MS)),
  ]);

/** Takes a finished cook back and opens the copy that goes on, with its answers. */
export function useUndoCook() {
  const undo = useContext(UndoContext);
  if (!undo) throw new Error("A page needs UndoCooks around it");
  return undo;
}

/**
 * Around every page, because the message with Undo stays when the page that saved is left. An undo
 * without an answer can be sent again with the same key, so it opens one copy. Until it is known what
 * came of it, a message says that it is on its way.
 */
export function UndoCooks({ children }: { children: ReactNode }) {
  const { write } = usePanelRequest();
  const { look } = useCooking();
  const open = useRef(useOpen());
  const keys = useRef(new Map<string, string>());
  const waiting = useRef(new Set<() => void>());
  // The next person must not read about it.
  useEffect(() => {
    const all = waiting.current;
    return () => all.forEach((close) => close());
  }, []);
  const undo = useCallback<Undo>(
    async (recordId, quiet = false) => {
      const mine = rememberSignIn();
      const operation_id = keys.current.get(recordId) ?? crypto.randomUUID();
      keys.current.set(recordId, operation_id);
      const close = quiet
        ? () => undefined
        : say("Taking it back…", undefined, true);
      waiting.current.add(close);
      const over = () => {
        waiting.current.delete(close);
        close();
      };
      /** The list of cooks names the dishes, so the page has its title at once. */
      const show = async (id: string) => {
        await atMost(look());
        if (mine()) open.current(finishOf({ id }));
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
        over();
        const why = whyRefused(e);
        if (!isFinal(e))
          return void say(
            "No answer came, so this cook may not be taken back yet",
            () => void undo(recordId),
          );
        say(sentence(why?.message ?? "It could not be taken back"));
        const copy = why?.cook_session_id;
        if (why?.code === "already_closed" && copy) await show(copy);
      } finally {
        over();
      }
    },
    [write, look],
  );
  return <UndoContext.Provider value={undo}>{children}</UndoContext.Provider>;
}
