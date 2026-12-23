import {
  createContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/** How long a page may keep its controls back for a slow reply. */
export const OPENING_LIMIT_MS = 2000;
/** How long the click may come after the finger or the button goes up. */
const CLICK_MS = 100;
const CONTROLS =
  "a[href], button, input, select, summary, textarea, [tabindex='0']";

/** Counts a read as part of opening the page. Call the result once it is answered. */
export const OpeningContext = createContext<() => () => void>(
  () => () => undefined,
);

/**
 * Whether a page is still opening: something it asked for on arrival has no answer yet.
 * Failures are answers too, and nothing holds it longer than `OPENING_LIMIT_MS`.
 */
export function useOpening() {
  const [opening, setOpening] = useState(true);
  const [answers, setAnswers] = useState(0);
  const waiting = useRef(0);
  const begin = useCallback(() => {
    waiting.current++;
    return () => {
      waiting.current--;
      setAnswers((n) => n + 1);
    };
  }, []);
  // Panels run their effects first, so one that asks again after an answer still counts.
  useEffect(() => {
    if (!waiting.current) setOpening(false);
  }, [answers]);
  const late = usePastLimit(opening);
  return { opening: opening && !late, begin };
}

/** Whether `waiting` has lasted longer than a page may keep its controls back. */
export function usePastLimit(waiting: boolean) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const limit = window.setTimeout(() => setLate(true), OPENING_LIMIT_MS);
    return () => window.clearTimeout(limit);
  }, [waiting]);
  return late;
}

let press: { over: Promise<void>; end: () => void } | null = null;
let used: Element | null = null;

const endPress = () => {
  press?.end();
  press = null;
};
const use = (event: Event) => {
  const control =
    event.target instanceof Element ? event.target.closest(CONTROLS) : null;
  used = control ?? used;
};

if (typeof window !== "undefined") {
  let afterwards: number | undefined;
  const on = (type: string, act: (event: Event) => void) =>
    window.addEventListener(type, act, { capture: true, passive: true });
  on("focusin", use);
  on("pointerdown", (event) => {
    use(event);
    window.clearTimeout(afterwards);
    if (press) return;
    let end = () => undefined as void;
    const over = new Promise<void>((resolve) => (end = resolve));
    press = { over, end };
  });
  on("pointerup", () => {
    afterwards = window.setTimeout(endPress, CLICK_MS);
  });
  // The click's own handlers come first.
  on("click", () => window.setTimeout(endPress));
  on("pointercancel", endPress);
  window.addEventListener("blur", endPress);
}

/** Set while a finger or button is down or its click is due. A reply drawn now could move the target. */
export const pressOver = () => press?.over;

/**
 * Keeps the control last used, or else the topmost one in view, where it is on the screen
 * when the page changes. It replaces the browser's own anchoring, which Safari lacks.
 */
export function useSteadyPage(active: boolean) {
  useLayoutEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    const { body } = document;
    const own = {
      anchor: root.style.overflowAnchor,
      room: body.style.paddingTop,
    };
    root.style.overflowAnchor = "none";
    const inView = (node: Element) => {
      const { top, bottom, height } = node.getBoundingClientRect();
      // The kitchen bar sticks to the top, so it says nothing about the page below.
      return (
        height > 0 &&
        bottom > 0 &&
        top < window.innerHeight &&
        !node.closest(".kitchen-bar") &&
        getComputedStyle(node).visibility === "visible"
      );
    };
    const place = (node: Element) =>
      node.getBoundingClientRect().top + window.scrollY;
    let kept: { node: Element; place: number } | null = null;
    let scroll = 0;
    let room = parseFloat(getComputedStyle(body).paddingTop) || 0;
    const mark = () => {
      const node =
        used?.isConnected && inView(used)
          ? used
          : Array.from(document.querySelectorAll(CONTROLS)).find(inView);
      kept = node ? { node, place: place(node) } : null;
      scroll = window.scrollY;
    };
    const steady = () => {
      // A page that was scrolled meanwhile is where the reader or a panel wants it.
      if (kept?.node.isConnected && window.scrollY === scroll) {
        const moved = place(kept.node) - kept.place;
        if (Math.abs(moved) >= 1)
          window.scrollBy({ top: moved, behavior: "instant" });
        // At the top there is nothing to scroll back, so leave the room that was lost.
        const lost = scroll - window.scrollY + moved;
        if (lost <= -1) body.style.paddingTop = (room -= lost) + "px";
      }
      mark();
    };
    mark();
    const changes = new MutationObserver(steady);
    changes.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    const events = ["scroll", "pointerdown", "focusin", "resize"];
    const listen = { capture: true, passive: true };
    for (const type of events) window.addEventListener(type, mark, listen);
    return () => {
      changes.disconnect();
      for (const type of events) window.removeEventListener(type, mark, listen);
      root.style.overflowAnchor = own.anchor;
      body.style.paddingTop = own.room;
    };
  }, [active]);
}
