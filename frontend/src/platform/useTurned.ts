import { useLayoutEffect, useRef, type RefObject } from "react";

const MOMENT_MS = 1000;
/** What a button meant last, and since when. */
export type Turned = { meaning: string; at: number };

/**
 * For a button that comes to mean something else while it is on screen. The function it returns says
 * whether that was less than a second ago, so a press was still aimed at what the button was before.
 * Pass `kept` when the button can leave the screen for a moment in between, or true while nobody can
 * press it yet.
 */
export function useTurned(
  meaning: string,
  kept: RefObject<Turned | undefined> | boolean = false,
) {
  const own = useRef<Turned>(undefined);
  const last = typeof kept === "boolean" ? own : kept;
  const held = kept === true;
  useLayoutEffect(() => {
    if (last.current?.meaning === meaning) return;
    const first = held || !last.current;
    last.current = { meaning, at: first ? -Infinity : Date.now() };
  }, [meaning, last, held]);
  return () => {
    const since = Date.now() - (last.current?.at ?? -Infinity);
    // A device clock that was set back proves nothing.
    return since >= 0 && since < MOMENT_MS;
  };
}
