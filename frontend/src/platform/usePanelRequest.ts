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
export const isFinal = (e: unknown) =>
  e instanceof RequestError &&
  e.status >= 400 &&
  e.status < 500 &&
  ![401, 408, 429].includes(e.status);

/** What the server said about a refusal, when it sent more than a message. */
export const refusedDetail = (e: unknown) =>
  e instanceof RequestError
    ? (e.detail as
        | {
            /** Why, in a fixed form. Check this and never `message`, which can be reworded. */
            code?: string;
            message?: string;
            version?: number;
            state?: string;
            proposal_id?: string;
            current_revision?: string;
            applied_revision?: string | null;
          }
        | undefined)
    : undefined;

const sessionToken = () => sessionStorage.getItem("platform-token");

/**
 * Requests for one open panel.
 *
 * - `read` and `write` return null when the panel closed or the sign-in changed
 *   before the reply. A 401 for the panel on screen signs out.
 * - `write` sends an idempotency key. An identical retry repeats the key until the
 *   server settles it. A body with its own `operation_id` keeps that one. `onSaved`
 *   runs once the save is acknowledged, even if the panel has closed since. Use it
 *   to drop the draft this tab kept, not to change what is on screen.
 * - `run` does one action at a time and ignores others meanwhile. It shows what the
 *   action throws, and signs out on a 401 from an upload that cannot use `write`.
 *   Call the hook again for an action that may overlap.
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
  const ended = useRef<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Before paint, so a late 401 cannot sign out whatever replaced this panel.
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** One 401 signs out once, though `run` sees it again after `read` or `write`. */
  const signOutOn401 = useCallback((e: unknown) => {
    if (!(e instanceof RequestError) || e.status !== 401) return;
    if (ended.current === e) return;
    ended.current = e;
    latestSignOut.current();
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
        signOutOn401(e);
        throw e;
      }
    },
    [signOutOn401],
  );

  /** A body asks the server for a preview. Nothing is saved either way. */
  const read = useCallback(
    <T>(path: string, body?: object) =>
      guarded(() => (body ? request<T>(path, "POST", body) : request<T>(path))),
    [guarded],
  );

  const write = useCallback(
    <T>(
      path: string,
      method: string,
      body: object,
      onSaved?: (result: T) => void,
    ) =>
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
          onSaved?.(result);
          return result;
        } catch (e) {
          if (isFinal(e)) keys.current.delete(signature);
          throw e;
        }
      }),
    [guarded],
  );

  const run = useCallback(
    async (action: () => Promise<void>) => {
      if (running.current) return;
      running.current = true;
      const owner = sessionToken();
      setBusy(true);
      setError("");
      try {
        await action();
      } catch (e) {
        if (mounted.current && owner === sessionToken()) {
          setError(errorText(e));
          signOutOn401(e);
        }
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [signOutOn401],
  );

  return { read, write, run, busy, error, setError };
}
