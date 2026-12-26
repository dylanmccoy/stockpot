import { useEffect, useRef } from "react";
import { RequestError } from "./api";

// The browser suite asks more often, so its journeys do not sit out the wait.
export const POLL_MS = Number(import.meta.env.VITE_PLATFORM_POLL_MS) || 3000;

/** How long a read that is asked again anyway may take. Longer means that the server hangs. */
export const ANSWER_MS = 10_000;

/** Nothing came for `ANSWER_MS`. */
export class NoAnswerError extends Error {
  constructor() {
    super("The server gave no answer.");
  }
}

/**
 * Gives up a read after `ANSWER_MS`, and its late reply comes to nothing. Pass on the signal, so
 * that it does not hold a connection either. Never use it for a write, which can have been saved,
 * or for a read that nobody repeats.
 */
export async function inTime<T>(
  ask: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const cut = new AbortController();
  let limit: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, refuse) => {
    limit = setTimeout(() => {
      const why = new NoAnswerError();
      refuse(why);
      cut.abort(why);
    }, ANSWER_MS);
  });
  try {
    return await Promise.race([ask(cut.signal), late]);
  } finally {
    clearTimeout(limit);
  }
}

/**
 * Asks the server again every few seconds while `watch` names something. Each wait
 * starts after the reply, so two questions never overlap.
 *
 * - It stops when `watch` changes or becomes null, when the panel closes, on a 401 or
 *   404, and when `show` returns false. A reply that arrives after that is dropped.
 * - Any other failure is asked again. The last state stays on screen meanwhile. No reply for
 *   `ANSWER_MS` is one too. `ask` gets a signal for `read`, which then ends the request.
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
  ask: (signal: AbortSignal) => Promise<T | null>;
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
        value = await inTime((signal) => latest.current.ask(signal));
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
