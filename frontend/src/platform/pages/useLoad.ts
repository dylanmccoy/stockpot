import { useCallback, useEffect, useRef, useState } from "react";
import { RequestError } from "../api";
import { errorText, usePanelRequest } from "../usePanelRequest";
import { useVisit } from "./visit";

type Read = ReturnType<typeof usePanelRequest>["read"];
type Loaded<T> =
  | { state: "loading" | "missing"; data: null; error: "" }
  | { state: "failed"; data: null; error: string }
  | { state: "ready"; data: T; error: string };

/**
 * What a page reads when it opens. The page shows it by `state`:
 *
 * - `loading`, `ready` or `failed`, with why in `error`
 * - `missing` · The server has no such record, or it is another household's. It says the same.
 *
 * `load` returns null when the page was left meanwhile. `again` reads once more and keeps what is
 * on screen until the answer is in. If that fails, `error` says so beside it. The newest request
 * wins.
 */
export function useLoad<T>(
  load: (read: Read) => Promise<T | null>,
  {
    key = "",
    initial = null,
  }: {
    /** Reads again when it changes. */
    key?: string;
    /** A record that the server just returned. */
    initial?: T | null;
  } = {},
) {
  const { read } = usePanelRequest();
  const { retries, update } = useVisit();
  const [shown, setShown] = useState<Loaded<T>>(
    initial === null
      ? { state: "loading", data: null, error: "" }
      : { state: "ready", data: initial, error: "" },
  );
  const latest = useRef(load);
  latest.current = load;
  const turn = useRef(0);

  const again = useCallback(async () => {
    const mine = ++turn.current;
    // Something is on screen already, or this says that it is on its way.
    setShown((now) =>
      now.state === "ready"
        ? { ...now, error: "" }
        : { state: "loading", data: null, error: "" },
    );
    try {
      const data = await latest.current(read);
      if (data === null || mine !== turn.current) return;
      setShown({ state: "ready", data, error: "" });
      update({ cutOff: false });
    } catch (e) {
      if (mine !== turn.current) return;
      if (e instanceof TypeError) update({ cutOff: true });
      setShown((now) =>
        e instanceof RequestError && e.status === 404
          ? { state: "missing", data: null, error: "" }
          : now.state === "ready"
            ? { ...now, error: errorText(e) }
            : { state: "failed", data: null, error: errorText(e) },
      );
    }
  }, [read, update]);

  /** Shows what a save returned. A read still on its way is older. */
  const set = useCallback((data: T) => {
    turn.current++;
    setShown({ state: "ready", data, error: "" });
  }, []);

  const settled = useRef(false);
  settled.current = shown.state === "ready" && !shown.error;
  const asked = useRef(key);
  useEffect(() => {
    if (settled.current && asked.current === key) return;
    asked.current = key;
    void again();
  }, [again, retries, key]);
  return { ...shown, again, set };
}
