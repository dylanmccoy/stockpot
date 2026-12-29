import {
  createContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

/** How long a page may keep its controls back for a slow reply. */
export const OPENING_LIMIT_MS = 2000;
/** How long the click may come after the finger or the button goes up. */
const CLICK_MS = 100;
/** How long a page may take to draw itself for another width. */
const TURN_MS = 500;
/** A press this long is no tap. Some, like the one that opens a menu, never report their end. */
const PRESS_MS = 1000;
const CONTROLS =
  "a[href], button, input, select, summary, textarea, [tabindex='0']";
const WORDS = "h1, h2, h3, h4, li, p, td, th";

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
  const answered = useRef(0);
  const begin = useCallback(() => {
    waiting.current++;
    return () => {
      waiting.current--;
      setAnswers(++answered.current);
    };
  }, []);
  // Panels run their effects first, so one that asks again after an answer still counts.
  // An effect from before the newest answer cannot know that yet, so it decides nothing.
  useEffect(() => {
    if (!waiting.current && answers === answered.current) setOpening(false);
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
/** The row that stands in for a pressed control that has gone, until something else is used. */
let standIn: Element | null = null;
/** A click is being handled, so what changes now is the cook's own doing. */
let acting = false;

/** Counts as the control last used, such as the card that Back goes to, so `drawInPlace` keeps it. */
export const countAsUsed = (node: Element) => {
  used = node;
};

/** Nothing counts as used until something is, for example after a press on a message over the page. */
export const forgetUsed = () => {
  used = null;
};

const endPress = () => {
  press?.end();
  press = null;
};
const use = (event: Event) => {
  // The focus of what has gone was put elsewhere. The finger is still over the row.
  if (event.type === "focusin" && standIn && used === standIn) return;
  const control =
    event.target instanceof Element ? event.target.closest(CONTROLS) : null;
  // What lies over the page does not move with it, so what opened it is still the one to keep.
  if (!control?.closest("[role=dialog], [role=menu]")) used = control ?? used;
};

if (typeof window !== "undefined") {
  let afterwards: number | undefined;
  let own: number | undefined;
  const on = (type: string, act: (event: Event) => void) =>
    window.addEventListener(type, act, { capture: true, passive: true });
  on("focusin", use);
  on("keydown", () => (standIn = null));
  on("pointerdown", (event) => {
    use(event);
    window.clearTimeout(afterwards);
    afterwards = window.setTimeout(endPress, PRESS_MS);
    if (press) return;
    let end = () => undefined as void;
    const over = new Promise<void>((resolve) => (end = resolve));
    press = { over, end };
  });
  on("pointerup", () => {
    window.clearTimeout(afterwards);
    afterwards = window.setTimeout(endPress, CLICK_MS);
  });
  // The click's own handlers come first.
  const act = () => {
    acting = true;
    stopSettling();
    window.clearTimeout(own);
    own = window.setTimeout(() => {
      acting = false;
      endPress();
    });
  };
  on("click", act);
  on("change", act);
  // Later, so that React draws a reply together with what it answers, as for any other reply.
  on("pointercancel", () => window.setTimeout(endPress));
  window.addEventListener("blur", () => window.setTimeout(endPress));
}

/**
 * For a press that changes what stands above its own control, as one on a step does with the card.
 * The control stays in place, also where the page is too close to its top to scroll back.
 */
export const keepPressed = () => {
  acting = false;
};

/**
 * Gives the focus to `to`, for example because what had it has gone. Only a press may scroll there.
 * After a poll or a late reply the page stays where the cook reads.
 */
export const focusInPlace = (to: HTMLElement | null | undefined) =>
  acting ? focusInView(to) : to?.focus({ preventScroll: true });

/**
 * Gives the focus to `to` and scrolls there at once. For when something is about to leave the page: Safari scrolls
 * a moment after `focus()`, and not at all if the page got too short for its scroll meanwhile.
 */
export function focusInView(to: HTMLElement | null | undefined) {
  if (!to) return;
  to.focus();
  const { top, bottom } = to.getBoundingClientRect();
  if (bottom <= 0 || top >= window.innerHeight)
    to.scrollIntoView?.({ block: "center", behavior: "instant" });
}

/** Set while a finger or button is down or its click is due. A reply drawn now could move the target. */
export const pressOver = () => press?.over;

/**
 * Where the top of an element is on the screen, or will be once nothing moves it. A card that the
 * mouse raised and a button that is pressed count as they lie at rest.
 */
function restingTop(node: Element) {
  const { top, height } = node.getBoundingClientRect();
  const size = parseFloat(getComputedStyle(node).scale) || 1;
  const card = node.closest("[data-opens]");
  // “0px -4px”, or “none”.
  const raised = card && getComputedStyle(card).translate?.split(" ")[1];
  return top - (height / size - height) / 2 - (parseFloat(raised || "") || 0);
}

/**
 * Keeps the control last used, or else the topmost one in view, or else the topmost words, where
 * it is on the screen when the page changes. It replaces the browser's own anchoring, which Safari
 * lacks. Only one may be active at a time, since both would set the height of the page.
 *
 * The page is held at the height it has. Else Safari scrolls it as soon as it is too short, also when
 * that is only for a moment while it is drawn, and nobody could tell that from a scroll by the reader.
 * `reading` names what is on the page, or null when it is not one to read. `first` selects
 * what to keep before anything else that nobody has used, such as the lines of a recipe.
 */
export function useSteadyPage(reading: string | null, first?: string) {
  useLayoutEffect(() => {
    if (!reading) return;
    const root = document.documentElement;
    const { body } = document;
    const anchoring = root.style.overflowAnchor;
    root.style.overflowAnchor = "none";
    const inView = (node: Element) => {
      const { top, bottom, height } = node.getBoundingClientRect();
      // The kitchen bar and the menu stay in place, so they say nothing about the page.
      return (
        height > 0 &&
        bottom > 0 &&
        top < window.innerHeight &&
        !node.closest("[data-kitchen-bar], [data-stays]") &&
        getComputedStyle(node).visibility === "visible"
      );
    };
    const place = (node: Element) => restingTop(node) + window.scrollY;
    type Kept = { node: Element; place: number };
    /** `row` stands in for a control that goes while its row stays, such as a step once its cook ended. */
    let kept: (Kept & { row: Kept | null }) | null = null;
    let scroll = 0;
    let room = 0;
    /** How high the page is by itself, and how much is added at its end. */
    let tall = 0;
    let spare = 0;
    let width = window.innerWidth;
    let turned = -Infinity;
    /**
     * It has the menu at its end, so it is held at its height too. Else the menu moves up when the
     * page gets shorter, also by a font that comes late, which changes nothing that is watched here.
     */
    const frame = document.querySelector<HTMLElement>("[data-frame]");
    const leave = (next: number) => {
      room = next;
      body.style.paddingTop = room ? room + "px" : "";
    };
    const topmost = (kind: string) =>
      Array.from(document.querySelectorAll(kind)).find(inView);
    const mark = () => {
      const node =
        used?.isConnected && inView(used)
          ? used
          : (first && topmost(first)) || (topmost(CONTROLS) ?? topmost(WORDS));
      const row = node?.closest("li");
      kept = node
        ? {
            ...{ node, place: place(node) },
            row: row && row !== node ? { node: row, place: place(row) } : null,
          }
        : null;
      scroll = window.scrollY;
      tall = root.scrollHeight - spare;
    };
    /**
     * Scrolls to `top`. A page too short for that gets longer if `needed` says so of its own height.
     * Otherwise it only keeps the room it had, as far as that is still used.
     */
    const goTo = (top: number, needed: (own: number) => boolean) => {
      root.style.minHeight = "";
      if (frame) frame.style.minHeight = "";
      const own = root.scrollHeight;
      const missing = top + root.clientHeight - own;
      spare = Math.max(0, needed(own) ? missing : Math.min(spare, missing));
      root.style.minHeight = own + spare + "px";
      if (frame) frame.style.minHeight = frame.offsetHeight + spare + "px";
      const away = top - window.scrollY;
      if (Math.abs(away) >= 1)
        window.scrollBy({ top: away, behavior: "instant" });
    };
    const steady = () => {
      const node = kept?.node;
      const still =
        kept?.row && !kept.node.isConnected ? kept.row : (kept as Kept | null);
      /** What a scroll in whole pixels leaves out. It goes with the next correction. */
      let rest = 0;
      // One that was scrolled since is where the reader or a panel wants it.
      if (still?.node.getClientRects().length && window.scrollY === scroll) {
        let moved = place(still.node) - still.place;
        if (moved > 0 && room) {
          const back = Math.min(moved, room);
          leave(room - back);
          moved -= back;
        }
        // Something above grew, or the page got shorter by itself. One that the cook made shorter may
        // end higher.
        goTo(
          scroll + moved,
          (own) => moved >= 1 || (!acting && tall - own >= 1),
        );
        // At the top there is nothing to scroll back, so a late reply leaves the room it took.
        // A page that was turned on its side has only another layout.
        const lost = scroll - window.scrollY + moved;
        const turning = Date.now() - turned < TURN_MS;
        if (lost <= -1 && !acting && !turning) leave(room - lost);
        if (Math.abs(lost) < 1) rest = lost;
      } else hold();
      mark();
      if (kept && kept.node === node) kept.place -= rest;
    };
    /** Takes the height that the page has by now. */
    const hold = () => goTo(window.scrollY, () => false);
    hold();
    mark();
    const changes = new MutationObserver(() => {
      steady();
      // Or what it changed itself would call it again, without end.
      changes.takeRecords();
    });
    changes.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    // It is set on the page as a whole, and changes how high everything is.
    changes.observe(root, {
      attributeFilter: ["data-kitchen", "data-kitchen-density"],
    });
    /** The scroll of a correction comes back as an event, and is known by now. */
    const scrolled = ({ target }: Event) => {
      if (target !== document || window.scrollY !== scroll) mark();
    };
    const events = ["pointerdown", "focusin", "resize"];
    const listen = { capture: true, passive: true };
    // Turned on its side, it is a page of another height.
    const turn = () => {
      if (window.innerWidth !== width) turned = Date.now();
      width = window.innerWidth;
      hold();
      changes.takeRecords();
    };
    window.addEventListener("resize", turn, listen);
    window.addEventListener("scroll", scrolled, listen);
    for (const type of events) window.addEventListener(type, mark, listen);
    return () => {
      changes.disconnect();
      window.removeEventListener("resize", turn, listen);
      window.removeEventListener("scroll", scrolled, listen);
      for (const type of events) window.removeEventListener(type, mark, listen);
      root.style.overflowAnchor = anchoring;
      root.style.minHeight = "";
      if (frame) frame.style.minHeight = "";
      leave(0);
    };
  }, [reading, first]);
}

/** What a reader sees at the top of the screen, without asking every control where it is. */
function atTop() {
  for (let y = 8; y < window.innerHeight / 2; y += 40) {
    const found = document
      .elementFromPoint?.(window.innerWidth / 3, y)
      ?.closest("li, header, h1, h2, button, a[href]");
    if (found && !found.closest("[data-stays]")) return found;
  }
  return null;
}

/** The browser guesses how high a new card is and corrects that as it comes near the screen. */
const SETTLE_FRAMES = 3;
/** Ends what the last `drawInPlace` still keeps in place. */
let stopSettling = () => undefined as void;

/**
 * Calls `keep` in each of the next frames, after the layout and before anyone sees it. It ends early
 * when the reader scrolls or clicks. Meanwhile the browser's own anchoring is off, because it would
 * keep something else in place.
 */
function whileSettling(page: HTMLElement, keep: () => void) {
  if (typeof ResizeObserver === "undefined") return;
  let left = SETTLE_FRAMES;
  let frame = 0;
  let place = window.scrollY;
  page.style.overflowAnchor = "none";
  /** The page got too short, so the browser cut the scroll. The reader did not. */
  const isCut = () => {
    const { scrollHeight, clientHeight } = document.documentElement;
    const end = scrollHeight - clientHeight;
    return window.scrollY < place && end - window.scrollY < 1;
  };
  // It reports what it has just begun to observe, while that is on the page.
  const laidOut = new ResizeObserver(() => {
    laidOut.disconnect();
    if (window.scrollY !== place && !isCut()) return stopSettling();
    keep();
    place = window.scrollY;
    if (!--left) return stopSettling();
    frame = requestAnimationFrame(look);
  });
  const look = () => laidOut.observe(page);
  look();
  stopSettling = () => {
    stopSettling = () => undefined;
    laidOut.disconnect();
    cancelAnimationFrame(frame);
    page.style.overflowAnchor = "";
  };
}

/**
 * Draws a change that nobody pressed for, such as a card that says something else by itself. The
 * control last used, or else what is at the top of the screen, stays where it is, also while new
 * cards get their real height. It is for a page with too many controls for `useSteadyPage`, which
 * looks at each one. `room` stands above what can move. It gets longer where the page is too close to
 * its top to scroll back. The page gets longer where it is too short to scroll on.
 *
 * `whole` selects what is kept as one, such as a day, when nothing used is in view. What is in it can
 * then come and go below its top.
 *
 * In a list with `data-rooms`, the row of a pressed control stands in for it once that has gone.
 */
export function drawInPlace(
  change: () => void,
  room: HTMLElement | null,
  whole?: string,
) {
  stopSettling();
  const box = used?.getBoundingClientRect();
  const inView =
    !!used?.isConnected &&
    !!box?.height &&
    box.bottom > 0 &&
    box.top < window.innerHeight &&
    !used.closest("[data-stays]");
  const top = inView ? null : atTop();
  let kept = inView ? used : (whole && top?.closest(whole)) || top;
  let before = kept ? restingTop(kept) : 0;
  const row = inView ? used?.closest("[data-rooms] > *") : null;
  const rowBefore = row ? restingTop(row) : 0;
  const page = room?.closest("main");
  const own = () => {
    if (page) page.style.minHeight = "";
    if (room) room.style.paddingTop = "";
  };
  own();
  flushSync(change);
  if (row?.isConnected && !kept?.isConnected) {
    kept = used = standIn = row;
    before = rowBefore;
  }
  const isThere = () => !!kept?.getClientRects().length;
  if (!kept || !isThere()) return;
  const away = () => restingTop(kept) - before;
  const { documentElement: root } = document;
  const missing = () =>
    window.scrollY + away() + root.clientHeight - root.scrollHeight;
  /** How much the page can grow before the screen is full. */
  const unfilled = (page: HTMLElement) => {
    const around = page.parentElement?.getBoundingClientRect().bottom ?? 0;
    return Math.max(0, around - page.getBoundingClientRect().bottom);
  };
  const keep = () => {
    if (page && away() >= 1 && missing() > 0)
      page.style.minHeight =
        page.offsetHeight + unfilled(page) + missing() + "px";
    if (Math.abs(away()) >= 1)
      window.scrollBy({ top: away(), behavior: "instant" });
    if (room && away() <= -1) room.style.paddingTop = -away() + "px";
    lengthened = page?.style.minHeight ? page : null;
  };
  keep();
  if (page)
    whileSettling(page, () => {
      if (!isThere() || Math.abs(away()) < 1) return;
      own();
      keep();
    });
}

/** The page that `drawInPlace` made longer. */
let lengthened: HTMLElement | null | undefined;

/** Takes that back as far as the reader has scrolled up from it, so no empty end stays. */
function shorten() {
  const height = parseFloat(lengthened?.style.minHeight ?? "");
  if (!lengthened || !height) return;
  const { scrollHeight, clientHeight } = document.documentElement;
  const below = scrollHeight - window.scrollY - clientHeight;
  if (below >= 1)
    lengthened.style.minHeight = height > below ? height - below + "px" : "";
}
if (typeof window !== "undefined")
  window.addEventListener("scroll", shorten, { passive: true });
