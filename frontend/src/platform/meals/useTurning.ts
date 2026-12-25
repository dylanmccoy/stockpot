import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as Press,
} from "react";
import { useVisible } from "../pages/useOnline";
import { useMedia } from "../useMedia";

export const TURN_MS = 7000;
/** So long after a turn a press can still be meant for what was there before. */
const MOMENT_MS = 1000;
const SWIPE_PX = 40;

/**
 * Which of the ideas is shown. It goes to the next one by itself until the cook does something with
 * them, and then stops until “Play” or until the page is opened again. `ids` name them, so that the
 * one on screen stays when others come.
 */
export function useTurning(ids: string[]) {
  const reduced = useMedia("(prefers-reduced-motion: reduce)");
  const visible = useVisible();
  const [current, setCurrent] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  /** A mouse over them, or the focus on “Pause”, only makes it wait. */
  const [over, setOver] = useState(false);
  const [onPause, setOnPause] = useState(false);
  const [down, setDown] = useState(false);
  /** Goes up with each start, so the line below a small dish begins anew. */
  const [turn, setTurn] = useState(0);
  const index = Math.max(0, ids.indexOf(current ?? ""));
  const several = ids.length > 1;
  const turns = several && !reduced;
  const running = turns && !stopped && !over && !onPause && !down && visible;

  const turned = useRef(-Infinity);
  const next = ids[(index + 1) % ids.length] ?? null;
  const shown = ids[index] ?? null;
  useEffect(() => {
    if (!running) return;
    setTurn((n) => n + 1);
    const timer = setTimeout(() => {
      turned.current = Date.now();
      setCurrent(next);
    }, TURN_MS);
    return () => clearTimeout(timer);
  }, [running, shown, next]);

  // The one on screen stays when others come. One that is gone counts as a turn.
  useEffect(() => {
    if (!shown || shown === current) return;
    if (current) turned.current = Date.now();
    setCurrent(shown);
  }, [shown, current]);

  // The finger can go up beside the card.
  useEffect(() => {
    if (!down) return;
    const up = () => setDown(false);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [down]);

  const stop = useCallback(() => setStopped(true), []);
  /** Shows one because the cook asked for it. */
  const show = useCallback((id: string) => {
    setStopped(true);
    turned.current = -Infinity;
    setCurrent(id);
  }, []);
  const go = (by: 1 | -1) => {
    const to = ids[(index + by + ids.length) % ids.length];
    show(to);
    return to;
  };

  const start = useRef<{ x: number; y: number; at: number } | null>(null);
  const swiped = useRef(false);
  return {
    index,
    several,
    /** Whether it can turn by itself, so that there is something to pause. */
    turns,
    running,
    stopped,
    turn,
    ...{ stop, show, go },
    /** Whether a press began just after it turned by itself, so it was meant for the one before. */
    isTooSoon: () => {
      const since = (start.current?.at ?? Date.now()) - turned.current;
      return since >= 0 && since < MOMENT_MS;
    },
    pause: {
      onFocus: () => setOnPause(true),
      onBlur: () => setOnPause(false),
      onClick: () => {
        // The focus stays on the button, and “Play” has to start it all the same.
        if (stopped) setOnPause(false);
        setStopped(!stopped);
      },
    },
    hover: {
      onPointerEnter: (e: Press) => e.pointerType === "mouse" && setOver(true),
      onPointerLeave: () => setOver(false),
    },
    /** For the card. `onSwipe` runs once a finger went sideways, and that press is no other one. */
    press: (onSwipe: (id: string) => void) => ({
      onPointerDown: (e: Press) => {
        swiped.current = false;
        start.current = { x: e.clientX, y: e.clientY, at: Date.now() };
        setDown(true);
      },
      onPointerCancel: () => {
        start.current = null;
      },
      onPointerUp: (e: Press) => {
        const from = start.current;
        if (!from || e.pointerType === "mouse" || !several) return;
        const [x, y] = [e.clientX - from.x, e.clientY - from.y];
        if (Math.abs(x) < SWIPE_PX || Math.abs(x) <= Math.abs(y)) return;
        swiped.current = true;
        onSwipe(go(x < 0 ? 1 : -1));
      },
      onClickCapture: (e: {
        preventDefault(): void;
        stopPropagation(): void;
      }) => {
        if (swiped.current) {
          e.preventDefault();
          e.stopPropagation();
        }
        swiped.current = false;
        stop();
      },
    }),
  };
}
