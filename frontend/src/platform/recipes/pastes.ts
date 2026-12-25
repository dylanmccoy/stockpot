import { useCallback, useRef, useState } from "react";
import { readPrivateDraft, writePrivateDraft } from "../draftStorage";
import { tabToken } from "../signIn";

/** A pasted link that the server has not taken yet. Only this tab knows its whole address. */
export type Paste = {
  /** The key of the request. The same one goes with every try, so one import results. */
  id: string;
  url: string;
  state: "sending" | "unanswered" | "refused" | "gone";
  /** Why the server refused it. */
  reason?: string;
};

const SCOPE = "pasted-links";
const read = (owner: string | null) =>
  readPrivateDraft<Paste[]>(SCOPE, "", owner)?.value;

/** The pasted links that wait, also after a reload. What another visit of the page changed counts too. */
export function usePastes() {
  const owner = useRef(tabToken()).current;
  const [pastes, setPastes] = useState(() => read(owner) ?? []);
  const known = useRef(pastes);
  const latest = useCallback(() => read(owner) ?? known.current, [owner]);
  const update = useCallback(
    (change: (pastes: Paste[]) => Paste[]) => {
      known.current = change(latest());
      writePrivateDraft(SCOPE, "", owner, known.current);
      setPastes(known.current);
    },
    [latest, owner],
  );
  const set = useCallback(
    (id: string, change: Partial<Paste>) =>
      update((all) => all.map((p) => (p.id === id ? { ...p, ...change } : p))),
    [update],
  );
  const drop = useCallback(
    (id: string) => update((all) => all.filter((p) => p.id !== id)),
    [update],
  );
  return { pastes, latest, update, set, drop };
}
