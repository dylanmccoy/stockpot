import { useEffect, useRef } from "react";
import { RequestError } from "./api";

// The browser suite asks more often, so its journeys do not sit out the wait.
export const POLL_MS = Number(import.meta.env.VITE_PLATFORM_POLL_MS) || 3000;

/**
 * Asks the server again every few seconds while `watch` names something. Each wait
 * starts after the reply, so two questions never overlap.
 *
 * - It stops when `watch` changes or becomes null, when the panel closes, on a 401 or
 *   404, and when `show` returns false. A reply that arrives after that is dropped.
 * - Any other failure is asked again. The last state stays on screen meanwhile.
 * - `ask` returns null for a reply that should change nothing.
 */
export function usePoll<T>({
  watch,
  ask,
  show,
  fail,
  now = false,
  every = POLL_MS,
}: {
  watch: string | null;
  ask: () => Promise<T | null>;
  show: (value: T) => boolean | void;
  fail?: (error: unknown) => void;
  /** Ask at once, for a panel whose first load is also its first poll. */
  now?: boolean;
  /** How long to wait after a reply. */
  every?: number;
}) {
  const latest = useRef({ ask, show, fail, every });
  latest.current = { ask, show, fail, every };
  useEffect(() => {
    if (watch === null) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      let value: T | null = null;
      let more = true;
      try {
        value = await latest.current.ask();
      } catch (e) {
        if (!active) return;
        latest.current.fail?.(e);
        more = !(e instanceof RequestError && [401, 404].includes(e.status));
      }
      if (!active) return;
      if (value !== null) more = latest.current.show(value) !== false;
      // Showing it can end the watch at once.
      if (more && active) timer = setTimeout(poll, latest.current.every);
    };
    if (now) void poll();
    else timer = setTimeout(poll, latest.current.every);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [watch, now]);
}
