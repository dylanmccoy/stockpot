import { useEffect, useRef } from "react";
import { request, RequestError } from "./api";

/**
 * API calls for one open panel. A reply that arrives after sign-out, an account
 * switch or the panel closing is dropped, and an identical retry keeps its key.
 */
export function useGuardedRequest(onUnauthorized: () => void) {
  const mounted = useRef(false);
  const pending = useRef<{ signature: string; id: string } | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function send<T>(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<T | null> {
    const owner = sessionStorage.getItem("platform-token");
    const current = () =>
      mounted.current && owner === sessionStorage.getItem("platform-token");
    try {
      const result = await request<T>(path, method, body);
      return current() ? result : null;
    } catch (e) {
      if (!current()) return null;
      if (e instanceof RequestError && e.status === 401) onUnauthorized();
      throw e;
    }
  }

  async function write<T>(path: string, method: string, body: object) {
    const signature = JSON.stringify([path, method, body]);
    if (pending.current?.signature !== signature)
      pending.current = { signature, id: crypto.randomUUID() };
    const result = await send<T>(path, method, {
      operation_id: pending.current.id,
      ...body,
    });
    pending.current = null;
    return result;
  }

  return { send, write, mounted };
}

/** The body of a refused request, when the server sent one. */
export function refusedDetail(e: unknown) {
  return e instanceof RequestError
    ? (e.detail as
        | { message?: string; version?: number; current_revision?: string }
        | undefined)
    : undefined;
}
