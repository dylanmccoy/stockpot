import { useLayoutEffect, useRef, type MutableRefObject } from "react";

const MOMENT_MS = 1000;
/** What a button meant last, and since when. */
export type Turned = { meaning: string; at: number };

/**
 * For a button that comes to mean something else while it is on screen. The function it returns says
 * whether that was less than a second ago, so a press was still aimed at what the button was before.
 * Pass `kept` when the button can leave the screen for a moment in between.
 */
export function useTurned(
  meaning: string,
  kept?: MutableRefObject<Turned | undefined>,
) {
  const own = useRef<Turned>();
  const last = kept ?? own;
  useLayoutEffect(() => {
    if (last.current?.meaning === meaning) return;
    last.current = { meaning, at: last.current ? Date.now() : -Infinity };
  }, [meaning, last]);
  return () => {
    const since = Date.now() - (last.current?.at ?? -Infinity);
    // A device clock that was set back proves nothing.
    return since >= 0 && since < MOMENT_MS;
  };
}
