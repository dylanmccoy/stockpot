import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { request, RequestError } from "./api";

/** Ends the session in this tab. `App` provides it. */
export const SignOutContext = createContext<() => void>(() => undefined);

export const errorText = (e: unknown) =>
  e instanceof Error ? e.message : "Request failed";

/** The server settled the request, so sending it again is a new one. */
const isFinal = (e: unknown) =>
  e instanceof RequestError &&
  e.status >= 400 &&
  e.status < 500 &&
  ![401, 408, 429].includes(e.status);

const sessionToken = () => sessionStorage.getItem("platform-token");

/**
 * Requests for one open panel.
 *
 * - `read` and `write` return null when the panel closed or the sign-in changed
 *   before the reply. A 401 for the panel on screen signs out.
 * - `write` sends an idempotency key. An identical retry repeats the key until the
 *   server settles it.
 * - `run` does one action at a time and ignores others meanwhile. It shows what the
 *   action throws. Call the hook again for an action that may overlap.
 *
 * What a refusal means is the panel's business: catch it inside the action and rethrow.
 */
export function usePanelRequest() {
  const signOut = useContext(SignOutContext);
  const latestSignOut = useRef(signOut);
  latestSignOut.current = signOut;
  const mounted = useRef(false);
  const running = useRef(false);
  const keys = useRef(new Map<string, string>());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Before paint, so a late 401 cannot sign out whatever replaced this panel.
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const guarded = useCallback(
    async <T>(send: () => Promise<T>): Promise<T | null> => {
      const owner = sessionToken();
      const current = () => mounted.current && owner === sessionToken();
      try {
        const result = await send();
        return current() ? result : null;
      } catch (e) {
        if (!current()) return null;
        if (e instanceof RequestError && e.status === 401)
          latestSignOut.current();
        throw e;
      }
    },
    [],
  );

  /** A body asks the server for a preview. Nothing is saved either way. */
  const read = useCallback(
    <T>(path: string, body?: object) =>
      guarded(() => (body ? request<T>(path, "POST", body) : request<T>(path))),
    [guarded],
  );

  const write = useCallback(
    <T>(path: string, method: string, body: object) =>
      guarded(async () => {
        const signature = JSON.stringify([path, method, body]);
        const key = keys.current.get(signature) ?? crypto.randomUUID();
        keys.current.set(signature, key);
        try {
          const result = await request<T>(path, method, {
            operation_id: key,
            ...body,
          });
          keys.current.delete(signature);
          return result;
        } catch (e) {
          if (isFinal(e)) keys.current.delete(signature);
          throw e;
        }
      }),
    [guarded],
  );

  const run = useCallback(async (action: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    const owner = sessionToken();
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      if (mounted.current && owner === sessionToken()) setError(errorText(e));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, []);

  return { read, write, run, busy, error, setError };
}
