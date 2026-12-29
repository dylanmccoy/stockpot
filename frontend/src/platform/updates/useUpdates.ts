import { useCallback, useEffect, useRef, useState } from "react";
import { RequestError, type Reply } from "../api";
import { useLoad } from "../pages/useLoad";
import { useHere } from "../pages/useOnline";
import { usePanelRequest } from "../usePanelRequest";
import { POLL_MS, usePoll } from "../usePoll";
import {
  holdBar,
  loadedAfter,
  loadRelease,
  lookForRelease,
  rememberLoaded,
} from "./release";

export type Updates = Reply<"Updates">;
const PATH = "/updates";
/** How often the page looks while nothing runs. Somebody else can start the update. */
const IDLE_MS = 60_000;
/** The app comes back within a minute or two. After this, somebody has to look at the PC. */
const AWAY_LIMIT_MS = 10 * 60_000;

/**
 * What the installation says about updates, followed while the page is seen.
 *
 * - `away` · An update runs and the app gives no answer. `long` if that lasts too long.
 * - `installed` · The app has the update that this page watched, or loaded itself for.
 *
 * Once that update is there, the page loads the new release by itself, unless `keepsText` says that
 * it holds something that would be lost.
 */
export function useUpdates(keepsText: () => boolean) {
  const { read } = usePanelRequest();
  const { state, data, error, again, set } = useLoad((read) =>
    read<Updates>(PATH),
  );
  const [gone, setGone] = useState(false);
  const [away, setAway] = useState<"" | "away" | "long">("");
  const [installed, setInstalled] = useState<string | null>(loadedAfter);
  /** The answers that got lost in a row: the first and the last one. */
  const lost = useRef<{ first: number; last: number } | null>(null);
  /** When the release came that was in use while this page saw an update run. */
  const watched = useRef<string | null>(null);
  const keeps = useRef(keepsText);
  keeps.current = keepsText;

  const running = data?.running ?? null;
  const installs =
    running && (running.by === "request" || running.state === "installing");
  useEffect(() => {
    if (!installs) return;
    watched.current ??= data!.updated_at;
    holdBar(true);
  }, [installs, data]);
  /** The page can be left while it asks for the new release. */
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
      holdBar(false);
    };
  }, []);

  /** The update that this page watched is over. */
  const ended = useCallback(async ({ updated_at }: Updates) => {
    const before = watched.current;
    watched.current = null;
    if (updated_at && updated_at !== before) {
      setInstalled(updated_at);
      const newer = await lookForRelease();
      if (!open.current) return;
      if (newer && !keeps.current() && rememberLoaded(updated_at))
        return loadRelease();
    }
    holdBar(false);
  }, []);
  const runs = !!running;
  useEffect(() => {
    if (data && !runs && watched.current) void ended(data);
  }, [data, runs, ended]);

  const look = useCallback(async () => {
    const next = await read<Updates>(PATH);
    if (next) set(next);
    return next;
  }, [read, set]);

  // What was on screen before the page was left can be days old.
  const here = useHere();
  const [left, setLeft] = useState(false);
  if (!here && !left) setLeft(true);
  const follows = here && state === "ready" && !gone && data?.managed;
  usePoll({
    watch: follows ? (running ? "running" : "idle") : null,
    now: left,
    every: running || away ? POLL_MS : IDLE_MS,
    ask: (signal) => read<Updates>(PATH, undefined, signal),
    show: (next) => {
      lost.current = null;
      setAway("");
      set(next);
    },
    fail: (e) => {
      if (e instanceof RequestError) {
        // An earlier release, without this route, is in use again.
        if (e.status === 404) {
          setGone(true);
          holdBar(false);
        }
        lost.current = null;
        return setAway("");
      }
      const now = Date.now();
      const all = lost.current;
      // A page that was frozen in between has not waited all that time.
      if (!all || now - all.last > 60_000)
        lost.current = { first: now, last: now };
      else all.last = now;
      if (running)
        setAway(now - lost.current!.first > AWAY_LIMIT_MS ? "long" : "away");
    },
  });
  return {
    state: gone ? ("missing" as const) : state,
    data,
    error,
    again,
    look,
    away: here ? away : "",
    installed: !!installed && installed === data?.updated_at,
  };
}
